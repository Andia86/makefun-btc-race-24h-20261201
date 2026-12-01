# BTC Race 24h — Dip Ladder With a Small Trend Core

An entry for the make.fun bounty [BTC Race 24h](https://make.fun/bounty/btc-race-24h-20261201-0200): a bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars with $1,000 of paper money, graded first on a frozen dev day and then live on the 24 hours after entries close.

![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-0200.svg)
![rank](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/rank.svg)
![reward](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/reward.svg)

## The strategy

The race is ranked on plain net PnL over one unseen day, with two guardrails: at least one trade, and a maximum drawdown of 25%. A full-size round trip costs about 26bps in fees, slippage and impact. This build follows the shape that won the 4-hour race on 2026-11-29 — dip buyers took the top five places there, the winner traded sparingly and kept drawdown under 1%, while a heavy trend core lost money in the live window after shining on an uptrend dev day. So the dip ladder leads and the core only participates:

- **Dip ladder** — as the close stretches under the 8-hour EMA (480 bars), rungs buy at 70 / 120 / 180 / 250bps below the mean, sized 12 / 12 / 10 / 10% of equity (85% total weight at most), each lot sold at +90bps over its entry. Mean reversion pays in both directions of weather; the ladder sizes into stress instead of guessing one bottom.
- **Trend core** — the same EMA480 with a 20bps hysteresis band, but only 30% of equity: long above the band, cash below it. Enough to stay on the right side of a real trend, small enough that one bad day cannot ride a full-size book down.
- **Drawdown brake** — equity 5% under its peak cuts the book to 15% weight; 9% under flattens it, and entries wait for a 30-bar reclaim of the mean. Both bite far before the 25% cliff.
- **No trailing stop** — trails fire at the bottom of recoverable dips; exits here are the trend band, the lot targets and the brake.

Dev window result (official kit grade): net PnL **+$5.31**, 10 trades, win rate 1.0, max drawdown 0.75%, exposure 0.19 — most of the day in cash, striking only on dips.

## Layout

- `main.ts` — the bot (Node 22, TypeScript as-is).
- `vendor/makefun-bars.ts` — the kit's bars SDK, byte-identical to the kit's copy.
