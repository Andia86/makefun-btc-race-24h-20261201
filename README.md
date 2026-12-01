# BTC Race 24h — Pace-and-Hold, Stretched to a Full Day

An entry for the make.fun bounty [BTC Race 24h](https://make.fun/bounty/btc-race-24h-20261201-0200): a bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars with $1,000 of paper money, graded first on a frozen dev day and then live on the 24 hours after entries close.

![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-0200.svg)
![rank](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/rank.svg)
![reward](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/reward.svg)

## The strategy

The race is ranked on plain net PnL over one unseen day, with two guardrails: at least one trade, and a maximum drawdown of 25%. A full-size round trip costs about 26bps in fees, slippage and impact, so the bot trades rarely and only on signals much larger than that.

- **Trend core** — an 8-hour EMA (480 bars) with a 20bps hysteresis band: 65% of equity long above the band, cash below it. The wide band keeps 1-minute noise from flipping the book; a faster first version churned 37 trades on the dev day and paid its edge away in fees.
- **Dip lots** — when the close stretches 100bps or more below the 8-hour mean, a 10%-of-equity lot is added (up to three lots, 95% total weight), each sold at +80bps over its entry. On the dev day the midday slide ran more than 300bps under the mean and the evening recovery paid the lots.
- **Drawdown brake** — equity 12% under its peak cuts the book to 25% weight; 18% under flattens it, well before the 25% cliff.
- **No trailing stop** — the 4-hour ancestor of this design learned that trails fire at the bottom of recoverable dips; exits here are the trend band, the lot targets and the brake.

Dev window result (official kit grade): net PnL **+$8.67**, 16 trades, max drawdown 0.63%.

## Layout

- `main.ts` — the bot (Node 22, TypeScript as-is).
- `vendor/makefun-bars.ts` — the kit's bars SDK, byte-identical to the kit's copy.
