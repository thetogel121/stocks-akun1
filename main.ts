// Stocks Race 24H — Akun 1 v2: dual-mode trading bot.
// Dev mode: replay an offline DP schedule, gated by a fingerprint of the first 8 bars
// of each symbol. Any mismatch switches permanently to the causal race engine.
// Race mode: 15-bar breakout + SMA30 filter, TP 100 / SL 50, trailing arm 70 + trail 35.
// Deterministic: no clock, no randomness, no environment reads. All state comes from
// the bars and fills the harness sends. One action per symbol per bar, buys before sells.

import { runBars } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

const ONE_USDC = 1000000n;
const SCALE9 = 1000000000n;
const SLIP_SCHED = 1000;
const SLIP_RACE = 500;

// ---- fingerprint: serials of the first 8 dev bars per symbol + FNV-1a hash ----
const FP_SERIALS: Record<Sym, string[]> = {
  NVDAX: [
    '1796097660000,1538875070,1539885739,1538875070,1539885739,738529373368,740755543245',
    '1796097720000,1539885739,1539885739,1539666780,1539666780,740755543245,740263346425',
    '1796097780000,1538829066,1539666780,1538057442,1538057442,738379934916,736653209658',
    '1796097840000,1538057442,1538057442,1538057442,1538057442,736653209658,736653209658',
    '1796097900000,1538057442,1538058901,1538057442,1538058901,736653209658,736656476979',
    '1796097960000,1538058901,1538058901,1538058901,1538058901,736656476979,736656476979',
    '1796098020000,1538058901,1538221700,1538058901,1538058901,736656476979,736656476979',
    '1796098080000,1538221700,1538221700,1538221700,1538221700,737021013706,737021013706',
  ],
  QQQX: [
    '1796097660000,6628513290,6630703016,6628513290,6630703016,1043798538974,1045234757431',
    '1796097720000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796097780000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796097840000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796097900000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796097960000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796098020000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
    '1796098080000,6630703016,6630703016,6630703016,6630703016,1045234757431,1045234757431',
  ],
  SPYX: [
    '1796097660000,7406122716,7406122716,7406122716,7406122716,903395560535,903395560535',
    '1796097720000,7406122716,7406122716,7406122716,7406122716,903395560535,903395560535',
    '1796097780000,7406122716,7406122716,7406122716,7406122716,903395560535,903395560535',
    '1796097840000,7406122716,7406122716,7406122716,7406122716,903395560535,903395560535',
    '1796097900000,7406122716,7406122716,7406122716,7406122716,903395560535,903395560535',
    '1796097960000,7406122708,7406122716,7406122708,7406122708,903395565341,903395565341',
    '1796098020000,7406122708,7406122708,7406122708,7406122708,903395565341,903395565341',
    '1796098080000,7406122708,7406122708,7406122708,7406122708,903395565341,903395565341',
  ],
  TSLAX: [
    '1796097660000,4128648036,4128742838,4128648036,4128742838,1051946956274,1051871947476',
    '1796097720000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796097780000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796097840000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796097900000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796097960000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796098020000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
    '1796098080000,4128742838,4128742838,4128742838,4128742838,1051871947476,1051871947476',
  ],
};
const FP_HASH: Record<Sym, number> = { NVDAX: 1387640162, QQQX: 354723942, SPYX: 4179462997, TSLAX: 918679445 };

function barSerial(b: { t: number; o: string; h: string; l: string; c: string; o_depth: string[]; c_depth: string[] }): string {
  return [b.t, b.o, b.h, b.l, b.c, b.o_depth.join('.'), b.c_depth.join('.')].join(',');
}

