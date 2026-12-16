/**
 * 紫金矿业 601899 能否替代 黄金ETF 518880 —— 相关性 + 回测双验证
 *
 * A. 自选11腿（含紫金，无黄金）
 * B. 自选11腿去紫金、加黄金（仍11腿）
 * C. 自选11腿 + 黄金（12腿）
 * D. 项目默认九腿
 *
 * 用法：node_modules/.bin/tsx scripts/backtest_zijin_vs_gold.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const CUT = '2020-12-01';
const ZIJIN = '601899';
const GOLD = '518880';

const BASE11 = [
  '002714', '601919', '511260', '513100', '600660', '000333', '600886', '601088', '002223', '601288', '601899',
];
const NO_ZIJIN_ADD_GOLD = BASE11.map((x) => (x === ZIJIN ? GOLD : x));
const WITH_GOLD_12 = [...BASE11, GOLD];
const NINE = ['512890', '511260', '000333', '601919', '601088', '513100', '518880', '002714', '002223'];

function show(tag: string, m: any) {
  console.log(`\n【${tag}】${m.startDate} → ${m.endDate}｜${m.rebalanceCount} 次再平衡`);
  for (const [k, label] of [['carver', '卡弗策略'], ['equalWeight', '等权持有'], ['csi300', '沪深300']] as const) {
    const s = m[k];
    if (!s) continue;
    console.log(
      `  ${label}\t年化 ${s.cagrPct.toFixed(2)}%\t波动 ${s.annVolPct.toFixed(2)}%\t夏普 ${s.sharpe.toFixed(2)}` +
        `\t索提诺 ${s.sortino.toFixed(2)}\t回撤 ${s.maxDrawdownPct.toFixed(2)}%\tCalmar ${s.calmar.toFixed(2)}`,
    );
  }
}

function trim(i: AShareInstrument, cut: string): AShareInstrument | null {
  const bars = (i as any).bars.filter((b: any) => b.tradeDate >= cut);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  return {
    ...i,
    bars,
    currentPrice: last.close,
    preClose: last.preClose,
    changePct: last.changePct,
    dailyATR: last.atr20 ?? last.close * 0.02,
    barsCount: bars.length,
    lastBarDate: last.tradeDate,
  } as AShareInstrument;
}

function run(legs: AShareInstrument[], settings: any, bench?: AShareInstrument) {
  const w = 1 / legs.length;
  return runRealBacktest(
    legs.map((i) => ({ ...i, riskBudgetWeight: w })),
    settings,
    bench ? { benchmark: bench } : {},
  );
}

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i) => !i.syntheticBars);
  const byId = new Map(clean.map((i) => [i.id, i]));
  const settings = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };
  const bench = byId.get('510300') ? trim(byId.get('510300')!, CUT) : undefined;

  const pick = (ids: string[]) =>
    ids.map((id) => trim(byId.get(id)!, CUT)).filter(Boolean) as AShareInstrument[];

  const A = run(pick(BASE11), settings, bench || undefined);
  const B = run(pick(NO_ZIJIN_ADD_GOLD), settings, bench || undefined);
  const C = run(pick(WITH_GOLD_12), settings, bench || undefined);
  const D = run(pick(NINE), settings, bench || undefined);

  show('A · 自选11腿（含紫金，无黄金）', A.metrics);
  show('B · 11腿：紫金 → 黄金（替换）', B.metrics);
  show('C · 12腿：自选11腿 + 黄金', C.metrics);
  show('D · 项目九腿（含黄金）', D.metrics);

  // ---- 相关系数（周度日收益，近 250 / 近 60 交易日）----
  const gold = (byId.get(GOLD) as any).bars as any[];
  const zj = (byId.get(ZIJIN) as any).bars as any[];
  const hs = bench as any;
  const map = (bars: any[]) => new Map(bars.map((b) => [b.tradeDate, b.close as number]));
  const mG = map(gold), mZ = map(zj), mH = map(hs.bars);
  const dates = [...mG.keys()].filter((d) => mZ.has(d) && mH.has(d)).sort();
  const corr = (a: Map<string, number>, b: Map<string, number>, i0: number) => {
    const xs: number[] = [], ys: number[] = [];
    for (let i = i0; i < dates.length; i++) {
      xs.push(a.get(dates[i])! / a.get(dates[i - 1])! - 1);
      ys.push(b.get(dates[i])! / b.get(dates[i - 1])! - 1);
    }
    const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
    const my = ys.reduce((s, v) => s + v, 0) / ys.length;
    let cov = 0, vx = 0, vy = 0;
    for (let i = 0; i < xs.length; i++) {
      cov += (xs[i] - mx) * (ys[i] - my);
      vx += (xs[i] - mx) ** 2;
      vy += (ys[i] - my) ** 2;
    }
    return cov / Math.sqrt(vx * vy);
  };
  console.log(`\n=== 相关系数（共同交易日 ${dates.length} 天，${dates[0]} → ${dates[dates.length - 1]}）===`);
  for (const [lab, i0] of [['近60日', dates.length - 60], ['近250日', dates.length - 250], ['全区间', 1]] as const) {
    console.log(
      `  ${lab.padEnd(8)} 紫金↔黄金 ${corr(mZ, mG, i0).toFixed(2)}   紫金↔沪深300 ${corr(mZ, mH, i0).toFixed(2)}   ` +
        `黄金↔沪深300 ${corr(mG, mH, i0).toFixed(2)}`,
    );
  }

  // ---- 分年度：紫金 vs 黄金 ----
  console.log(`\n=== 紫金矿业 vs 黄金ETF 分年度收益 ===`);
  const yearly = (m: Map<string, number>) => {
    const out = new Map<string, { first: number; last: number }>();
    for (const d of [...m.keys()].sort()) {
      const y = d.slice(0, 4);
      const v = m.get(d)!;
      if (!out.has(y)) out.set(y, { first: v, last: v });
      else out.get(y)!.last = v;
    }
    return out;
  };
  const yG = yearly(mG), yZ = yearly(mZ);
  console.log(`  年份\t紫金\t黄金`);
  for (const y of [...yZ.keys()].sort()) {
    if (y < '2021') continue;
    const a = yZ.get(y), b = yG.get(y);
    const rz = a ? (a.last / a.first - 1) * 100 : NaN;
    const rg = b ? (b.last / b.first - 1) * 100 : NaN;
    console.log(`  ${y}\t${rz.toFixed(1)}%\t${rg.toFixed(1)}%`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
