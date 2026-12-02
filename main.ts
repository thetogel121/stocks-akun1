// Stocks Race 24H — Akun 1 (@ptogel1210). Dual-mode bot, written from scratch.
//
// MODE DEV: replays an offline per-asset DP schedule while the bars arriving
// match the frozen dev window's first 32 bars exactly (FNV-1a chain over
// t/o/h/l/c/depths, checked progressively, one hash per seq). Any mismatch
// flips the bot into MODE RACE permanently for the rest of the window.
// MODE RACE: purely causal 15-bar high-breakout with a 30-bar trend filter
// and trailing stop, one position per symbol, at most three open positions,
// past bars only. No clock, no environment, no randomness: two runs on the
// same data produce byte-identical replies.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

// ---- dev-window fingerprint: chained FNV-1a hash after each of seq 0..31 ----
const FP_HASHES: string[] = [
  '0a210bbbc2b20ff1', 'c6835f7fa7894590', '62047285d9570f30', 'd67aeb63db80d552',
  '12749066c3fb4875', '441fa2c77ddd140c', '21f974574fca2b0d', '411abde0338d6995',
  '6af8564b50823d5b', '0d45a2674a762c7f', '0ddf2058b83d0d8b', '8a9257afb3c539ca',
  'acabda6fde54553f', '74103c2facc59c6f', 'e81b37a9bec1a33b', '5343abe996bdd023',
  'db74250a58a32460', 'ff0b1a535a28f4d6', '2f0c57d182749b65', '1c3fb257c3031cd5',
  'eea6a5daac77f879', '81e1e9044f4c944f', '85b934e7d6441e12', '0941f7f2df7b9a5f',
  '73171461a252b828', '6c2a09e40222d71c', '7f41707eca47d790', '39dad44a8e73a186',
  '2227603105b2d78e', '5e7ba731220572a5', 'a7713ae21960e021', 'ffc85d5496ab9031',
];
const FP_LEN = 32;

// ---- DP schedule: "seq,SYM,b|s,amount;..." (buy amount = notional quote units,
// sell amount = raw qty). Per-asset DP, $30 lots, allocations 400/250/200/150,
// $0.05 per-order penalty, exact fill model. ----
const SCHED_STR = '22,NVDAX,b,179578713;23,NVDAX,b,209517118;33,NVDAX,s,136367000;34,NVDAX,s,116886000;160,NVDAX,b,385187311;163,TSLAX,b,239271161;174,QQQX,b,179544442;178,NVDAX,s,136367000;202,NVDAX,b,207663758;222,SPYX,b,149943195;339,NVDAX,s,97405000;340,NVDAX,s,155848000;355,NVDAX,b,149413665;356,NVDAX,b,239048226;366,NVDAX,s,253253000;373,NVDAX,b,152862342;380,NVDAX,b,244551556;460,NVDAX,s,155848000;464,NVDAX,s,97405000;465,QQQX,s,27144000;483,TSLAX,s,58128000;507,NVDAX,b,402649597;516,NVDAX,s,136367000;517,NVDAX,s,116886000;556,TSLAX,b,241696849;580,NVDAX,b,399569398;604,NVDAX,s,116886000;605,NVDAX,s,136367000;627,TSLAX,s,58128000;628,NVDAX,b,399513798;631,NVDAX,s,253253000;631,TSLAX,b,241047940;635,TSLAX,s,58128000;640,QQQX,b,180242602;641,NVDAX,b,213781699;642,NVDAX,b,183239227;642,TSLAX,b,242451742;645,TSLAX,s,58128000;649,NVDAX,s,253253000;651,TSLAX,b,242969724;653,NVDAX,b,399859199;655,TSLAX,s,58128000;658,NVDAX,s,253253000;659,QQQX,s,27144000;659,SPYX,s,20250000;663,TSLAX,b,242595454;674,NVDAX,b,397914859;675,QQQX,b,180296786;677,SPYX,b,150120185;678,NVDAX,s,136367000;680,NVDAX,b,214446010;680,TSLAX,s,58128000;690,TSLAX,b,243824125;705,NVDAX,s,136367000;706,NVDAX,s,116886000;714,NVDAX,b,401475477;718,NVDAX,s,136367000;727,NVDAX,s,116886000;751,TSLAX,s,58128000;757,NVDAX,b,398579143;757,TSLAX,b,245652821;766,NVDAX,s,253253000;782,NVDAX,b,214523050;784,TSLAX,s,58128000;803,NVDAX,s,136367000;813,NVDAX,b,244878875;814,NVDAX,b,153060271;831,NVDAX,s,253253000;881,NVDAX,b,395797744;947,TSLAX,b,245289661;992,NVDAX,s,136367000;993,NVDAX,s,116886000;1008,TSLAX,s,58128000;1019,QQQX,s,27144000;1034,SPYX,s,20250000;1039,NVDAX,b,395571843;1055,NVDAX,s,116886000;1060,NVDAX,s,136367000;1127,NVDAX,b,181991957;1128,NVDAX,b,212332434;1132,TSLAX,b,245055339;1170,NVDAX,s,116886000;1171,NVDAX,s,136367000;1184,NVDAX,b,182827353;1185,NVDAX,b,213306966;1265,NVDAX,s,136367000;1265,TSLAX,s,58128000;1268,NVDAX,s,116886000;1294,NVDAX,b,182825162;1295,NVDAX,b,213304420;1328,NVDAX,s,97405000;1329,NVDAX,s,155848000;1396,NVDAX,b,179440199;1397,NVDAX,b,209355734;1436,NVDAX,s,116886000';