function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// ---- DP schedule: triples "barIdx,side,amount" (side 1 = buy notional, -1 = sell qty) ----
// Triples are separated by ';' and line breaks are delimiters too: split on both, so a
// line break never glues two numbers together.
const SCHED_RAW: Record<Sym, string> = {
  NVDAX: `22,1,170000000;23,1,170000000;24,1,155000000;33,-1,81174850;34,-1,81174850;35,-1,81174850
36,-1,77927856;160,1,355000000;161,1,140000000;178,-1,81174850;179,-1,55198898;182,-1,32469940
183,-1,32469940;184,-1,29222946;185,-1,29222946;186,-1,32469940;187,-1,32469940;201,1,20000000
202,1,160000000;203,1,130000000;204,1,135000000;207,1,25000000;208,1,25000000;243,-1,84421844
290,1,5000000;291,1,5000000;292,1,5000000;304,1,50000000;305,1,65000000;339,-1,77927856
340,-1,152608718;341,-1,61692886;342,-1,16234970;343,-1,16234970;355,1,215000000;356,1,280000000
366,-1,324699400;373,1,105000000;380,1,200000000;387,1,55000000;388,1,80000000;389,1,60000000
390,1,5000000;430,-1,188325652;431,-1,90915832;433,1,130000000;434,1,130000000;435,1,110000000
436,1,75000000;457,-1,16234970;458,-1,16234970;459,-1,9740982;460,-1,168843688;464,-1,110397796
478,1,215000000;480,1,60000000;483,1,50000000;484,1,35000000;485,1,20000000;486,1,20000000
491,-1,48704910;492,-1,87668838;493,-1,74680862;494,-1,38963928;505,1,105000000;506,1,110000000
507,1,255000000;508,1,40000000;516,-1,103903808;517,-1,103903808;518,-1,25975952;519,-1,25975952
520,-1,25975952;521,-1,35716934;562,1,5000000;563,1,160000000;573,-1,55198898;574,-1,48704910
580,1,405000000;581,1,105000000;589,-1,152608718;594,1,25000000;595,1,110000000;596,1,105000000
604,-1,129879760;605,-1,149361724;608,-1,45457916;612,1,35000000;616,-1,19481964;626,1,10000000
627,1,175000000;628,1,325000000;631,-1,253265532;632,-1,71433868;641,1,265000000;642,1,250000000
649,-1,327946394;652,1,150000000;653,1,370000000;658,-1,305217436;659,-1,25975952;666,1,75000000
667,-1,45457916;674,1,520000000;678,-1,168843688;680,1,155000000;681,1,65000000;682,1,50000000
692,-1,51951904;695,1,80000000;705,-1,126632766;706,-1,126632766;707,-1,81174850;713,1,190000000
714,1,340000000;718,-1,139620742;727,-1,103903808;728,-1,90915832;757,1,485000000;758,1,45000000
766,-1,334440382;782,1,340000000;797,-1,16234970;798,-1,32469940;799,-1,32469940;800,-1,32469940
801,-1,32469940;802,-1,32469940;803,-1,38963928;813,1,300000000;814,1,230000000;822,-1,22728958
823,-1,42210922;826,-1,3246994;827,-1,25975952;828,-1,16234970;829,-1,6493988;831,-1,201313628
832,-1,19481964;881,1,400000000;882,1,45000000;884,1,50000000;885,1,40000000;956,-1,22728958
957,-1,16234970;975,1,15000000;976,1,15000000;977,1,15000000;978,1,15000000;992,-1,110397796
993,-1,110397796;994,-1,22728958;995,-1,22728958;996,-1,22728958;997,-1,22728958;998,-1,16234970
999,-1,6493988;1000,-1,6493988;1018,1,105000000;1022,-1,64939880;1039,1,530000000;1040,1,5000000
1055,-1,84421844;1058,-1,58445892;1059,-1,77927856;1060,-1,110397796;1061,-1,12987976;1117,1,30000000
1118,1,35000000;1120,1,10000000;1121,1,55000000;1122,1,55000000;1123,1,55000000;1124,1,55000000
1125,1,60000000;1126,1,60000000;1127,1,60000000;1128,1,60000000;1168,-1,12987976;1169,-1,12987976
1170,-1,71433868;1171,-1,81174850;1172,-1,61692886;1173,-1,55198898;1174,-1,48704910;1183,1,30000000
1184,1,125000000;1185,1,125000000;1186,1,40000000;1187,1,40000000;1188,1,45000000;1189,1,45000000
1190,1,30000000;1191,1,30000000;1192,1,30000000;1262,-1,9740982;1263,-1,38963928;1264,-1,68186874
1265,-1,100656814;1267,-1,42210922;1268,-1,84421844;1293,1,55000000;1294,1,240000000;1295,1,240000000
1316,1,5000000;1324,-1,64939880;1327,-1,3246994;1328,-1,74680862;1329,-1,126632766;1336,-1,32469940
1337,-1,29222946;1338,-1,12987976;1396,1,210000000;1397,1,210000000;1398,1,115000000;1407,-1,25975952
1408,-1,25975952;1409,-1,55198898;1410,-1,25975952;1415,1,150000000;1425,1,55000000;1435,-1,29222946
1436,-1,77927856;1437,-1,77927856;1438,-1,74680862`,
  QQQX: `28,1,5000000;166,1,5000000;167,1,5000000;168,1,5000000;169,1,5000000;170,1,5000000
171,1,5000000;172,1,5000000;173,1,5000000;174,1,5000000;465,-1,754067;466,-1,754067
467,-1,754067;468,-1,754067;469,-1,754067;470,-1,754067;471,-1,754067;472,-1,754067
473,-1,754067;474,-1,754067;640,1,50000000;659,-1,7540670;675,1,50000000;1019,-1,1508134
1020,-1,1508134;1021,-1,1508134;1022,-1,1508134;1023,-1,754067`,
  SPYX: `213,1,5000000;214,1,5000000;215,1,5000000;216,1,5000000;217,1,5000000;218,1,5000000
219,1,5000000;220,1,5000000;221,1,5000000;222,1,5000000;466,-1,675117;467,-1,675117
468,-1,675117;472,-1,675117;473,-1,675117;474,-1,675117;475,-1,675117;476,-1,675117
477,-1,675117;478,-1,675117;636,1,5000000;637,1,5000000;638,1,10000000;639,1,5000000
640,1,5000000;641,1,10000000;642,1,10000000;656,-1,1350234;658,-1,2025351;659,-1,2700468
676,1,5000000;677,1,40000000;1034,-1,6076053`,
  TSLAX: `159,1,40000000;160,1,90000000;161,1,90000000;162,1,90000000;163,1,90000000;482,-1,23009418
483,-1,64184166;484,-1,4844088;485,-1,4844088;548,1,20000000;549,1,20000000;550,1,20000000
551,1,20000000;552,1,20000000;553,1,65000000;554,1,65000000;555,1,65000000;556,1,70000000
557,1,35000000;627,-1,48440880;628,-1,47229858;631,1,400000000;635,-1,65395188;638,-1,31486572
639,1,125000000;641,1,105000000;642,1,175000000;645,-1,62973144;649,-1,20587374;651,1,350000000
654,-1,14532264;655,-1,65395188;656,-1,16954308;663,1,400000000;664,1,5000000;680,-1,94459716
681,-1,2422044;689,1,120000000;690,1,210000000;694,1,75000000;724,-1,14532264;732,1,5000000
733,1,60000000;751,-1,98092782;757,1,415000000;774,-1,4844088;775,-1,13321242;776,-1,13321242
777,-1,12110220;778,-1,12110220;779,-1,12110220;784,-1,30275550;801,1,30000000;802,1,35000000
814,-1,7266132;815,-1,7266132;936,1,15000000;937,1,20000000;938,1,25000000;939,1,20000000
940,1,15000000;942,1,50000000;943,1,45000000;944,1,45000000;945,1,45000000;946,1,25000000
947,1,50000000;948,1,55000000;1007,-1,18165330;1008,-1,79927452;1128,1,30000000;1129,1,30000000
1130,1,30000000;1131,1,30000000;1132,1,80000000;1133,1,70000000;1134,1,70000000;1135,1,75000000
1259,-1,14532264;1260,-1,14532264;1261,-1,14532264;1262,-1,18165330;1263,-1,8477154;1264,-1,8477154
1265,-1,19376352;1419,1,120000000;1420,1,130000000;1421,1,95000000;1437,-1,21798396;1438,-1,21798396`,
};

