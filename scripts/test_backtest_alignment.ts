/**
 * 回归单测：官方 backtestEngine 迁入审计 v2 三项修正后的口径对齐（2026-12-16）
 *  1) hfq 价格尺度归一（内存）：把行情整体放大 93.5×（模拟福耀 hfq 尺度）+ currentPrice=市价参考，
 *     与市价尺度原始行情的回测结果应一致；且 priceScaledCodes 记录被归一化的腿；
 *  2) 默认 executionMode = nextOpen、minCommissionStock = 5、minCommissionEtf = 0.30；
 *  3) 对照：关掉归一化时 100 股整手颗粒度会扭曲结果（说明归一确有必要）。
 *
 * 用法: npx tsx scripts/test_backtest_alignment.ts
 */
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument, AShareBar } from '../src/types/ashare';

function tradingDays(startDate: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function makeBars(dates: string[], base: number, drift: number, amp: number, phase: number): AShareBar[] {
  const bars: AShareBar[] = [];
  let prev = base;
  for (let i = 0; i < dates.length; i++) {
    const close = Number((base * Math.exp(drift * i + amp * Math.sin(i * 0.17 + phase))).toFixed(4));
    const open = Number((prev * (1 + 0.0004 * Math.sin(i * 1.3 + phase))).toFixed(4));
    bars.push({
      tradeDate: dates[i], open, high: Number((Math.max(open, close) * 1.004).toFixed(4)),
      low: Number((Math.min(open, close) * 0.996).toFixed(4)), close,
      preClose: prev, volume: 50_000_000, amount: Number((50_000_000 * close).toFixed(0)),
      turnover: Math.round((50_000_000 * close) / 10000), changePct: 0,
    } as AShareBar);
    prev = close;
  }
  return bars;
}

function mkInst(code: string, bars: AShareBar[], refPrice: number): AShareInstrument {
  return {
    id: code, code: `${code}.SH`, name: `对齐测试${code}`, category: 'broad_etf', isETF: true, isT0: false,
    stampDutyExempt: true, currentPrice: refPrice, preClose: refPrice, changePct: 0, annualizedVol: 0.15,
    dailyATR: 0.01, riskBudgetWeight: 0.5, currentShares: 0, syntheticBars: false, dataSource: 'parquet', bars,
  } as unknown as AShareInstrument;
}

function main() {
  const dates = tradingDays('2024-01-01', 310);
  const baseA = makeBars(dates, 10, 0.0005, 0.03, 0.4);
  const baseB = makeBars(dates, 8, 0.0003, 0.025, 1.7);
  const refA = baseA[baseA.length - 1].close;
  const refB = baseB[baseB.length - 1].close;

  const marketUni = [mkInst('510001', baseA, refA), mkInst('510002', baseB, refB)];

  // ⚠️ hfq 尺度模拟：价格字段整体 ×93.5（福耀量级），但成交额 amount 是原始元→不缩放；最新市价参考仍=ref
  const F = 93.5;
  const hfqOf = (bars: AShareBar[]) => bars.map((b) => ({
    ...b,
    open: b.open * F, high: b.high * F, low: b.low * F, close: b.close * F, preClose: (b.preClose ?? b.close) * F,
  } as AShareBar));
  const hfqUni = [mkInst('510001', hfqOf(baseA), refA), mkInst('510002', hfqOf(baseB), refB)];

  const settings = { ...DEFAULT_CARVER_SETTINGS, maxLeverage: 0, totalCapital: 1_000_000, useERPTilt: false };
  const runMarket = runRealBacktest(marketUni, settings, { normalizePriceScale: true });
  const runHfqNorm = runRealBacktest(hfqUni, settings, { normalizePriceScale: true });
  const runHfqRaw = runRealBacktest(hfqUni, settings, { normalizePriceScale: false });

  const mm = runMarket.metrics;
  const hm = runHfqNorm.metrics;
  const raw = runHfqRaw.metrics;
  console.log('market :', { cagr: mm.carver.cagrPct, vol: mm.carver.annVolPct, dd: mm.carver.maxDrawdownPct, mode: mm.executionMode, scaled: mm.priceScaledCodes });
  console.log('hfq+归一:', { cagr: hm.carver.cagrPct, vol: hm.carver.annVolPct, dd: hm.carver.maxDrawdownPct, scaled: hm.priceScaledCodes });
  console.log('hfq未归一:', { cagr: raw.carver.cagrPct, vol: raw.carver.annVolPct, dd: raw.carver.maxDrawdownPct, scaled: raw.priceScaledCodes });

  const eqClose = (a: typeof runMarket, b: typeof runHfqNorm) => {
    let maxDiff = 0;
    for (let i = 0; i < Math.min(a.series.length, b.series.length); i++) {
      maxDiff = Math.max(maxDiff, Math.abs(a.series[i].carverStrategyEquity - b.series[i].carverStrategyEquity));
    }
    return maxDiff;
  };
  const diffNorm = eqClose(runMarket, runHfqNorm);
  const diffRaw = eqClose(runMarket, runHfqRaw);

  console.log('净值最大偏差（market vs hfq归一）=', diffNorm.toFixed(6), '（market vs hfq未归一）=', diffRaw.toFixed(4));

  const assertions: [string, boolean][] = [
    ['默认执行口径 nextOpen、minCommissionStock=5、minCommissionEtf=0.30', mm.executionMode === 'nextOpen' && mm.minCommissionStock === 5 && mm.minCommissionEtf === 0.3],
    ['hfq 输入被识别并归一（priceScaledCodes 含两腿）', hm.priceScaledCodes.length === 2],
    ['市价输入不做多余归一（priceScaledCodes 为空）', mm.priceScaledCodes.length === 0],
    ['归一后 hfq 与市价尺度回测净值一致（偏差 < 1e-4）', diffNorm < 1e-4],
    ['未归一 hfq 的 100 股整手确实扭曲结果（净值偏差 > 0.001 且年化差 > 0.5pp）', diffRaw > 0.001 && Math.abs(hm.carver.cagrPct - raw.carver.cagrPct) > 0.5],
  ];
  let ok = true;
  for (const [name, pass] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}`);
    if (!pass) ok = false;
  }
  if (!ok) process.exit(1);
  console.log('ALL PASS');
}

main();
