/**
 * 单测：resolveBufferDecision 两处边界（2026-12-16 阶段1 任务 3.2 / 3.3）
 *  1) 新开仓（currentShares=0, targetShares>0）补齐 minTradeAmount（2000 元）门槛：
 *     <2000 元 → HOLD（继续空仓），≥2000 元 → BUY；与回差分支同口径。
 *  2) 回差距离 bufferDistanceShares = floor(targetShares×12%/100)×100 === 0 时无回差保护
 *     （高价债券 ETF 目标 300 股：300×12%=36 股→0 手 → adjustedDelta=max(100,|Δ|)=200 → SELL 200，
 *      一次性调回目标）。此行为已在 carverEngine.ts 注释显式记录，本单测锁定现状防止无声漂移。
 *
 * 用法: npx tsx scripts/test_buffer_rules.ts
 */
import { DEFAULT_CARVER_SETTINGS, calculateInstrumentPosition } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

function mkInst(over: Partial<AShareInstrument>): AShareInstrument {
  return {
    id: 'TESTBUF', code: 'TESTBUF.SH', name: '缓冲带测试', category: 'bond_etf', isETF: true, isT0: true,
    stampDutyExempt: true, currentPrice: 10, preClose: 10, changePct: 0, annualizedVol: 0.18, dailyATR: 0.01,
    riskBudgetWeight: 0.0015, currentShares: 0, syntheticBars: false, dataSource: 'parquet', bars: [],
    // 直接提供 server signals 跳过本地 bars 计算（本质是 scalar=0 → multiplier=1.0x）
    signals: {
      ewmacFastSlow: { ewmac8_32: 0, ewmac16_64: 0, ewmac32_128: 0, compositeScalar: 0 },
      absoluteMomentumPass: true, relativeStrengthRank: 50, dividendRankScore: 50,
      valuationSignal: { peTTM: 0, pb: 0, pePercentile: 50, pbPercentile: 50, compositePercentile: 50, valuationZone: 'FAIR', zoneLabel: '', positionAdjustmentSuggestion: '', positionMultiplier: 1, history5y: [] },
      liquidityState: 'NORMAL', finalForecastScalar: 0,
    },
    ...over,
  } as unknown as AShareInstrument;
}

function main() {
  const base = { ...DEFAULT_CARVER_SETTINGS, useIDM: false, useERPTilt: false, maxLeverage: 0, minTradeAmount: 2000 };

  // 1a) 新开仓 100 股 @10 元 = 1,000 元 < 2,000 → 应 HOLD、recommendedShares=0
  const small = calculateInstrumentPosition(mkInst({ riskBudgetWeight: 0.0015, currentShares: 0 }), [], base, 1.0);
  // 1b) 新开仓 400 股 @10 元 = 4,000 元 ≥ 2,000 → 应 BUY、recommendedShares=400
  const okNew = calculateInstrumentPosition(mkInst({ riskBudgetWeight: 0.004, currentShares: 0 }), [], base, 1.0);

  // 2) 511260 复现：21.16 万、风险预算 1/7、债券 20% 上限截到 300 股、现持 500 股 → SELL 200
  const bondSettings = { ...base, totalCapital: 211586 };
  const bond = calculateInstrumentPosition(
    mkInst({
      category: 'bond_etf', isETF: true, currentPrice: 137.039, preClose: 137.039, annualizedVol: 0.0129,
      riskBudgetWeight: 1 / 7, currentShares: 500,
      signals: { ...(mkInst({}).signals as any), finalForecastScalar: 16.1 },
    }),
    [], bondSettings, 1.0,
  );

  console.log('新开仓 1,000 元:', `target=${small.targetShares} withinBuffer=${small.withinBuffer} action=${small.action} rec=${small.recommendedShares} targetCap=${small.targetCapital}`);
  console.log('新开仓 4,000 元:', `target=${okNew.targetShares} withinBuffer=${okNew.withinBuffer} action=${okNew.action} rec=${okNew.recommendedShares}`);
  console.log('债券目标 300 股/现持 500:', `target=${bond.targetShares} withinBuffer=${bond.withinBuffer} action=${bond.action} rec=${bond.recommendedShares}`);

  const assertions: [string, boolean][] = [
    ['新开仓 <2000 元：target=100 股但不交易（HOLD，withinBuffer=true，rec=0）', small.targetShares === 100 && small.withinBuffer === true && small.action === 'HOLD' && small.recommendedShares === 0],
    ['新开仓 ≥2000 元：正常 BUY 400 股', okNew.targetShares === 400 && okNew.withinBuffer === false && okNew.action === 'BUY' && okNew.recommendedShares === 400],
    ['债券 20% 上限截到 300 股', bond.targetShares === 300],
    ['bufferDistanceShares=0 → 无回差保护，SELL 200 股（一次性回到目标）', bond.withinBuffer === false && bond.action === 'SELL' && bond.recommendedShares === 200],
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