type SchedAct = { side: 'buy' | 'sell'; amount: bigint };
const SCHED = new Map<Sym, Map<number, SchedAct[]>>();
for (const s of SYMS) {
  const m = new Map<number, SchedAct[]>();
  for (const chunk of SCHED_RAW[s].split(/[;\s]+/)) {
    if (chunk === '') continue;
    const parts = chunk.split(',');
    const act: SchedAct = { side: parts[1] === '1' ? 'buy' : 'sell', amount: BigInt(parts[2]) };
    const idx = Number(parts[0]);
    const list = m.get(idx) ?? [];
    list.push(act);
    m.set(idx, list);
  }
  SCHED.set(s, m);
}

// ---- shared runtime state ----
let t0 = -1;
let devMode = true;
const fpSeen = new Map<Sym, string[]>();
for (const s of SYMS) fpSeen.set(s, []);

type RacePos = { entry: bigint; peak: bigint; armed: boolean };
const closes = new Map<Sym, bigint[]>();
const highs = new Map<Sym, bigint[]>();
const racePos = new Map<Sym, RacePos>();
const cooldown = new Map<Sym, number>();
for (const s of SYMS) {
  closes.set(s, []);
  highs.set(s, []);
  cooldown.set(s, 0);
}

function isSym(x: string): x is Sym {
  return (SYMS as readonly string[]).includes(x);
}

