/**
 * 12 腿 vs 12腿+红利低波 512890（13 腿）—— 红利低波该不该作为一条腿
 * 用法：node_modules/.bin/tsx scripts/backtest_plus_dividend.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const CUT = '2020-12-01';
const LEGS12 = [
  '002714', '601919', '511260', '513100', '600660', '000333',
  '600886', '601088', '002223', '601288', '601899', '518880',
];

function trim(i: AShareInstrument, cut: string): AShareInstrument | null {
  const bars = (i as any).bars.filter((b: any) => b.tradeDate >= cut);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  return {
    ...i, bars,
    currentPrice: last.close,
    preClose: last.preClose,
    changePct: last.changePct,
    dailyATR: last.atr20 ?? last.close * 0.02,
    barsCount: bars.length,
    lastBarDate: last.tradeDate,
  } as AShareInstrument;
}

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i) => !i.syntheticBars);
  const byId = new Map(clean.map((i) => [i.id, i]));
  const bench = trim(byId.get('510300')!, CUT);
  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };

  const pick = (ids: string[]) => ids.map((id) => byId.get(id) ? trim(byId.get(id)!, CUT) : null).filter(Boolean) as AShareInstrument[];

  const legs12 = pick(LEGS12);
  const legs13 = pick([...LEGS12, '512890']);
  console.log(`12 腿 ${legs12.length}/12　13 腿 ${legs13.length}/13`);
  if (legs13.length !== 13) { console.error('腿不全'); return; }

  const runs: Array<[string, AShareInstrument[], number]> = [
    ['A 12 腿（基准）', legs12, 1 / 12],
    ['B 13 腿（+红利低波，各自等权）', legs13, 1 / 13],
  ];

  for (const [label, legs, w] of runs) {
    const r = runRealBacktest(legs.map((i) => ({ ...i, riskBudgetWeight: w })), settings, { benchmark: bench });
    const m: any = r.metrics;
    console.log(`\n=== ${label}｜${m.startDate} → ${m.endDate}｜${m.rebalanceCount} 次 ===`);
    for (const [k, lab] of [['carver', '卡弗策略'], ['equalWeight', '等权持有'], ['csi300', '沪深300']] as const) {
      const s = (m as any)[k];
      if (!s) continue;
      console.log(
        `  ${lab}\t年化 ${s.cagrPct.toFixed(2)}%\t波动 ${s.annVolPct.toFixed(2)}%\t夏普 ${s.sharpe.toFixed(2)}` +
        `\t索提诺 ${s.sortino.toFixed(2)}\t回撤 ${s.maxDrawdownPct.toFixed(2)}%\tCalmar ${s.calmar.toFixed(2)}`,
      );
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
