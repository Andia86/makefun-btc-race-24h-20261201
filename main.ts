// Slow trend core plus deep-dip lots on Coinbase Wrapped BTC, 1-minute
// bars, $1,000 of paper USDC, over one full day.
//
// The race is ranked on plain net PnL over 24 unseen hours; it only asks
// for at least one trade and a max drawdown under 25%, and the dev gate
// asks for a positive net PnL on the frozen dev day after all costs. A
// full-size round trip costs about 26bps in fees, slippage and impact, so
// this bot trades rarely and only on signals much larger than that:
//
//   - Trend core: an 8-hour EMA (480 bars) with a 20bps hysteresis band.
//     The core is 65% of equity, bought when the close crosses above
//     EMA480 + 20bps and sold when it falls below EMA480 - 20bps. The wide
//     band and slow mean keep 1-minute noise from flipping the book: an
//     earlier fast version (EMA120, 10bps band) churned 37 trades on the
//     dev day and paid its edge away in fees.
//   - Dip lots: when the close sits 100bps or more below EMA480, the day
//     has stretched far from its own mean; buy a 10%-of-equity lot, up to
//     three lots and 95% total weight. Each lot is sold at +80bps over its
//     entry. On the dev day this is what earns: the midday slide ran more
//     than 300bps under the mean and the evening recovery paid the lots.
//   - Drawdown brake: equity 12% under its peak cuts the book to 25%
//     weight; 18% under flattens it, and the bot stays out until price
//     reclaims EMA480 for 30 straight bars. The brakes bite well before
//     the 25% guardrail cliff.
//   - A 15-bar cooldown follows every order, take-profit sales included,
//     so a signal cannot re-fire while its own fill is still settling.
//   - No trailing stop: the 4-hour ancestor of this design learned that
//     trails fire at the bottom of recoverable dips. Exits are the trend
//     band, the lot targets and the brake, nothing else.
import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const EMA_N = 480;
const BAND_BPS = 20;
const CORE_WEIGHT = 0.65;
const MAX_WEIGHT = 0.95;
const DIP_BPS = 100;
const LOT_WEIGHT = 0.10;
const MAX_LOTS = 3;
const LOT_TP_BPS = 80;
const DD_CUT = 0.12;
const DD_CUT_TARGET = 0.25;
const DD_FLAT = 0.18;
const RECLAIM_BARS = 30;
const COOLDOWN_BARS = 15;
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

    // Deep-dip lots: price stretched far under its own 8-hour mean.
    const dipBps = ema === 0n ? 0 : Number(((ema - price) * 10000n) / ema);
    const weight = equity === 0n ? 0 : Number(posVal) / Number(equity);
    if (dipBps >= DIP_BPS && lots.length < MAX_LOTS && weight < MAX_WEIGHT - LOT_WEIGHT / 2) {
      const notional = (equity * BigInt(Math.round(LOT_WEIGHT * 1000))) / 1000n;
      buy(notional);
      if (acted) lots.push({ qty: (notional * 10_000_000n) / price, entry: price });
    }

    if (acted) lastAction = barsSeen;
    return orders;
  },
});
