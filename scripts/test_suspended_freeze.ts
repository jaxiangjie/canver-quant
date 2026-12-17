/**
 * 回归单测：停牌股冻结不成交（2026-12-16 阶段1 迁入官方 backtestEngine 的次日开盘 + 停牌处理）
 *
 * 构造 2 腿合成行情（A=主腿，B=近乎横盘的压舱石），A 在 2025-01 月度再平衡的次日成交日停牌 3 天，
 * 复牌当日开盘大幅跳空 +15%。断言：
 *  1) 官方 runRealBacktest 默认「次日开盘价成交」（executionMode === 'nextOpen'）；
 *  2) 停牌导致该腿跳过调仓（suspendedSkips >= 1），复牌后按冻结目标恢复成交（frozenResumes >= 1）；
 *  3) 停牌期间持仓被冻结：复牌日开盘价成交使净值捕获跳空（若错误地在停牌日按最近收盘兜底卖出，
 *     复牌日就不会出现这波跳空收益）→ 复牌日净值较停牌前一日明显上跳；
 *  4) 全区间无负现金/超 100% 杠杆异常（净值与份额守恒）——由执行层现金闸门保证。
 *
 * 用法: npx tsx scripts/test_suspended_freeze.ts
 */
import { runRealBacktest, mergeFrozenWithPending } from '../src/services/backtestEngine';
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

function mkBars(dates: string[], priceAt: (i: number) => { open: number; close: number }, skip?: Set<number>): AShareBar[] {
  const bars: AShareBar[] = [];
  let prevClose: number | null = null;
  for (let i = 0; i < dates.length; i++) {
    const p = priceAt(i);
    if (!skip || !skip.has(i)) {
      const pc = prevClose ?? p.open;
      const high = Math.max(p.open, p.close, pc) * 1.002;
      const low = Math.min(p.open, p.close, pc) * 0.998;
      bars.push({
        tradeDate: dates[i],
        open: Number(p.open.toFixed(4)),
        high: Number(high.toFixed(4)),
        low: Number(low.toFixed(4)),
        close: Number(p.close.toFixed(4)),
        preClose: Number(pc.toFixed(4)),
        volume: 100_000_000,
        amount: Number((100_000_000 * p.close).toFixed(0)),
        turnover: Math.round((100_000_000 * p.close) / 10000),
        changePct: Number((((p.close - pc) / pc) * 100).toFixed(2)),
      } as AShareBar);
    }
    // 价格路径即使停牌日也继续演化（复牌时一次性反映到开盘价）
    prevClose = p.close;
  }
  return bars;
}

function mkInst(code: string, name: string, bars: AShareBar[]): AShareInstrument {
  const last = bars[bars.length - 1];
  return {
    id: code, code: `${code}.SH`, name, category: 'stock_cn', isETF: false, isT0: false,
    stampDutyExempt: false, currentPrice: last.close, preClose: last.preClose ?? last.close, changePct: 0,
    annualizedVol: 0.2, dailyATR: 0.1, riskBudgetWeight: 0.5, currentShares: 0,
    syntheticBars: false, dataSource: 'parquet', bars,
  } as unknown as AShareInstrument;
}

