/**
 * 九腿(balanced9) vs 十腿(+科创50 588000) 对回测
 * 用法：node_modules/.bin/tsx scripts/backtest_balanced10.ts
 *
 * 关键约束：588000 只有 ~1470 根（2020-11 起），比九腿最晚的 512890(2019) 还晚。
 * 因此所有对比都在「科创50 首个 bar 之后」的同一窗口跑，否则不可比。
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const NINE = ['512890', '511260', '000333', '601919', '601088', '513100', '518880', '002714', '002223'];
const TENTH = '588000';

function show(tag: string, m: any) {
  console.log(`\n【${tag}】${m.startDate} → ${m.endDate}｜${m.rebalanceCount} 次再平衡｜基准=${m.benchmarkName}(${m.benchmarkAvailable})`);
  for (const [k, label] of [
    ['carver', '卡弗策略'],
    ['equalWeight', '等权持有'],
    ['csi300', '沪深300'],
  ] as const) {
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

function main() {
  loadRealUniverse().then((pool) => {
    const clean = pool.filter((i) => !i.syntheticBars);
    const byId = new Map(clean.map((i) => [i.id, i]));

    console.log(`池内 ${clean.length} 只（已剔除 syntheticBars）\n条腿数据起点：`);
    for (const id of [...NINE, TENTH]) {
      const i = byId.get(id);
      if (!i) { console.log(`  ✗ ${id} 缺失`); continue; }
      const b = (i as any).bars;
      console.log(`  ${id} ${i.name.padEnd(12)} ${String(b.length).padStart(5)} 根  ${b[0].tradeDate} → ${b[b.length - 1].tradeDate}`);
    }

    const nine = NINE.map((id) => byId.get(id)).filter(Boolean) as AShareInstrument[];
    const sci = byId.get(TENTH);
    if (nine.length !== 9 || !sci) { console.error('腿不全，退出'); return; }

    const settings = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };

    // A. 九腿 · 全样本（基准，用户当前口径）
    const A = runRealBacktest(nine.map((i) => ({ ...i, riskBudgetWeight: 1 / 9 })), settings);
    show('A · 九腿 · 全样本（基准）', A.metrics);

    // 对齐窗口 = 科创50 首个 bar
    const cut = (sci as any).bars[0].tradeDate;
    console.log(`\n对齐起点（科创50 首个 bar）：${cut}`);

    const nineT = nine.map((i) => trim(i, cut)).filter(Boolean) as AShareInstrument[];
    const sciT = trim(sci, cut)!;

    // B. 九腿 · 同窗口（这才是 C 的正确对照）
    const B = runRealBacktest(nineT.map((i) => ({ ...i, riskBudgetWeight: 1 / 9 })), settings);
    show(`B · 九腿 · 同窗口（${nineT.length} 腿）`, B.metrics);

    // C. 十腿 · 等权 1/10
    const C = runRealBacktest(
      [...nineT.map((i) => ({ ...i, riskBudgetWeight: 1 / 10 })), { ...sciT, riskBudgetWeight: 1 / 10 }],
      settings,
    );
    show('C · 十腿 · 等权 1/10（+科创50）', C.metrics);

    // D. 九腿 + 科创50 仅 5%（其余 9 腿按 0.95 归一，近似"半腿"）
    const D = runRealBacktest(
      [...nineT.map((i) => ({ ...i, riskBudgetWeight: 0.95 / 9 })), { ...sciT, riskBudgetWeight: 0.05 }],
      settings,
    );
    show('D · 九腿 + 科创50(5%)', D.metrics);

    // E. 十腿 · minHistoryBars 放宽到 120（看建腿前 252 根门槛的影响）
    const C2 = runRealBacktest(
      [...nineT.map((i) => ({ ...i, riskBudgetWeight: 1 / 10 })), { ...sciT, riskBudgetWeight: 1 / 10 }],
      settings,
      { minHistoryBars: 120 },
    );
    show('E · 十腿 · 等权 1/10（minHistoryBars=120）', C2.metrics);
  }).catch((e) => { console.error(e); process.exit(1); });
}

main();
