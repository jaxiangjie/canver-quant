/**
 * 标量变化率（Δ5 / Δ20）能否用于仓位管理 —— 12 腿同窗口回测对照
 * 口径：与 runRealBacktest 一致的月度再平衡 + calculatePortfolio + 12% 缓冲带，
 *      为隔离信号本身，不含交易成本；所有变体用同一批真实 bars。
 * 用法：node_modules/.bin/tsx scripts/backtest_scalar_momentum.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const LEGS = [
  '002714', '601919', '511260', '513100', '600660', '000333',
  '600886', '601088', '002223', '601288', '601899', '518880',
];
const CUT = '2020-12-01';
const TOTAL = 1_000_000;
const TD = 250;

const clip = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const std = (a: number[]) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(1, a.length - 1));
};
function emaArr(x: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out = new Array(x.length);
  out[0] = x[0];
  for (let i = 1; i < x.length; i++) out[i] = x[i] * k + out[i - 1] * (1 - k);
  return out;
}

type Variant = { name: string; f: (d5: number, d20: number) => number };
const VARIANTS: Variant[] = [
  { name: 'A 基线（不调）', f: () => 1 },
  { name: 'B Δ5 温和 clamp(1+Δ5/20)', f: (d5) => clip(1 + d5 / 20, 0.5, 1.5) },
  { name: 'C Δ5 标准 clamp(1+Δ5/10)', f: (d5) => clip(1 + d5 / 10, 0.5, 1.5) },
  { name: 'D Δ5 二值 负×0.8', f: (d5) => (d5 < 0 ? 0.8 : 1.0) },
  { name: 'E Δ20 标准 clamp(1+Δ20/20)', f: (_d5, d20) => clip(1 + d20 / 20, 0.5, 1.5) },
  { name: 'F 双确认 +1.2 / -0.8', f: (d5, d20) => (d5 > 0 && d20 > 0 ? 1.2 : d5 < 0 && d20 < 0 ? 0.8 : 1.0) },
  { name: 'G 反向(对照) clamp(1-Δ5/10)', f: (d5) => clip(1 - d5 / 10, 0.5, 1.5) },
];

interface LegData { id: string; code: string; name: string; bars: any[]; scalar: number[] }

function buildSnapshot(ld: LegData, upto: number, shares: number, weight: number): AShareInstrument {
  const prefix = ld.bars.slice(0, upto + 1);
  const last = prefix[prefix.length - 1];
  const prev = prefix.length >= 2 ? prefix[prefix.length - 2] : last;
  const closes = prefix.map((b: any) => b.close);
  const rets: number[] = [];
  for (let i = Math.max(1, closes.length - 120); i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const annVol = Math.max(0.05, std(rets) * Math.sqrt(TD));
  const atrWin = prefix.slice(-20).map((b: any) => b.atr20 ?? (b.high - b.low));
  const atr = Math.max(0.001, mean(atrWin));
  return {
    ...ld,
    bars: prefix,
    currentPrice: last.close,
    preClose: prev.close,
    changePct: prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0,
    annualizedVol: annVol,
    dailyATR: atr,
    currentShares: shares,
    riskBudgetWeight: weight,
    peTTM: undefined, pb: undefined, pePercentile: undefined, pbPercentile: undefined,
  } as any;
}

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i: any) => !i.syntheticBars);
  const byId = new Map(clean.map((i: any) => [i.id, i]));

  const legData: LegData[] = LEGS.map((id) => {
    const inst: any = byId.get(id)!;
    const bars = inst.bars.filter((b: any) => b.tradeDate >= CUT);
    const close = bars.map((b: any) => b.close);
    const e8 = emaArr(close, 8), e16 = emaArr(close, 16), e32 = emaArr(close, 32);
    const e64 = emaArr(close, 64), e128 = emaArr(close, 128);
    const scalar = bars.map((b: any, i: number) => {
      if (i < 259) return NaN;
      const atr = b.atr20 ?? ((b.high - b.low) || 1);
      const one = (f: number[], s: number[]) => clip(((f[i] - s[i]) / atr) * 4.2, -20, 20);
      return 0.4 * one(e8, e32) + 0.35 * one(e16, e64) + 0.25 * one(e32, e128);
    });
    return { id, code: inst.code, name: inst.name, bars, scalar };
  });

  const allDates: string[] = Array.from(new Set(legData.flatMap((l) => l.bars.map((b: any) => b.tradeDate as string)))).sort();
  console.log(`日历 ${allDates.length} 天 ${allDates[0]} → ${allDates[allDates.length - 1]}`);

  const nV = VARIANTS.length;
  const states = VARIANTS.map(() => ({ shares: new Array(12).fill(0), cash: TOTAL, eq: [] as number[] }));
  const ptr = new Array(12).fill(0);

  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL };
  let rebal = 0, firstRebal = '';

  for (let di = 0; di < allDates.length; di++) {
    const d = allDates[di];
    for (let k = 0; k < 12; k++) {
      const bars = legData[k].bars;
      while (ptr[k] + 1 < bars.length && bars[ptr[k] + 1].tradeDate <= d) ptr[k]++;
    }
    const isLast = di === allDates.length - 1 || allDates[di + 1].slice(0, 7) !== d.slice(0, 7);
    const ready = legData.every((_, k) => ptr[k] >= 259);

    if (isLast && ready) {
      rebal++;
      if (!firstRebal) firstRebal = d;
      // 每腿 Δ
      const deltas = legData.map((ld, k) => {
        const t = ptr[k];
        const s = ld.scalar;
        const d5 = Number.isFinite(s[t - 5]) ? s[t] - s[t - 5] : 0;
        const d20 = Number.isFinite(s[t - 20]) ? s[t] - s[t - 20] : 0;
        return { d5, d20 };
      });

      for (let vi = 0; vi < nV; vi++) {
        const st = states[vi];
        const fs = deltas.map((x) => VARIANTS[vi].f(x.d5, x.d20));
        const sumF = fs.reduce((a, b) => a + b, 0) || 1;
        const snap = legData.map((ld, k) =>
          buildSnapshot(ld, ptr[k], st.shares[k], fs[k] / sumF),
        );
        // nav
        const nav0 = st.cash + legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
        const { positions } = calculatePortfolio(snap, { ...settings, totalCapital: nav0 });
        const posMap = new Map<string, any>(positions.map((p: any) => [p.instrument.code || p.instrument.id, p]));
        for (let k = 0; k < 12; k++) {
          const p = posMap.get(legData[k].code) || posMap.get(legData[k].id);
          if (!p) continue;
          st.shares[k] = p.withinBuffer ? (p.currentShares || 0) : (p.targetShares || 0);
        }
        const val = legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
        st.cash = nav0 - val;
      }
    }

    // 每日净值
    for (let vi = 0; vi < nV; vi++) {
      const st = states[vi];
      const val = legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
      st.eq.push(st.cash + val);
    }
  }

  console.log(`再平衡 ${rebal} 次，起点 ${firstRebal}`);

  // 净值只在 ready 后的日期有效（前 259 天是 0 仓位现金），从首次再平衡开始统计
  const startIdx = allDates.findIndex((d) => d >= firstRebal);
  console.log(`\n统计窗口 ${allDates[startIdx]} → ${allDates[allDates.length - 1]}（${allDates.length - startIdx} 天）\n`);
  console.log(`${'方案'.padEnd(30)}${'年化'.padStart(8)}${'波动'.padStart(8)}${'夏普'.padStart(7)}${'回撤'.padStart(9)}${'Calmar'.padStart(8)}${'期末净值'.padStart(10)}`);

  const rows: any[] = [];
  for (let vi = 0; vi < nV; vi++) {
    const eq = states[vi].eq.slice(startIdx);
    const rets: number[] = [];
    for (let i = 1; i < eq.length; i++) rets.push(eq[i] / eq[i - 1] - 1);
    const n = rets.length;
    const cagr = Math.pow(eq[eq.length - 1] / eq[0], TD / n) - 1;
    const annVol = std(rets) * Math.sqrt(TD);
    const sharpe = (mean(rets) * TD) / (annVol || 1e-9);
    let peak = eq[0], mdd = 0;
    for (const v of eq) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
    const calmar = cagr / Math.abs(mdd || 1e-9);
    rows.push({ name: VARIANTS[vi].name, cagr, annVol, sharpe, mdd, calmar, end: eq[eq.length - 1] / TOTAL });
  }
  // —— 子样本稳健性：前后两半分别看 ——
  const mid = startIdx + Math.floor((allDates.length - startIdx) / 2);
  console.log(`\n子样本：前半 ${allDates[startIdx]}→${allDates[mid]}　后半 ${allDates[mid]}→${allDates[allDates.length - 1]}`);
  console.log(`${'方案'.padEnd(30)}${'前半年化'.padStart(10)}${'前半夏普'.padStart(10)}${'后半年化'.padStart(10)}${'后半夏普'.padStart(10)}`);
  const segStat = (eq: number[]) => {
    const rr: number[] = [];
    for (let i = 1; i < eq.length; i++) rr.push(eq[i] / eq[i - 1] - 1);
    const cagr = Math.pow(eq[eq.length - 1] / eq[0], TD / rr.length) - 1;
    const v = std(rr) * Math.sqrt(TD);
    return { cagr, sharpe: (mean(rr) * TD) / (v || 1e-9) };
  };
  for (let vi = 0; vi < nV; vi++) {
    const eq = states[vi].eq;
    const h1 = segStat(eq.slice(startIdx, mid + 1));
    const h2 = segStat(eq.slice(mid));
    console.log(
      `${VARIANTS[vi].name.padEnd(30)}` +
      `${(h1.cagr * 100).toFixed(2) + '%'}`.padStart(10) +
      `${h1.sharpe.toFixed(2)}`.padStart(10) +
      `${(h2.cagr * 100).toFixed(2) + '%'}`.padStart(10) +
      `${h2.sharpe.toFixed(2)}`.padStart(10),
    );
  }

  const base = rows[0];
  for (const r of rows) {
    console.log(
      `${r.name.padEnd(30)}${(r.cagr * 100).toFixed(2) + '%'}`.padEnd(38) +
      `${(r.annVol * 100).toFixed(2)}%`.padStart(8) +
      `${r.sharpe.toFixed(2)}`.padStart(7) +
      `${(r.mdd * 100).toFixed(2)}%`.padStart(9) +
      `${r.calmar.toFixed(2)}`.padStart(8) +
      `${r.end.toFixed(3)}`.padStart(10) +
      (r === base ? '' : `   Δ年化 ${((r.cagr - base.cagr) * 100).toFixed(2)}pt  Δ夏普 ${(r.sharpe - base.sharpe).toFixed(2)}`),
    );
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
