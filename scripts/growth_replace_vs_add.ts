/**
 * 成长标的：增加 vs 替换（从哪条腿抽钱最划算）
 * 基准 = 当前 8 腿归一化（不含现金）
 * 用法：node_modules/.bin/tsx scripts/growth_replace_vs_add.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const BASE: Record<string, number> = {
  '510300': 0.0433, '511260': 0.4719, '512890': 0.2260, '513100': 0.0820, '518880': 0.0105, '601919': 0.1663,
};
const SHIFT = 0.05;
const CASES: [string, string, string][] = [
  ['从债抽 5%', '511260', '债腿 47.2% → 42.2%'],
  ['从红利抽 5%', '512890', '红利 22.6% → 17.6%'],
  ['从纳指抽 5%', '513100', '纳指 8.2% → 3.2%（科技内部换）'],
  ['从海控抽 5%', '601919', '海控 16.6% → 11.6%'],
  ['从300抽 5%', '510300', '300ETF 4.3% → 0（清掉）'],
];

const trim = (i: AShareInstrument, cut: string) => {
  const bars = (i as any).bars.filter((b: any) => b.tradeDate >= cut);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  return { ...i, bars, currentPrice: last.close, preClose: last.preClose, changePct: last.changePct,
    dailyATR: last.atr20 ?? last.close * 0.02, barsCount: bars.length, lastBarDate: last.tradeDate } as AShareInstrument;
};

function line(tag: string, m: any) {
  const s = m.carver;
  console.log(`  ${tag.padEnd(22)} 年化 ${s.cagrPct.toFixed(2).padStart(6)}%  波动 ${s.annVolPct.toFixed(2).padStart(5)}%  夏普 ${s.sharpe.toFixed(2).padStart(5)}  索提诺 ${s.sortino.toFixed(2).padStart(5)}  回撤 ${s.maxDrawdownPct.toFixed(2).padStart(7)}%  Calmar ${s.calmar.toFixed(2).padStart(5)}`);
}

async function main() {
  const pool = await loadRealUniverse();
  const byId = new Map(pool.filter((i) => !i.syntheticBars).map((i) => [i.id, i]));
  const g = byId.get('588000')!;
  const cut = (g as any).bars[0].tradeDate;
  const legs: { inst: AShareInstrument; w: number }[] = [];
  for (const [id, w] of Object.entries(BASE)) {
    const t = trim(byId.get(id)!, cut);
    if (t) legs.push({ inst: t, w });
  }
  const gT = trim(g, cut)!;
  const settings = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };
  const run = (arr: { inst: AShareInstrument; w: number }[]) =>
    runRealBacktest(arr.map(({ inst, w }) => ({ ...inst, riskBudgetWeight: w })), settings).metrics;

  console.log(`\n窗口：${cut} 起（科创50 建腿后）`);
  line('A 基准 8 腿', run(legs));

  // 从现金增量：整体缩放 0.95，成长 0.05（近似"把无收益现金换成成长"）
  const cashAdd = legs.map(({ inst, w }) => ({ inst, w: w * 0.95 }));
  cashAdd.push({ inst: gT, w: 0.05 });
  line('B 从现金增量 5%', run(cashAdd));

  for (const [tag, srcId] of CASES) {
    if (!legs.find((l) => l.inst.id === srcId)) continue;
    const arr = legs.map(({ inst, w }) => ({ inst, w: inst.id === srcId ? w - SHIFT : w })).filter((x) => x.w > 0.0001);
    arr.push({ inst: gT, w: SHIFT });
    line(tag, run(arr));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
