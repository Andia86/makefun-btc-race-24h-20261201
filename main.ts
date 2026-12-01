// Pace-and-hold, stretched to a full day: a trend core plus dip lots on
// Coinbase Wrapped BTC, 1-minute bars, $1,000 of paper USDC.
//
// Why this shape, for a race graded on 24 unseen hours after a dev gate:
//   - The ranking metric is plain net PnL and the only race guardrails are
//     "at least one trade" and "max drawdown 25%". There is no trade-count
//     target to pace toward, so the bot's whole job is to be long while the
//     trend is up, add on dips, and never ride a collapse into the DD bar.
//   - Core: 65% of equity long while close >= EMA120. The slow EMA is the
//     trend line; below it the bot holds cash, not hope. The 4-hour version
//     of this design learned the hard way that trailing stops fire at the
//     bottom of recoverable dips, so exits here are trend breaks and the
//     drawdown brake, never a trail.
//   - Dip lots: when close dips 25bps under EMA30 while the slow trend is
//     intact (close no worse than 35bps under EMA120), buy an 8%-of-equity
//     lot, up to 95% total weight. Lots are sold at +45bps over their entry
//     or when the trend breaks, whichever comes first.
//   - Drawdown brake: equity 12% under its peak cuts the book to 25%
//     weight; 18% under flattens it entirely, and the bot stays out until
//     price reclaims EMA120 for 30 straight bars. The 25% guardrail is a
//     cliff, so the brakes bite well before it.
//   - A short cooldown between adjustments keeps 1-minute noise from
//     churning fees; the brake ignores the cooldown.
import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const EMA_FAST = 30;
const EMA_SLOW = 120;
const CORE_WEIGHT = 0.65;
const MAX_WEIGHT = 0.95;
const DIP_BPS = 25;
const LOT_WEIGHT = 0.08;
const LOT_TP_BPS = 45;
const TREND_BREAK_BPS = 10;
const DIP_FLOOR_BPS = 35;
const DD_CUT = 0.12;
const DD_CUT_TARGET = 0.25;
const DD_FLAT = 0.18;
const RECLAIM_BARS = 30;
const COOLDOWN_BARS = 8;
const MAX_SLIPPAGE_BPS = 10_000;

interface Lot { qty: bigint; entry: bigint }

const closes: bigint[] = [];
let emaFast = 0n;
let emaSlow = 0n;
let lots: Lot[] = [];
let peakEquity = 0n;
let reclaimed = 0;
let lastAction = -1_000_000;

const bpsOf = (num: bigint, den: bigint): number => (den === 0n ? 0 : Number((num * 10000n) / den));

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
    closes.push(price);
    const n = closes.length;
    if (n === 1) { emaFast = price; emaSlow = price; }
    const kf = 2 / (EMA_FAST + 1);
    const ks = 2 / (EMA_SLOW + 1);
    emaFast = BigInt(Math.round(Number(emaFast) * (1 - kf) + Number(price) * kf));
    emaSlow = BigInt(Math.round(Number(emaSlow) * (1 - ks) + Number(price) * ks));

    const equity = BigInt(state.account.equity_quote_units);
    if (equity > peakEquity) peakEquity = equity;
    const posVal = positionValue(state, price);
    const weight = equity === 0n ? 0 : Number(posVal) / Number(equity);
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
    const sellValue = (value: bigint) => {
      if (value > 0n && price > 0n) sellQty((value * 10_000_000n) / price);
    };

    const dd = peakEquity === 0n ? 0 : 1 - Number(equity) / Number(peakEquity);
    const aboveSlow = price >= emaSlow;
    reclaimed = aboveSlow ? reclaimed + 1 : 0;

    // Drawdown brake first: it ignores the cooldown and overrides everything.
    if (dd >= DD_FLAT && posVal > 0n) {
      sellQty(positionQty(state));
      lots = [];
      if (acted) lastAction = n;
      return orders;
    }
    if (dd >= DD_CUT && weight > DD_CUT_TARGET) {
      sellValue(posVal - (equity * BigInt(Math.round(DD_CUT_TARGET * 1000))) / 1000n);
      // Trim lots from the front so the bookkeeping matches the smaller book.
      let excess = weight - DD_CUT_TARGET;
      while (excess > 0 && lots.length > 0) { lots.shift(); excess -= LOT_WEIGHT; }
      if (acted) lastAction = n;
      return orders;
    }

    if (n - lastAction < COOLDOWN_BARS || n < EMA_SLOW) return orders;

    const trendUp = price >= emaSlow - (emaSlow * BigInt(TREND_BREAK_BPS)) / 10000n;

    // Lot take-profit: a lot that bounced 45bps over its entry is sold.
    const kept: Lot[] = [];
    for (const lot of lots) {
      if (price >= lot.entry + (lot.entry * BigInt(LOT_TP_BPS)) / 10000n) sellQty(lot.qty);
      else kept.push(lot);
    }
    lots = kept;

    if (!trendUp) {
      // Trend break: out entirely, core and lots alike.
      if (posVal > 0n) { sellQty(positionQty(state)); lots = []; }
      if (acted) lastAction = n;
      return orders;
    }

    // Core: hold CORE_WEIGHT of equity while the trend is up.
    const coreTarget = (equity * BigInt(Math.round(CORE_WEIGHT * 1000))) / 1000n;
    const lotsVal = lots.reduce((s, l) => s + (l.qty * price) / 10_000_000n, 0n);
    const coreVal = posVal - lotsVal;
    if (coreVal < coreTarget) buy(coreTarget - coreVal);
    else if (coreVal > coreTarget + equity / 50n) sellValue(coreVal - coreTarget);

    // Dip lots: price stretched under the fast EMA, slow trend still intact.
    const dipBps = bpsOf(emaFast - price, emaFast);
    const floorOk = price >= emaSlow - (emaSlow * BigInt(DIP_FLOOR_BPS)) / 10000n;
    if (dipBps >= DIP_BPS && floorOk && weight < MAX_WEIGHT - LOT_WEIGHT / 2) {
      const lotNotional = (equity * BigInt(Math.round(LOT_WEIGHT * 1000))) / 1000n;
      buy(lotNotional);
      if (acted) lots.push({ qty: (lotNotional * 10_000_000n) / price, entry: price });
    }

    if (acted) lastAction = n;
    return orders;
  },
});
