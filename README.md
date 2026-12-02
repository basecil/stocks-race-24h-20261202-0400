[![](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
![](https://make.fun/badge/stocks-race-24h-20261202-0400/basecil/stocks-race-24h-20261202-0400/rank.svg)
![](https://make.fun/badge/stocks-race-24h-20261202-0400/basecil/stocks-race-24h-20261202-0400/reward.svg)

# Ardent Ledger — stocks-race-24h-20261202-0400

Long-only breakout trend bot trading the four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on Solana DEX prices.

Three breakout sleeves per symbol, one position: core (90-bar high, 25% of equity), tactical (20-bar high, 12.5%) and micro (15-bar high, 6.25%), all gated by an EMA 30/90 trend filter. Entries split in two (half on the signal, half on follow-through within 5 bars). Exits: sell half at a 1% trailing stop below the peak since entry, sell the rest at a 2% trailing stop or on the EMA flip. Ride multi-hour uptrends, exit fast on bearish turns, never hold a long through a downtrend.

Dev window (exact server model, local grade): net PnL +$9.19, 25 trades, max drawdown 1.07% — passes the dev gate (PnL > 0) and the guardrails (≥20 trades, ≤25% drawdown). House baselines on the same window: momentum −$36.40, ema-cross −$64.77, rsi-bollinger −$31.87, adx-momentum −$54.51, buy-and-hold +$1.96 (4 trades, fails the trade guardrail).
