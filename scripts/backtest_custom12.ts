/**
 * 12 腿组合：自选11腿 + 黄金ETF 518880
 * 1) 近五年卡弗回测 + 逐腿边际贡献
 * 2) 按当前市场状态给出每腿目标市值（卡弗口径，含 120% 杠杆帽）
 *
 * 用法：node_modules/.bin/tsx scripts/backtest_custom12.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio, calculateInstrumentPosition } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const CUT = '2020-12-01';
const LEGS12 = [
  '002714', // 牧原
  '601919', // 海控
  '511260', // 十年国债
  '513100', // 纳指
  '600660', // 福耀
  '000333', // 美的
  '600886', // 国投电力
  '601088', // 神华
  '002223', // 鱼跃
  '601288', // 农行
  '601899', // 紫金
  '518880', // 黄金
];
const TOTAL = 162_478; // 12-11 截图总资产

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

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i) => !i.syntheticBars);
  const byId = new Map(clean.map((i) => [i.id, i]));
  const bench = byId.get('510300') ? trim(byId.get('510300')!, CUT) : undefined;
  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };

  const pick = (ids: string[]) => ids.map((id) => trim(byId.get(id)!, CUT)).filter(Boolean) as AShareInstrument[];
  const legs12 = pick(LEGS12);
  if (legs12.length !== 12) {
    console.error(`腿不全 ${legs12.length}/12`);
    return;
  }

  const w = 1 / 12;
  const base = runRealBacktest(legs12.map((i) => ({ ...i, riskBudgetWeight: w })), settings, bench ? { benchmark: bench } : {});
  const m = base.metrics;
  console.log(`\n=== 12 腿 · 近五年（${m.startDate} → ${m.endDate}｜${m.rebalanceCount} 次再平衡）===`);
  for (const [k, lab] of [['carver', '卡弗策略'], ['equalWeight', '等权持有'], ['csi300', '沪深300']] as const) {
    const s = (m as any)[k];
    if (!s) continue;
    console.log(
      `  ${lab}\t年化 ${s.cagrPct.toFixed(2)}%\t波动 ${s.annVolPct.toFixed(2)}%\t夏普 ${s.sharpe.toFixed(2)}` +
        `\t索提诺 ${s.sortino.toFixed(2)}\t回撤 ${s.maxDrawdownPct.toFixed(2)}%\tCalmar ${s.calmar.toFixed(2)}`,
    );
  }

  console.log(`\n=== 逐腿边际（去掉一只后的变化）===`);
  const b0 = m.carver;
  for (const id of LEGS12) {
    const sub = legs12.filter((i) => i.id !== id);
    const r = runRealBacktest(sub.map((i) => ({ ...i, riskBudgetWeight: 1 / sub.length })), settings, bench ? { benchmark: bench } : {});
    const c = r.metrics.carver;
    const nm = byId.get(id)?.name || id;
    const dA = c.cagrPct - b0.cagrPct;
    const dS = c.sharpe - b0.sharpe;
    const dD = c.maxDrawdownPct - b0.maxDrawdownPct;
    const verdict = dA < -0.30 ? '贡献' : dA > 0.30 ? '拖累' : '中性';
    console.log(
      `  去掉 ${id} ${nm.padEnd(12)} 年化 ${c.cagrPct.toFixed(2)}% (${dA >= 0 ? '+' : ''}${dA.toFixed(2)}pt)` +
        `  夏普 ${c.sharpe.toFixed(2)} (${dS >= 0 ? '+' : ''}${dS.toFixed(2)})  回撤 ${c.maxDrawdownPct.toFixed(2)}% (${dD >= 0 ? '+' : ''}${dD.toFixed(2)}pt)  ${verdict}`,
    );
  }

  // ---- 当前目标市值（用最新 12-10 收盘 + 今日实时价近似 = 用 bars 末根）----
  console.log(`\n=== 当前卡弗目标市值（总资金 ${TOTAL.toLocaleString()}，12 腿等权 1/12）===`);
  // 直接用 full bars（不裁剪）做信号，因为定仓要看当前状态
  const live = LEGS12.map((id) => {
    const inst = byId.get(id)! as any;
    const bars = inst.bars;
    const last = bars[bars.length - 1];
    return { ...inst, currentPrice: last.close, dailyATR: last.atr20 ?? last.close * 0.02, riskBudgetWeight: 1 / 12 } as AShareInstrument;
  });
  const res: any = calculatePortfolio(live, settings);
  const idm = res?.summary?.carverIDM ?? res?.carverIDM ?? 1.8;
  console.log(`  IDM = ${Number(idm).toFixed(2)}（12 腿真实 K 线口径，上限 1.80）`);

  // 逐腿用 calculateInstrumentPosition 精确算（不依赖组合层的缓冲带/持仓过滤）
  let sumTgt = 0;
  const rowsOut: any[] = [];
  for (const inst of live) {
    const p: any = calculateInstrumentPosition(inst, live, settings, Number(idm));
    sumTgt += p.targetCapital ?? 0;
    rowsOut.push({ name: inst.name, id: inst.id, scalar: p.forecastScalar, mult: p.scalarMultiplier, tgt: p.targetCapital, base: p.basePositionShares, vol: inst.annualizedVol });
  }
  // 杠杆帽等比例压缩
  const cap = TOTAL * 1.2;
  const scale = sumTgt > cap ? cap / sumTgt : 1;
  console.log(`  未压缩合计 ¥${Math.round(sumTgt).toLocaleString()}（${((sumTgt / TOTAL) * 100).toFixed(1)}%），杠杆帽压缩系数 ${scale.toFixed(3)}`);
  let finalSum = 0;
  for (const r of rowsOut) {
    const t = (r.tgt ?? 0) * scale;
    finalSum += t;
    console.log(
      `  ${String(r.name).padEnd(14)} 标量 ${Number(r.scalar ?? 0).toFixed(1).padStart(6)} 乘数 ${Number(r.mult ?? 1).toFixed(2)}` +
        `  波动 ${((r.vol ?? 0.18) * 100).toFixed(0).padStart(3)}%  目标 ¥${Math.round(t).toLocaleString().padStart(9)}  占比 ${((t / TOTAL) * 100).toFixed(1)}%`,
    );
  }
  console.log(`  合计 ¥${Math.round(finalSum).toLocaleString()} = ${((finalSum / TOTAL) * 100).toFixed(1)}% 资金`);
  console.log(`  剩余现金 ¥${Math.round(TOTAL - finalSum).toLocaleString()} = ${(((TOTAL - finalSum) / TOTAL) * 100).toFixed(1)}%`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
