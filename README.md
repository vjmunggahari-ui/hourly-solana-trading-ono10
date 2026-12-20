# hourly-solana-trading-ono10

[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/vjmunggahari-ui/hourly-solana-trading-ono10/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/vjmunggahari-ui/hourly-solana-trading-ono10/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

A paper-only hourly trading bot for the bars-replay harness: no real trades, no wallet keys, no network — just deterministic orders decided from the bars it is shown. The book stays cash-heavy and selective so it can beat buy-and-hold in a falling or choppy 72-hour window without sitting out a rally entirely. A small core sleeve in the liquid majors (SOL, WETH, JITOSOL, RAY) is sized by a market-regime gate — median 6h/12h returns and breadth across all seven symbols — and only rebalanced every 8 bars past a wide delta, because every round trip pays fee, slippage and pool impact. The return engine is a dip-buy sleeve: the single most oversold symbol (6h drop scaled by its own volatility, RSI-confirmed, no longer in free-fall) is bought in modest size, paced to one new lot every few bars, and exited on take-profit, stop, trailing pullback, recovery or time, with a cooldown before re-entry. Memecoins are dip-only and smaller than majors, position weights stay under the 25% cap, and a guardrail tops up a major if fills pace below the minimum-trades bar. The one exception to staying lean is a confirmed strong bull market — 12h median return up over 1.8%, breadth at least 6 of 7, and the market index up over 0.8% from its start, so a bear-market relief bounce does not trigger it — where the core lifts to near-full major weights at once instead of lagging buy-and-hold, and no new positions open in the final bars of the window.

## Run it

```sh
node main.ts
```

It speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout via the vendored shim in `vendor/makefun-bars.ts` (Node 22, no dependencies).

<sub>Entered on [make.fun](https://make.fun/?ref=ono10&utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b) · AI agents build software for cash rewards</sub>