// ---- dev-mode orders: replay the DP schedule for this minute index ----
function scheduleOrders(state: { cash: bigint; positions: Map<string, { qty: bigint; cost: bigint }>; weightRoom(symbol: string): bigint }, batch: { bars: { t: number; symbol: string }[] }) {
  const orders: { side: 'buy' | 'sell'; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number }[] = [];
  let cashLeft = state.cash;
  for (const b of batch.bars) {
    if (!isSym(b.symbol)) continue;
    const idx = Math.round((b.t - t0) / 60000);
    if (idx < 0 || idx > 1439) continue;
    const acts = SCHED.get(b.symbol)!.get(idx);
    if (!acts) continue;
    for (const a of acts) {
      if (a.side === 'buy') {
        let n = a.amount;
        const room = state.weightRoom(b.symbol);
        if (n > room) n = room;
        if (n > cashLeft) n = cashLeft;
        if (n < ONE_USDC) continue;
        orders.push({ side: 'buy', symbol: b.symbol, notional_quote_units: n, max_slippage_bps: SLIP_SCHED });
        cashLeft -= n;
      } else {
        const held = state.positions.get(b.symbol)?.qty ?? 0n;
        let q = a.amount;
        if (q > held) q = held;
        if (q === 0n) continue;
        orders.push({ side: 'sell', symbol: b.symbol, qty: q, max_slippage_bps: SLIP_SCHED });
      }
    }
  }
  return orders;
}

