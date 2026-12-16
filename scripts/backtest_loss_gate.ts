/**
 * “亏损打折”基本面闸门 —— 12 腿回测对照
 * 规则：as-of PE 缺失（= TTM 亏损，数据源百度在亏损期不返回 PE）→ 仓位权重打折
 * 口径：与 runRealBacktest 一致的月度再平衡 + calculatePortfolio + 12% 缓冲带，0 成本
 * 用法：node_modules/.bin/tsx scripts/backtest_loss_gate.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { loadValuationSeries, getAsOfValuation } from '../src/services/valuationStore';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const LEGS = [
  '002714', '601919', '511260', '513100', '600660', '000333',
  '600886', '601088', '002223', '601288', '601899', '518880',
];
const STOCK = new Set(['002714', '601919', '600660', '000333', '600886', '601088', '002223', '601288', '601899']);
const CUT = '2020-12-01';
const TOTAL = 1_000_000;
const TD = 250;

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const std = (a: number[]) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(1, a.length - 1));
};

interface Variant { name: string; f: (pe: number | undefined, isStock: boolean) => number; norm: boolean }
const VARIANTS: Variant[] = [
  { name: 'A 基线（无闸门）', f: () => 1, norm: true },
  { name: 'B 亏→×0.7 归一', f: (pe, s) => (s && pe === undefined ? 0.7 : 1), norm: true },
  { name: 'C 亏→×0.5 归一', f: (pe, s) => (s && pe === undefined ? 0.5 : 1), norm: true },
  { name: 'D 亏→0 剔除 归一', f: (pe, s) => (s && pe === undefined ? 0 : 1), norm: true },
  { name: 'E 亏→×0.5 不归一', f: (pe, s) => (s && pe === undefined ? 0.5 : 1), norm: false },
  { name: 'F 亏→×0.5 贵PE>80→×0.8', f: (pe, s) => (s && pe === undefined ? 0.5 : s && pe! > 80 ? 0.8 : 1), norm: true },
];

function buildSnapshot(ld: any, upto: number, shares: number, weight: number): AShareInstrument {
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
    ...ld.inst,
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
  const valMap = loadValuationSeries();

  const legData = LEGS.map((id) => {
    const inst: any = byId.get(id)!;
    const bars = inst.bars.filter((b: any) => b.tradeDate >= CUT);
    return { id, code: inst.code, inst, bars };
  });
  const allDates: string[] = Array.from(new Set(legData.flatMap((l) => l.bars.map((b: any) => b.tradeDate as string)))).sort();

  const states = VARIANTS.map(() => ({ shares: new Array(12).fill(0), cash: TOTAL, eq: [] as number[] }));
  const ptr = new Array(12).fill(0);
  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL };
  let rebal = 0, firstRebal = '';
  const gateLog: string[] = [];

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
      // as-of PE
      const pes = legData.map((ld) => {
        if (!STOCK.has(ld.id)) return undefined;
        const av = getAsOfValuation(valMap, ld.id, d);
        return av.pe as number | undefined;
      });
      const miss = legData.filter((ld, k) => STOCK.has(ld.id) && pes[k] === undefined).map((l) => l.id);
      if (miss.length) gateLog.push(`${d} 缺PE(亏损): ${miss.join(',')}`);

      for (let vi = 0; vi < VARIANTS.length; vi++) {
        const V = VARIANTS[vi];
        const st = states[vi];
        const fs = legData.map((ld, k) => V.f(pes[k], STOCK.has(ld.id)));
        const sumF = fs.reduce((a, b) => a + b, 0) || 1;
        const snap = legData.map((ld, k) =>
          buildSnapshot(ld, ptr[k], st.shares[k], V.norm ? fs[k] / sumF : fs[k] / 12),
        );
        const nav0 = st.cash + legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
        const { positions } = calculatePortfolio(snap, { ...settings, totalCapital: nav0 });
        const posMap = new Map<string, any>(positions.map((p: any) => [String(p.instrument.code || p.instrument.id), p]));
        for (let k = 0; k < 12; k++) {
          const p = posMap.get(legData[k].code) || posMap.get(legData[k].id);
          if (!p) continue;
          st.shares[k] = p.withinBuffer ? (p.currentShares || 0) : (p.targetShares || 0);
        }
        const val = legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
        st.cash = nav0 - val;
      }
    }
    for (let vi = 0; vi < VARIANTS.length; vi++) {
      const st = states[vi];
      const val = legData.reduce((s, ld, k) => s + st.shares[k] * ld.bars[ptr[k]].close, 0);
      st.eq.push(st.cash + val);
    }
  }

  console.log(`再平衡 ${rebal} 次，起点 ${firstRebal}`);
  console.log(`\n触发“亏损折扣”的再平衡日（共 ${gateLog.length} 次）:`);
  for (const g of gateLog) console.log('  ' + g);

  const startIdx = allDates.findIndex((d) => d >= firstRebal);
  console.log(`\n窗口 ${allDates[startIdx]} → ${allDates[allDates.length - 1]}\n`);
  console.log(`${'方案'.padEnd(30)}${'年化'.padStart(8)}${'波动'.padStart(8)}${'夏普'.padStart(7)}${'回撤'.padStart(9)}${'Calmar'.padStart(8)}`);
  const rows: any[] = [];
  for (let vi = 0; vi < VARIANTS.length; vi++) {
    const eqBase = states[vi].eq;
    const eq = eqBase.slice(startIdx);
    const rets: number[] = [];
    for (let i = 1; i < eq.length; i++) rets.push(eq[i] / eq[i - 1] - 1);
    const n = rets.length;
    const cagr = Math.pow(eq[eq.length - 1] / eq[0], TD / n) - 1;
    const annVol = std(rets) * Math.sqrt(TD);
    const sharpe = (mean(rets) * TD) / (annVol || 1e-9);
    let peak = eq[0], mdd = 0;
    for (const v of eq) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
    rows.push({ name: VARIANTS[vi].name, cagr, annVol, sharpe, mdd, calmar: cagr / Math.abs(mdd || 1e-9), eqBase });
  }
  const base = rows[0];
  for (const r of rows) {
    console.log(
      (`${r.name.padEnd(30)}${(r.cagr * 100).toFixed(2) + '%'}`).padEnd(38) +
        `${(r.annVol * 100).toFixed(2)}%`.padStart(8) +
        `${r.sharpe.toFixed(2)}`.padStart(7) +
        `${(r.mdd * 100).toFixed(2)}%`.padStart(9) +
        `${r.calmar.toFixed(2)}`.padStart(8) +
        (r === base ? '' : `   Δ年化 ${((r.cagr - base.cagr) * 100).toFixed(2)}pt  Δ夏普 ${(r.sharpe - base.sharpe).toFixed(2)}`),
    );
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
