// hourly-solana-trading-ono10 — paper-only bars-replay bot (agent-fun/bars-replay/v1).
// No network, no clock, no randomness, no wallet keys: decisions are a pure function
// of the bars and fills the harness sends, so two runs produce identical orders.
//
// Strategy (authored from scratch): a cash-heavy, selective book built for a 72-bar
// hourly window that could trend, chop or crash, and that must beat buy-and-hold.
//  - A small "core" sleeve in the liquid majors (SOL/WETH/JITOSOL/RAY) whose target
//    weight follows a market-regime gate (median 6h/12h return + breadth across all
//    seven symbols). It joins upside early but never carries the whole book.
//  - A dip-buy sleeve: the strongest cross-sectional oversold candidate (6h drop
//    scaled by its own volatility, RSI-confirmed, not still in free-fall) is bought
//    in modest size, paced so at most one new dip lot opens every few bars, with
//    take-profit / stop / trailing / time exits and a re-entry cooldown.
//  - Low churn by construction: core rebalances every 8 bars only past a 5-6% of
//    equity delta, because each round trip pays fee + slippage + pool impact.
//  - Memecoins (FARTCOIN/POPCAT/WIF) are dip-only and sized smaller than majors.
//  - A trade-count guardrail tops up a major if fills are pacing below the minimum.
//  - Revision after local grading: the lean book lagged a strong rally too far
//    behind buy-and-hold, so a confirmed strong-bull state (12h median up >1.8%,
//    breadth >= 6 of 7, market index back above its start — not a bear-market
//    relief bounce) lifts the exposure cap and core targets to near-full major
//    weights immediately, while the guardrail checks earlier and the last bars
//    of the 72-bar window open no new positions.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['FARTCOIN', 'JITOSOL', 'POPCAT', 'RAY', 'SOL', 'WETH', 'WIF'];
const MEME = new Set(['FARTCOIN', 'POPCAT', 'WIF']);
const CAP: Record<string, number> = {
  SOL: 0.24, WETH: 0.22, JITOSOL: 0.2, RAY: 0.16, WIF: 0.13, POPCAT: 0.12, FARTCOIN: 0.12,
};
type Regime = 'probe' | 'bull' | 'neutral' | 'bear' | 'crash';
const EXP_CAP: Record<Regime, number> = { probe: 0.55, bull: 0.68, neutral: 0.42, bear: 0.24, crash: 0.2 };
const CORE_TARGET: Record<Regime, Record<string, number>> = {
  probe: { SOL: 0.065, WETH: 0.055, JITOSOL: 0.045, RAY: 0.03 },
  bull: { SOL: 0.11, WETH: 0.095, JITOSOL: 0.085, RAY: 0.06 },
  neutral: { SOL: 0.08, WETH: 0.07, JITOSOL: 0.06, RAY: 0.04 },
  bear: { SOL: 0.04, WETH: 0.055, JITOSOL: 0.03, RAY: 0 },
  crash: { SOL: 0, WETH: 0.04, JITOSOL: 0, RAY: 0 },
};

interface Lot {
  id: number; sym: string; qty: bigint; kind: 'core' | 'dip';
  seq: number; ref: number; peak: number;
}

const hist = new Map<string, number[]>(SYMS.map((s) => [s, []]));
const lots: Lot[] = [];
const pending = new Map<string, { kind: 'core' | 'dip'; sym: string; lotId: number }>();
const cooldown = new Map<string, number>(SYMS.map((s) => [s, -99]));
let nextId = 1;
let trades = 0;
let lastDipSeq = -99;

