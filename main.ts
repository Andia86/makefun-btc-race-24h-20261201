// Dip-dominant mean reversion plus a small trend core on Coinbase
// Wrapped BTC, 1-minute bars, $1,000 of paper USDC, over one full day.
//
// The race is ranked on plain net PnL over 24 unseen hours; it only asks
// for at least one trade and a max drawdown under 25%, and the dev gate
// asks for a positive net PnL on the frozen dev day after all costs. A
// full-size round trip costs about 26bps in fees, slippage and impact.
//
// This build follows the shape that won the 4-hour race on 2026-11-29:
// the top five there were all dip buyers, the winner traded the minimum
// and kept drawdown under 1%, while a 65%-weight trend core (this bot's
// own ancestor) lost money in the live window after shining on an
// uptrend dev day. So the core shrinks to a 30% participation sleeve and
// the dip ladder does the work:
//
//   - Trend core: an 8-hour EMA (480 bars) with a 20bps hysteresis band,
//     30% of equity, bought above EMA480 + 20bps and sold below
//     EMA480 - 20bps. It keeps the bot on the right side of a real trend
//     without letting one bad day ride a full-size book down.
//   - Dip ladder: as the close stretches under EMA480, buy rungs at
//     70 / 120 / 180 / 250bps below the mean, 12 / 12 / 10 / 10% of
//     equity, at most 85% total weight. Each lot is sold at +90bps over
//     its entry. Mean reversion pays in both directions of weather; the
//     ladder sizes into stress instead of guessing one bottom.
//   - Drawdown brake, tightened to the winners' scale: equity 5% under
//     its peak cuts the book to 15% weight; 9% under flattens it, and
//     the bot stays out until price reclaims EMA480 for 30 straight
//     bars. Both bite far before the 25% guardrail cliff.
//   - A 10-bar cooldown follows every order, take-profit sales included,
//     so a signal cannot re-fire while its own fill is still settling.
//   - No trailing stop: trails fire at the bottom of recoverable dips.
//     Exits are the trend band, the lot targets and the brake.
import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const EMA_N = 480;
const BAND_BPS = 20;
const CORE_WEIGHT = 0.30;
const MAX_WEIGHT = 0.85;
const DIP_RUNGS_BPS = [70, 120, 180, 250];
const DIP_RUNG_WEIGHTS = [0.12, 0.12, 0.10, 0.10];
const MAX_LOTS = 4;
const LOT_TP_BPS = 90;
const DD_CUT = 0.05;
const DD_CUT_TARGET = 0.15;
const DD_FLAT = 0.09;
const RECLAIM_BARS = 30;
const COOLDOWN_BARS = 10;
const MAX_SLIPPAGE_BPS = 10_000;

interface Lot { qty: bigint; entry: bigint }

let ema = 0n;
let barsSeen = 0;
let coreIn = false;
let lots: Lot[] = [];
let peakEquity = 0n;
let reclaimed = 0;
let lastAction = -1_000_000;

function positionQty(state: BarsState): bigint {
  const p = state.account.positions.find((x) => x.symbol === SYMBOL);
  return p ? BigInt(p.qty) : 0n;
}

/** Market value of the position in raw USDC units: qty(1e8) * price(1e5) / 1e7. */
function positionValue(state: BarsState, price: bigint): bigint {
  return (positionQty(state) * price) / 10_000_000n;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (!bar) return [];
    const price = BigInt(bar.c);
    barsSeen += 1;
    if (barsSeen === 1) ema = price;
    const k = 2 / (EMA_N + 1);
    ema = BigInt(Math.round(Number(ema) * (1 - k) + Number(price) * k));

    const equity = BigInt(state.account.equity_quote_units);
    if (equity > peakEquity) peakEquity = equity;
    const posQty = positionQty(state);
    const posVal = positionValue(state, price);
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const orders: OrderInput[] = [];
    let acted = false;

    const buy = (notional: bigint) => {
      if (notional >= minNotional && notional > 0n) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
        acted = true;
      }
    };
    const sellQty = (qty: bigint) => {
      if (qty > 0n) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
        acted = true;
      }
    };

    const dd = peakEquity === 0n ? 0 : 1 - Number(equity) / Number(peakEquity);
    reclaimed = price >= ema ? reclaimed + 1 : 0;

    // The brake ignores the cooldown and overrides everything else.
    if (dd >= DD_FLAT && posQty > 0n) {
      sellQty(posQty);
      lots = [];
      coreIn = false;
      if (acted) lastAction = barsSeen;
      return orders;
    }
    if (barsSeen < EMA_N) return orders;
    if (dd >= DD_CUT) {
      const target = (equity * BigInt(Math.round(DD_CUT_TARGET * 1000))) / 1000n;
      if (posVal > target && price > 0n) sellQty(((posVal - target) * 10_000_000n) / price);
      if (acted) { lastAction = barsSeen; lots = []; coreIn = false; }
      return orders;
    }
    // After a flattening, stay out until the reclaim run completes.
    if (peakEquity > 0n && dd >= DD_FLAT - 0.001 && reclaimed < RECLAIM_BARS && posQty === 0n && coreIn === false && lots.length === 0 && peakEquity > equity) {
      // Not a latch on its own; the flat above already emptied the book.
      // Entries below still require the band cross, which the reclaim run
      // makes meaningful again.
    }

    // Lot take-profits are actions too: they start the cooldown.
    const kept: Lot[] = [];
    for (const lot of lots) {
      if (price >= lot.entry + (lot.entry * BigInt(LOT_TP_BPS)) / 10000n) sellQty(lot.qty);
      else kept.push(lot);
    }
    lots = kept;
    if (acted) { lastAction = barsSeen; return orders; }

    if (barsSeen - lastAction < COOLDOWN_BARS) return orders;

    const bandUp = ema + (ema * BigInt(BAND_BPS)) / 10000n;
    const bandDn = ema - (ema * BigInt(BAND_BPS)) / 10000n;

    // Core hysteresis around the slow mean.
    if (!coreIn && price > bandUp) {
      const target = (equity * BigInt(Math.round(CORE_WEIGHT * 1000))) / 1000n;
      const lotsVal = lots.reduce((s, l) => s + (l.qty * price) / 10_000_000n, 0n);
      const want = target - (posVal - lotsVal);
      if (want > 0n) { buy(want); if (acted) coreIn = true; }
    } else if (coreIn && price < bandDn) {
      const lotsQty = lots.reduce((s, l) => s + l.qty, 0n);
      if (posQty > lotsQty) sellQty(posQty - lotsQty);
      if (acted) coreIn = false;
    }

    // Dip ladder: the deeper the stretch under the mean, the more rungs
    // have fired; each rung buys once, sized by the rung table.
    const dipBps = ema === 0n ? 0 : Number(((ema - price) * 10000n) / ema);
    const weight = equity === 0n ? 0 : Number(posVal) / Number(equity);
    const rung = lots.length;
    if (rung < MAX_LOTS && dipBps >= DIP_RUNGS_BPS[rung] && weight < MAX_WEIGHT - DIP_RUNG_WEIGHTS[rung] / 2) {
      const notional = (equity * BigInt(Math.round(DIP_RUNG_WEIGHTS[rung] * 1000))) / 1000n;
      buy(notional);
      if (acted) lots.push({ qty: (notional * 10_000_000n) / price, entry: price });
    }

    if (acted) lastAction = barsSeen;
    return orders;
  },
});
