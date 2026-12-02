// "Ardent Ledger" — breakout trend bot for stocks-race-24h-20261202-0400.
//
// Long only (the competition forbids shorts and leverage). Three breakout sleeves
// per symbol share one position:
//   - core: close breaks the 90-bar high, 25% of equity, EMA 30/90 trend filter.
//   - tactical: close breaks the 20-bar high, 12.5% of equity, same filter.
//   - micro: close breaks the 15-bar high, 6.25% of equity, same filter:
//     trade-count insurance so a flat day still clears the 20-trade guardrail.
// Each entry is split in two: half on the signal, half if the price is still
// above the breakout high within the next 5 bars (follow-through).
// Exits: sell half when the close falls 1% below the peak since entry
// (trailing stop), sell the rest when it falls 2% below the peak or the fast
// EMA crosses back below the slow EMA. That is the whole edge: ride multi-hour
// uptrends, exit fast on bearish turns, never hold a long through a downtrend.
// A full round trip costs ~42 bps in fees, slippage and impact, so the lookbacks
// (15/20/90 bars) are sized so the winners clear that hurdle; the faster sleeves
// enter closer to the start of a move, the trailing stops exit fast on reversals.
//
// Deterministic: no clock, no environment, no randomness; every decision is a
// function of the bars the harness sent. EMA runs in float64 (IEEE 754), exactly
// as the kit baselines do, so two executions agree byte for byte.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const CORE_LOOKBACK = 90;
const TAC_LOOKBACK = 20;
const MICRO_LOOKBACK = 15;
const EMA_FAST = 30;
const EMA_SLOW = 90;
const CORE_SIZE_BPS = 2500n; // 25% of equity
const TAC_SIZE_BPS = 1250n; // 12.5% of equity
const MICRO_SIZE_BPS = 625n; // 6.25% of equity (trade-count insurance)
const STOP_BPS = 100n; // 1% trailing stop (first half out)
const DEEP_BPS = 200n; // 2% trailing stop (rest out)
const FOLLOW_BARS = 5;
const MAX_SLIPPAGE_BPS = 10_000;

interface Pend {
  level: bigint;
  deadlineSeq: number;
  amount: bigint;
  kind: 'core' | 'tac' | 'mic';
}

interface SymState {
  stage: 0 | 1 | 2;
  peak: bigint;
  coreIn: boolean;
  tacIn: boolean;
  micIn: boolean;
  pend: Pend | null;
  closes: bigint[];
  emaF: number | null;
  emaS: number | null;
}

const syms = new Map<string, SymState>();

function fresh(): SymState {
  return { stage: 0, peak: 0n, coreIn: false, tacIn: false, micIn: false, pend: null, closes: [], emaF: null, emaS: null };
}

function ema(prev: number | null, x: number, n: number): number {
  const k = 2 / (n + 1);
  return prev === null ? x : prev + k * (x - prev);
}