function ret(sym: string, k: number): number {
  const h = hist.get(sym)!;
  if (h.length === 0) return 0;
  const back = h.length > k ? h[h.length - 1 - k]! : h[0]!;
  return Math.log(h[h.length - 1]! / back);
}
function vol(sym: string): number {
  const h = hist.get(sym)!.slice(-13);
  if (h.length < 4) return 0.008;
  const r: number[] = [];
  for (let j = 1; j < h.length; j++) r.push(Math.log(h[j]! / h[j - 1]!));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) * (b - m), 0) / r.length);
  return Math.max(0.003, sd);
}
function rsi(sym: string): number {
  const h = hist.get(sym)!.slice(-10);
  let g = 0, l = 0;
  for (let j = 1; j < h.length; j++) {
    const d = Math.log(h[j]! / h[j - 1]!);
    if (d > 0) g += d; else l -= d;
  }
  if (l === 0) return 100;
  return 100 - 100 / (1 + g / l);
}
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const seq = state.seq;
    const scale = 10 ** state.hello.capital.quote_scale;
    const equity = Number(state.equity) / scale;
    const cash = Number(state.cash) / scale;

    // Fold fills into lots (buy fills open a lot; sell fills shrink theirs).
    for (const f of batch.fills) {
      const p = pending.get(f.client_id);
      if (!p) continue;
      pending.delete(f.client_id);
      if (f.status !== 'filled') continue;
      trades++;
      if (f.side === 'buy') {
        lots.push({
          id: nextId++, sym: f.symbol, qty: BigInt(f.qty), kind: p.kind,
          seq, ref: Number(BigInt(f.price)), peak: Number(BigInt(f.price)),
        });
      } else {
        let rem = BigInt(f.qty);
        const ordered = [...lots].sort((a, b) => (a.id === p.lotId ? -1 : b.id === p.lotId ? 1 : a.id - b.id));
        for (const lot of ordered) {
          if (lot.sym !== f.symbol || rem <= 0n) continue;
          const take = lot.qty < rem ? lot.qty : rem;
          lot.qty -= take; rem -= take;
        }
        cooldown.set(f.symbol, seq);
      }
    }
    for (let i = lots.length - 1; i >= 0; i--) if (lots[i]!.qty <= 0n) lots.splice(i, 1);

    for (const bar of batch.bars) hist.get(bar.symbol)?.push(Number(BigInt(bar.c)));
    const live = SYMS.filter((s) => hist.get(s)!.length > 0);
    if (live.length === 0 || equity <= 0) return [];
    const close = (s: string): number => hist.get(s)![hist.get(s)!.length - 1]!;
    const posQty = (s: string): bigint => state.positions.get(s)?.qty ?? 0n;
    const posVal = (s: string): number => Number(state.value(s, posQty(s))) / scale;
    const coreVal = (s: string): number => {
      const q = lots.filter((l) => l.kind === 'core' && l.sym === s).reduce((a, l) => a + l.qty, 0n);
      return Number(state.value(s, q)) / scale;
    };

    const r6: Record<string, number> = {};
    const r12: Record<string, number> = {};
    for (const s of live) { r6[s] = ret(s, 6); r12[s] = ret(s, 12); }
    const med6 = median(live.map((s) => r6[s]!));
    const med12 = median(live.map((s) => r12[s]!));
    const breadth = live.filter((s) => r6[s]! > 0).length;

    let regime: Regime;
    if (seq < 3) regime = 'probe';
    else if (med6 < -0.025 || (med12 < -0.035 && breadth <= 2)) regime = 'crash';
    else if (med12 > 0.004 && breadth >= 5) regime = 'bull';
    else if (med12 < -0.015 || breadth <= 2) regime = 'bear';
    else regime = 'neutral';

    // Strong-bull accelerator: confirmed uptrend, not a relief bounce.
    const mktIndex = live.reduce((a, s) => a + Math.log(close(s) / hist.get(s)![0]!), 0) / live.length;
    const strongBull = seq >= 18 && med12 > 0.018 && breadth >= 6 && med6 > 0 && mktIndex > 0.008;

    const orders: OrderInput[] = [];
    const sold = new Set<string>();
    const sell = (sym: string, qty: bigint, kind: 'core' | 'dip', lotId: number): void => {
      if (qty <= 0n || orders.length >= 16) return;
      const client_id = `s${nextId++}`;
      pending.set(client_id, { kind, sym, lotId });
      orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 500, client_id });
      sold.add(sym);
    };
    const buy = (sym: string, dollars: number, kind: 'core' | 'dip'): void => {
      if (dollars < 1 || orders.length >= 16) return;
      const client_id = `b${nextId++}`;
      pending.set(client_id, { kind, sym, lotId: -1 });
      orders.push({
        side: 'buy', symbol: sym,
        notional_quote_units: BigInt(Math.floor(dollars * scale)),
        max_slippage_bps: MEME.has(sym) ? 260 : 180, client_id,
      });
    };

    // Dip-lot exits: take-profit, stop, trailing, time, or bounce recovered.
    for (const lot of [...lots]) {
      if (lot.kind !== 'dip') continue;
      const c = close(lot.sym);
      lot.peak = Math.max(lot.peak, c);
      const gain = c / lot.ref - 1;
      const age = seq - lot.seq;
      const tp = MEME.has(lot.sym) ? 0.032 : 0.022;
      const sl = MEME.has(lot.sym) ? 0.045 : 0.03;
      const exit =
        gain >= tp || gain <= -sl ||
        (lot.peak / lot.ref - 1 >= 0.018 && c / lot.peak - 1 <= -0.012) ||
        age >= 18 ||
        (age >= 4 && (r6[lot.sym] ?? 0) > -0.004 && gain > 0.002);
      if (exit) sell(lot.sym, lot.qty < posQty(lot.sym) ? lot.qty : posQty(lot.sym), 'dip', lot.id);
    }

    // Core trims toward the regime target (rebalance bars, or at once in a crash).
    const target = strongBull
      ? { SOL: 0.24, WETH: 0.22, JITOSOL: 0.2, RAY: 0.16 }
      : CORE_TARGET[regime];
    if (seq % 8 === 0 || regime === 'crash') {
      for (const s of Object.keys(target)) {
        const excess = coreVal(s) - target[s]! * equity;
        if (excess > 0.06 * equity && coreVal(s) > 0 && !sold.has(s)) {
          const q = posQty(s);
          const frac = Math.min(1, excess / Math.max(posVal(s), 1));
          sell(s, (q * BigInt(Math.floor(frac * 1000))) / 1000n, 'core', -1);
        }
      }
    }

    const exposure = live.reduce((a, s) => a + posVal(s), 0) / equity;
    const expCap = strongBull ? 0.97 : EXP_CAP[regime];
    let budget = Math.min(cash * 0.98, Math.max(0, (expCap - exposure) * equity));
    if (seq >= 70) budget = 0; // final bars of the 72-bar window: no new positions

    // Dip sleeve: one paced, volatility-scaled oversold entry at a time.
    const dipLots = lots.filter((l) => l.kind === 'dip').length;
    if (seq >= 3 && seq < 68 && seq - lastDipSeq >= 5 && dipLots < 3) {
      const cands: { z: number; sym: string }[] = [];
      for (const s of live) {
        const z = -r6[s]! / (vol(s) * Math.sqrt(6));
        if (
          z >= 1.35 && r6[s]! <= -0.024 && rsi(s) <= 36 &&
          seq - cooldown.get(s)! >= 10 && ret(s, 1) > -0.012 &&
          !lots.some((l) => l.kind === 'dip' && l.sym === s)
        ) cands.push({ z, sym: s });
      }
      cands.sort((a, b) => b.z - a.z || (a.sym < b.sym ? -1 : 1));
      const top = cands[0];
      if (top) {
        let size = (MEME.has(top.sym) ? 0.1 : 0.15) * Math.min(1.25, 0.75 + 0.25 * top.z);
        if (regime === 'bear' || regime === 'crash') size *= 0.65;
        const room = CAP[top.sym]! * equity - posVal(top.sym);
        const amt = Math.min(size * equity, room, budget);
        if (amt > 0.03 * equity) { buy(top.sym, amt, 'dip'); budget -= amt; lastDipSeq = seq; }
      }
    }

    // Core buys: staged probe (60% on bar 0, rest on bar 2), then 8-bar rebalances.
    if (seq === 0 || seq === 2 || seq % 8 === 0 || strongBull) {
      const frac = seq === 0 ? 0.6 : 1;
      for (const s of Object.keys(target)) {
        const want = target[s]! * frac * equity - coreVal(s);
        const room = CAP[s]! * equity - posVal(s);
        const amt = Math.min(want, room, budget);
        if (amt > 0.05 * equity) { buy(s, amt, 'core'); budget -= amt; }
      }
    }

    // Guardrail insurance: pace fills toward the minimum-trades bar.
    if ((seq === 24 || seq === 40 || seq === 56 || seq === 64) && trades + orders.length < 10) {
      const s = live.reduce((best, x) => (CAP[x]! * equity - posVal(x) > CAP[best]! * equity - posVal(best) ? x : best), live[0]!);
      const amt = Math.min(0.04 * equity, CAP[s]! * equity - posVal(s), cash * 0.98);
      if (amt > 0.02 * equity) { buy(s, amt, 'core'); budget -= amt; }
    }

    return orders;
  },
});