function main() {
  const N = 310;
  const dates = tradingDays('2024-01-01', N);
  const SUSP = new Set([263, 264, 265]); // 2025-01 再平衡（bar 262）后的成交日起停牌 3 天

  // A：前 252 根温和上行（首个再平衡被持有），之后加速上涨，复牌日（bar 266）开盘跳空 +15%
  const priceA = (i: number): number => {
    if (i <= 252) return 10 * Math.exp(0.0007 * i + 0.004 * Math.sin(i * 0.23));
    return 10 * Math.exp(0.0007 * 252 + 0.004 * Math.sin(252 * 0.23)) * Math.pow(1.012, i - 252);
  };
  const barsA = mkBars(dates, (i) => {
    const close = priceA(i);
    const prev = i > 0 ? priceA(i - 1) : close;
    if (SUSP.has(i)) return { open: close, close }; // 不会写入 bars
    if (i === 266) {
      const open = prev * 1.15; // 复牌跳空 +15%
      return { open, close: open * 1.01 };
    }
    return { open: prev * (1 + 0.0003 * Math.sin(i * 1.7)), close };
  }, SUSP);

  // B：近乎横盘的压舱石（带极小正弦波动，避免零方差）
  const priceB = (i: number): number => 10 + 0.03 * Math.sin(i * 0.45) + 0.0001 * i;
  const barsB = mkBars(dates, (i) => {
    const close = priceB(i);
    const prev = i > 0 ? priceB(i - 1) : close;
    return { open: prev, close };
  });

  const uni = [mkInst('600001', '合成主腿A', barsA), mkInst('600002', '合成压舱石B', barsB)];
  const settings = { ...DEFAULT_CARVER_SETTINGS, maxLeverage: 0, totalCapital: 1_000_000, useERPTilt: false };

  const res = runRealBacktest(uni, settings, { normalizePriceScale: false, stressLevel: 'EXTREME_STRESS' });
  const m = res.metrics;
  const dateOf = (barIdx: number) => dates[barIdx];
  const findPt = (d: string) => res.series.find((p) => p.date === d);
  const before = findPt(dateOf(262)); // 信号日（2025-01-01）收盘净值
  const resume = findPt(dateOf(266));  // 复牌日（跳空 +15% 开盘成交）收盘净值
  const suspDay = findPt(dateOf(263));

  console.log('series len=', res.series.length, ' start=', m.startDate, ' end=', m.endDate, ' rebs=', m.rebalanceCount);
  console.log('metrics:', {
    executionMode: m.executionMode, minCommissionStock: m.minCommissionStock, minCommissionEtf: m.minCommissionEtf, suspendedSkips: m.suspendedSkips,
    frozenResumes: m.frozenResumes, cashGateCount: m.cashGateCount, priceScaledCodes: m.priceScaledCodes,
  });
  console.log('equity 2025-01-01(signal)=', before?.carverStrategyEquity, ' suspend-day=', suspDay?.carverStrategyEquity, ' resume-day=', resume?.carverStrategyEquity);

  // 若停牌期间被错误按最近收盘卖出：复牌日不会拿到跳空收益；正确冻结时复牌日应明显上跳
  const jump = before && resume ? resume.carverStrategyEquity / before.carverStrategyEquity - 1 : NaN;
  console.log('resume-day jump vs signal-day =', Number((jump * 100).toFixed(2)) + '%');

  // 同时验证 close 模式仍可用（旧口径对照，不冻结）
  const resClose = runRealBacktest(uni, settings, { normalizePriceScale: false, executionPrice: 'close' });

  // 停牌跨越下一个月度再平衡日（2025-02-03 信号 / 02-04 成交 → 复牌 03 月）：
  // 复牌日仍经执行层现金闸门、不产生负现金；新信号目标覆盖旧冻结目标（纯函数直验合并语义）。
  const SUSP_LONG = new Set<number>();
  for (let i = 263; i <= 290; i++) SUSP_LONG.add(i);
  const barsALong = mkBars(dates, (i) => {
    const close = priceA(i);
    const prev = i > 0 ? priceA(i - 1) : close;
    if (SUSP_LONG.has(i)) return { open: close, close };
    if (i === 291) return { open: prev * 1.15, close: prev * 1.15 * 1.01 };
    return { open: prev * (1 + 0.0003 * Math.sin(i * 1.7)), close };
  }, SUSP_LONG);
  const uniLong = [mkInst('600001', '合成主腿A', barsALong), mkInst('600002', '合成压舱石B', barsB)];
  const resLong = runRealBacktest(uniLong, settings, { normalizePriceScale: false, stressLevel: 'EXTREME_STRESS' });
  const mL = resLong.metrics;
  console.log('跨月停牌 run:', { suspendedSkips: mL.suspendedSkips, frozenResumes: mL.frozenResumes, cashGateCount: mL.cashGateCount, minCash: mL.minCash, levExceedDays: mL.levExceedDays });
  // 合并语义：新再平衡目标(A=500)必须覆盖旧冻结目标(A=300)，未覆盖的冻结腿(B=100)保留
  const merged = mergeFrozenWithPending(new Map([['A', 300], ['B', 100]]), new Map([['A', 500]]));
  const mergedOverwrites = merged.get('A') === 500 && merged.get('B') === 100;

  const assertions: [string, boolean][] = [
    ['默认成交口径为 nextOpen', m.executionMode === 'nextOpen'],
    ['停牌导致冻结（suspendedSkips >= 1）', m.suspendedSkips >= 1],
    ['复牌后按冻结目标恢复成交（frozenResumes >= 1）', m.frozenResumes >= 1],
    ['净值序列覆盖到最后一根 bar', m.endDate === dates[N - 1]],
    ['复牌日净值明显上跳（冻结持仓捕获 +15% 跳空，> +1.5%）', Number.isFinite(jump) && jump > 0.015],
    ['复牌日补单经过执行层现金闸门（cashGateCount >= 1）', m.cashGateCount >= 1],
    ['复牌日/全期现金 >= 0 且 杠杆 <= 100%（minCash >= 0、levExceedDays == 0）', m.minCash >= -1e-6 && m.levExceedDays === 0 && m.maxDailyLeveragePct <= 100.0001],
    ['停牌跨越月度再平衡：复牌仍成交且现金闸门无量纲异常（minCash >= 0、levExceedDays == 0）', mL.frozenResumes >= 1 && mL.minCash >= -1e-6 && mL.levExceedDays === 0],
    ['新信号目标覆盖旧冻结目标（mergeFrozenWithPending）', mergedOverwrites],
    ['close 模式仍可运行且标记 executionMode=close', resClose.metrics.executionMode === 'close' && resClose.series.length === res.series.length],
    ['全部指标有限（无 NaN）', Object.values(m.carver).every((v) => Number.isFinite(v))],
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