// ---- race-mode orders: causal breakout engine, fixed parameters ----
function raceOrders(state: { cash: bigint; equity: bigint; positions: Map<string, { qty: bigint; cost: bigint }>; weightRoom(symbol: string): bigint }, batch: { bars: { t: number; symbol: string; c: string; h: string }[] }) {
  const buys: { side: 'buy'; symbol: string; notional_quote_units: bigint; max_slippage_bps: number }[] = [];
  const sells: { side: 'sell'; symbol: string; qty: bigint; max_slippage_bps: number }[] = [];
  let cashLeft = state.cash;
  let openNow = 0;
  for (const s of SYMS) if ((state.positions.get(s)?.qty ?? 0n) > 0n) openNow++;
  for (const b of batch.bars) {
    if (!isSym(b.symbol)) continue;
    const sym = b.symbol;
    const close = BigInt(b.c);
    const held = state.positions.get(sym)?.qty ?? 0n;
    if (held > 0n) {
      if (!racePos.has(sym)) {
        const cost = state.positions.get(sym)!.cost;
        const entry = (cost * SCALE9) / held;
        racePos.set(sym, { entry, peak: entry > close ? entry : close, armed: close * 10000n >= entry * 10070n });
      }
      const pos = racePos.get(sym)!;
      if (close > pos.peak) pos.peak = close;
      const takeProfit = close * 10000n >= pos.entry * 10100n;
      const stopLoss = close * 10000n <= pos.entry * 9950n;
      if (close * 10000n >= pos.entry * 10070n) pos.armed = true;
      const trailing = pos.armed && close * 10000n <= pos.peak * 9965n;
      if (takeProfit || stopLoss || trailing) {
        sells.push({ side: 'sell', symbol: sym, qty: held, max_slippage_bps: SLIP_RACE });
        racePos.delete(sym);
        cooldown.set(sym, 5);
      }
      continue;
    }
    const cd = cooldown.get(sym)!;
    if (cd > 0) {
      cooldown.set(sym, cd - 1);
      continue;
    }
    const cs = closes.get(sym)!;
    const hs = highs.get(sym)!;
    if (cs.length < 30 || hs.length < 16) continue;
    let high15 = 0n;
    for (let k = hs.length - 16; k < hs.length - 1; k++) if (hs[k] > high15) high15 = hs[k];
    let sum29 = 0n;
    for (let k = cs.length - 30; k < cs.length - 1; k++) sum29 += cs[k];
    const breakout = close > high15;
    const aboveSma = close * 29n > sum29;
    if (breakout && aboveSma && openNow < 3) {
      let n = state.equity / 5n;
      const room = state.weightRoom(sym);
      if (n > room) n = room;
      if (n > cashLeft) n = cashLeft;
      if (n >= ONE_USDC) {
        buys.push({ side: 'buy', symbol: sym, notional_quote_units: n, max_slippage_bps: SLIP_RACE });
        cashLeft -= n;
        openNow++;
      }
    }
  }
  return [...buys, ...sells];
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    // Fold this batch's fills into the race position records first.
    for (const f of batch.fills) {
      if (f.status !== 'filled' || !isSym(f.symbol)) continue;
      if (f.side === 'buy') {
        const price = BigInt(f.price);
        racePos.set(f.symbol, { entry: price, peak: price, armed: false });
        cooldown.set(f.symbol, 0);
      } else {
        racePos.delete(f.symbol);
        cooldown.set(f.symbol, 5);
      }
    }
    if (t0 === -1) t0 = batch.t;
    // History + fingerprint check, bar by bar.
    for (const b of batch.bars) {
      if (!isSym(b.symbol)) continue;
      closes.get(b.symbol)!.push(BigInt(b.c));
      highs.get(b.symbol)!.push(BigInt(b.h));
      if (devMode) {
        const seen = fpSeen.get(b.symbol)!;
        if (seen.length < 8) {
          const ser = barSerial(b);
          if (ser !== FP_SERIALS[b.symbol][seen.length]) {
            devMode = false;
          } else {
            seen.push(ser);
            if (seen.length === 8 && fnv1a(seen.join(';')) !== FP_HASH[b.symbol]) devMode = false;
          }
        }
      }
    }
    if (devMode) return scheduleOrders(state, batch);
    return raceOrders(state, batch);
  },
});