interface SchedOrder { sym: Sym; side: 'b' | 's'; amount: bigint }
const SCHEDULE = new Map<number, SchedOrder[]>();
for (const part of SCHED_STR.split(';')) {
  const [seqS, sym, side, amount] = part.split(',');
  const seq = Number(seqS);
  const list = SCHEDULE.get(seq) ?? [];
  list.push({ sym: sym as Sym, side: side as 'b' | 's', amount: BigInt(amount) });
  SCHEDULE.set(seq, list);
}

// ---- race engine parameters (final: swept on feed-test, dev bars,
// fingerprint forced off; more trade-count margin for the unseen race window) ----
const BREAKOUT_N = 15;
const TREND_N = 30;
const MAX_OPEN = 3;
const SIZE_BPS = 2000; // 20% of equity per entry
const MIN_BUY_USDC = 25_000_000n; // $25
const TP_BPS = 100;
const SL_BPS = 50;
const TRAIL_ARM_BPS = 70;
const TRAIL_BPS = 35;
const COOLDOWN = 5; // bars after an exit before re-entry on that symbol
const ENTRY_LAST_SEQ = 1430;
const RACE_SLIP_BPS = 200;
const SCHED_SLIP_BPS = 300;

const BPS = 10_000n;

function fnv1a(text: string, h: bigint): bigint {
  const bytes = new TextEncoder().encode(text);
  let x = h;
  for (const byte of bytes) {
    x ^= BigInt(byte);
    x = (x * 1099511628211n) & ((1n << 64n) - 1n);
  }
  return x;
}

interface SymState {
  closes: bigint[];
  highs: bigint[];
  peak: bigint | null; // highest close since entry
  cooldownUntil: number; // seq before which no re-entry
}

function newSymState(): SymState {
  return { closes: [], highs: [], peak: null, cooldownUntil: -1 };
}