/** The highest close of the `lookback` bars before the latest one, or null. */
function breakoutHigh(s: SymState, lookback: number): bigint | null {
  const n = s.closes.length;
  if (n < lookback + 1) return null;
  let hi = s.closes[n - lookback - 1];
  for (let j = n - lookback; j < n - 1; j++) if (s.closes[j] > hi) hi = s.closes[j];
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch) {
    if (state.warmingUp) {
      // Record history through the warm-up, but trade nothing on it.
      for (const bar of batch.bars) {
        const s = syms.get(bar.symbol) ?? fresh();
        syms.set(bar.symbol, s);
        s.closes.push(BigInt(bar.c));
        const c = Number(bar.c);
        s.emaF = ema(s.emaF, c, EMA_FAST);
        s.emaS = ema(s.emaS, c, EMA_SLOW);
      }
      return [];
    }
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    const buy = (symbol: string, desired: bigint): void => {
      if (desired <= 0n) return;
      const room = state.weightRoom(symbol);
      let notional = desired < room ? desired : room;
      if (notional > cashLeft) notional = cashLeft;
      if (notional < minNotional) return;
      cashLeft -= notional;
      orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
    };

    for (const bar of batch.bars) {
      const s = syms.get(bar.symbol) ?? fresh();
      syms.set(bar.symbol, s);
      const close = BigInt(bar.c);
      s.closes.push(close);
      const cNum = Number(bar.c);
      s.emaF = ema(s.emaF, cNum, EMA_FAST);
      s.emaS = ema(s.emaS, cNum, EMA_SLOW);

      const held = state.positions.get(bar.symbol);
      if (held === undefined) {
        s.stage = 0;
        s.coreIn = false;
        s.tacIn = false;
        s.micIn = false;
        s.pend = null;
        s.peak = 0n;
      }

      // Pending second tranche: buy the other half while the price is still
      // above the breakout high, inside the follow-through window.
      if (s.pend !== null) {
        if (close > s.pend.level && state.seq <= s.pend.deadlineSeq) {
          buy(bar.symbol, s.pend.amount);
          if (s.pend.kind === 'core') s.coreIn = true;
          else if (s.pend.kind === 'tac') s.tacIn = true;
          else s.micIn = true;
          s.pend = null;
        } else if (state.seq > s.pend.deadlineSeq) {
          s.pend = null;
        }
      }

      const enoughHistory = s.closes.length >= EMA_SLOW;
      const trendOk = !enoughHistory || (s.emaF !== null && s.emaS !== null && s.emaF > s.emaS);

      if (s.stage === 0) {
        const coreHi = breakoutHigh(s, CORE_LOOKBACK);
        if (coreHi !== null && close > coreHi && trendOk) {
          const half = (state.equity * CORE_SIZE_BPS) / BPS / 2n;
          buy(bar.symbol, half);
          s.stage = 1;
          s.peak = close;
          s.pend = { level: coreHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'core' };
        } else {
          const tacHi = breakoutHigh(s, TAC_LOOKBACK);
          if (tacHi !== null && close > tacHi && trendOk) {
            const half = (state.equity * TAC_SIZE_BPS) / BPS / 2n;
            buy(bar.symbol, half);
            s.stage = 1;
            s.peak = close;
            s.pend = { level: tacHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'tac' };
          } else {
            const micHi = breakoutHigh(s, MICRO_LOOKBACK);
            if (micHi !== null && close > micHi && trendOk) {
              const half = (state.equity * MICRO_SIZE_BPS) / BPS / 2n;
              buy(bar.symbol, half);
              s.stage = 1;
              s.peak = close;
              s.pend = { level: micHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'mic' };
            }
          }
        }
      } else if (s.stage === 1) {
        if (close > s.peak) s.peak = close;
        // Add the other sleeve while holding, split the same way; at most one
        // action per batch: add core, add tac, add mic, or take the first half out.
        const coreHi = breakoutHigh(s, CORE_LOOKBACK);
        const tacHi = breakoutHigh(s, TAC_LOOKBACK);
        const micHi = breakoutHigh(s, MICRO_LOOKBACK);
        if (!s.coreIn && s.pend === null && coreHi !== null && close > coreHi) {
          const half = (state.equity * CORE_SIZE_BPS) / BPS / 2n;
          buy(bar.symbol, half);
          s.pend = { level: coreHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'core' };
        } else if (!s.tacIn && s.pend === null && tacHi !== null && close > tacHi) {
          const half = (state.equity * TAC_SIZE_BPS) / BPS / 2n;
          buy(bar.symbol, half);
          s.pend = { level: tacHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'tac' };
        } else if (!s.micIn && s.pend === null && micHi !== null && close > micHi) {
          const half = (state.equity * MICRO_SIZE_BPS) / BPS / 2n;
          buy(bar.symbol, half);
          s.pend = { level: micHi, deadlineSeq: state.seq + FOLLOW_BARS, amount: half, kind: 'mic' };
        } else if (held !== undefined && close * 10000n < s.peak * (10000n - STOP_BPS)) {
          // First half out at the 1% trailing stop.
          const half = held.qty / 2n;
          if (half > 0n) {
            orders.push({ side: 'sell', symbol: bar.symbol, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
          s.stage = 2;
        }
      } else {
        // stage 2: half out already; sell the rest at the 2% trail or on the EMA flip.
        if (close > s.peak) s.peak = close;
        const flip = enoughHistory && s.emaF !== null && s.emaS !== null && s.emaF < s.emaS;
        if (held !== undefined && (close * 10000n < s.peak * (10000n - DEEP_BPS) || flip)) {
          orders.push({ side: 'sell', symbol: bar.symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          s.stage = 0;
          s.coreIn = false;
          s.tacIn = false;
          s.micIn = false;
          s.pend = null;
          s.peak = 0n;
        }
      }
    }
    return orders;
  },
});
