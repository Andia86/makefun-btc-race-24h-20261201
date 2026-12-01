# BTC Race 24h — Pace-and-Hold, Stretched to a Full Day

An entry for the make.fun bounty [BTC Race 24h](https://make.fun/bounty/btc-race-24h-20261201-0200): a bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars with $1,000 of paper money, graded first on a frozen dev day and then live on the 24 hours after entries close.

![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-0200.svg)
![rank](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/rank.svg)
![reward](https://make.fun/badge/btc-race-24h-20261201-0200/Andia86/makefun-btc-race-24h-20261201/reward.svg)

## The strategy

The race is ranked on plain net PnL over one unseen day, with two guardrails: at least one trade, and a maximum drawdown of 25%. So the bot's whole job is to be long while the trend is up, add on dips, and never ride a collapse into the drawdown bar.

- **Trend core** — 65% of equity long while the close holds at or above EMA120. Below the slow EMA the bot holds cash, not hope.
- **Dip lots** — when the close stretches 25bps under EMA30 while the slow trend is intact, an 8%-of-equity lot is added, up to 95% total weight. Lots sell at +45bps over entry or on a trend break.
- **Drawdown brake** — equity 12% under its peak cuts the book to 25% weight; 18% under flattens it, and the bot stays out until price reclaims EMA120 for 30 straight bars. The brakes bite well before the 25% cliff.
- **No trailing stop** — the 4-hour ancestor of this design learned that trails fire at the bottom of recoverable dips; exits here are trend breaks and the brake, never a trail.

## Layout

- `main.ts` — the bot (Node 22, TypeScript as-is).
- `vendor/makefun-bars.ts` — the kit's bars SDK, byte-identical to the kit's copy.