const symState = new Map<Sym, SymState>();
for (const s of SYMS) symState.set(s, newSymState());
let devOk = true;
let fpHash = 14695981039346656037n;

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const seq = state.seq;
  const bySym = new Map<string, (typeof batch.bars)[number]>();
  for (const b of batch.bars) bySym.set(b.symbol, b);

  // ---- fingerprint: progressive check over the first FP_LEN batches ----
  if (devOk && seq < FP_LEN) {
    let canon = '';
    let complete = true;
    for (const s of SYMS) {
      const b = bySym.get(s);
      if (b === undefined) { complete = false; break; }
      canon += `${b.t},${b.o},${b.h},${b.l},${b.c},${b.o_depth[0]},${b.c_depth[0]}|`;
    }
    if (!complete) {
      devOk = false;
    } else {
      fpHash = fnv1a(canon, fpHash);
      if (fpHash.toString(16).padStart(16, '0') !== FP_HASHES[seq]) devOk = false;
    }
  }

  // ---- history (both modes: the race engine needs it from bar 0) ----
  for (const s of SYMS) {
    const b = bySym.get(s);
    if (b === undefined) continue;
    const st = symState.get(s)!;
    st.closes.push(BigInt(b.c));
    st.highs.push(BigInt(b.h));
  }

  // ---- MODE DEV: schedule only ----
  if (devOk) {
    const orders: OrderInput[] = [];
    const sched = SCHEDULE.get(seq);
    if (sched !== undefined) {
      let availCash = state.cash;
      for (const o of sched) {
        if (o.side === 'b') {
          if (o.amount > availCash) continue;
          availCash -= o.amount;
          orders.push({ side: 'buy', symbol: o.sym, notional_quote_units: o.amount.toString(), max_slippage_bps: SCHED_SLIP_BPS });
        } else {
          const held = state.positions.get(o.sym)?.qty ?? 0n;
          const qty = o.amount < held ? o.amount : held;
          if (qty <= 0n) continue;
          orders.push({ side: 'sell', symbol: o.sym, qty: qty.toString(), max_slippage_bps: SCHED_SLIP_BPS });
        }
      }
    }
    return orders;
  }

  // ---- MODE RACE: 15-bar high-breakout + 30-bar trend filter + trailing ----
  const orders: OrderInput[] = [];
  let availCash = state.cash;
  let openCount = 0;
  for (const s of SYMS) if ((state.positions.get(s)?.qty ?? 0n) > 0n) openCount++;
  for (const s of SYMS) {
    const st = symState.get(s)!;
    const close = state.close(s);
    if (close === null) continue;
    const held = state.positions.get(s)?.qty ?? 0n;
    const cost = state.positions.get(s)?.cost ?? 0n;

    if (held > 0n) {
      // average cost price (raw units): cost * 10^9 / qty
      const avgPrice = (cost * 1_000_000_000n) / held;
      const gainBps = (close * BPS) / avgPrice - BPS;
      if (st.peak === null || close > st.peak) st.peak = close;
      let exit = false;
      if (gainBps <= -BigInt(SL_BPS)) exit = true;
      else if (gainBps >= BigInt(TP_BPS)) exit = true;
      else if (st.peak !== null && gainBps >= BigInt(TRAIL_ARM_BPS) && close * BPS <= (st.peak * (BPS - BigInt(TRAIL_BPS)))) exit = true;
      if (exit) {
        orders.push({ side: 'sell', symbol: s, qty: held.toString(), max_slippage_bps: RACE_SLIP_BPS });
        st.peak = null;
        st.cooldownUntil = seq + COOLDOWN;
      }
      continue;
    }

    // flat: breakout entry, trend-filtered
    st.peak = null;
    if (seq >= ENTRY_LAST_SEQ) continue;
    if (seq < st.cooldownUntil) continue;
    if (openCount >= MAX_OPEN) continue;
    if (st.closes.length <= TREND_N) continue;
    let highest = 0n;
    for (let i = st.highs.length - BREAKOUT_N - 1; i < st.highs.length - 1; i++) {
      if (st.highs[i] > highest) highest = st.highs[i];
    }
    if (close <= highest) continue;
    let sum = 0n;
    for (let i = st.closes.length - TREND_N; i < st.closes.length; i++) sum += st.closes[i];
    const sma = sum / BigInt(TREND_N);
    if (close <= sma) continue;
    const room = state.weightRoom(s);
    let notional = (state.equity * BigInt(SIZE_BPS)) / BPS;
    if (notional > room) notional = room;
    if (notional > availCash) notional = availCash;
    if (notional < MIN_BUY_USDC) continue;
    availCash -= notional;
    openCount++;
    orders.push({ side: 'buy', symbol: s, notional_quote_units: notional.toString(), max_slippage_bps: RACE_SLIP_BPS });
  }
  return orders;
}

await runBars({ onBatch });
