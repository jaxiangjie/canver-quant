/**
 * 回归单测：calculatePortfolio 现金可行性约束（2026-12-16 修复）
 *
 * 场景：5 腿（每腿风险预算 0.2、波动 50%、forecast +20）→ 单腿 25 万上限 ×5 = 125 万 > 100 万
 *   → 杠杆缩放 0.8 → 每腿目标 20,000 股 @10 元 = 20 万。
 *   其中 leg0 当前已持 22,000 股（22 万），偏离目标 10% ≤ 12% → 缓冲带锁定不动；
 *   其余 4 腿从 0 买 20,000 股 → 旧逻辑合计 102 万 > 100 万（成交后现金为负）。
 *   修复后：待买腿应等比缩减，Σ目标市值 + 预估费用 ≤ 总资产，现金 ≥ 0。
 *
 * 用法: npx tsx scripts/test_cash_feasibility.ts
 */
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio } from '../src/services/carverEngine';
import type { AShareInstrument, AShareBar } from '../src/types/ashare';

function makeBars(seed: number, n = 80): AShareBar[] {
  const bars: AShareBar[] = [];
  let close = 10;
  for (let i = 0; i < n; i++) {
    const ret = Math.sin((i + seed) * 0.37) * 0.01 + Math.cos((i + seed * 3) * 0.11) * 0.004;
    close = Number((close * (1 + ret)).toFixed(4));
    const d = new Date(Date.UTC(2024, 0, 1) + i * 86400000);
    const date = d.toISOString().slice(0, 10);
    bars.push({
      tradeDate: date, open: close, high: close * 1.005, low: close * 0.995, close,
      preClose: i > 0 ? bars[i - 1].close : close, volume: 100000, amount: 100000 * close,
      turnover: Math.round((100000 * close) / 10000), changePct: 0,
    } as AShareBar);
  }
  return bars;
}

function makeInst(id: string, currentShares: number): AShareInstrument {
  return {
    id, code: `${id}.SH`, name: `合成测试${id}`, category: 'stock_cn', isETF: false, isT0: false,
    stampDutyExempt: false, currentPrice: 10, preClose: 10, changePct: 0,
    annualizedVol: 0.5, dailyATR: 0.2, riskBudgetWeight: 0.2, currentShares,
    syntheticBars: false, dataSource: 'parquet', bars: makeBars(Number(id.slice(-1))),
    signals: { finalForecastScalar: 20, absoluteMomentumPass: true, ewmacFastSlow: { ewmac8_32: 20, ewmac16_64: 20, ewmac32_128: 20, compositeScalar: 20 } },
  } as any;
}

function main() {
  const settings = { ...DEFAULT_CARVER_SETTINGS, maxLeverage: 0, totalCapital: 1_000_000, useERPTilt: false };
  const universe = ['L0', 'L1', 'L2', 'L3', 'L4'].map((id, i) => makeInst(id, i === 0 ? 22_000 : 0));
  // corrOverride：2 腿以上且 codes 与 legCount 自洽，强制 IDM=1.8
  const override = { idm: 1.8, avgCorrelation: 0.1, legCount: 5, codes: universe.map((u) => u.id) };
  const { positions, summary } = calculatePortfolio(universe, settings, override as any);

  const finalShares = positions.map((p) => (p.withinBuffer ? p.currentShares : p.targetShares));
  const finalValue = positions.reduce((a, p, i) => a + finalShares[i] * p.instrument.currentPrice, 0);
  const fees = positions.reduce((a, p) => a + p.estimatedFee, 0);
  const cashAfter = settings.totalCapital - finalValue - fees;

  console.log('IDM=', summary.carverIDM, ' isLeverageConstrained=', summary.isLeverageConstrained, ' cashFeasibilityAdjusted=', summary.cashFeasibilityAdjusted);
  positions.forEach((p, i) => {
    console.log(`  ${p.instrument.id}: cur=${p.currentShares} target=${p.targetShares} withinBuffer=${p.withinBuffer} action=${p.action} rec=${p.recommendedShares} targetCap=${p.targetCapital} fee=${p.estimatedFee}`);
  });
  console.log('finalValue=', finalValue, ' fees=', fees.toFixed(1), ' cashAfter=', cashAfter.toFixed(1), ' (total=1,000,000)');

  const assertions: [string, boolean][] = [
    ['leg0 仍在缓冲带内（锁定 22,000 股）', positions[0].withinBuffer === true && finalShares[0] === 22_000],
    ['发生了现金可行性调整', summary.cashFeasibilityAdjusted === true],
    ['Σ成交后持仓市值 + 费用 <= 总资产', finalValue + fees <= settings.totalCapital + 1e-6],
    ['成交后现金 >= 0', cashAfter >= -1e-6],
    ['待买腿被等比缩减', positions.slice(1).every((p) => p.targetShares < 20_000 && p.targetShares % 100 === 0)],
    ['四腿缩减幅度一致', new Set(positions.slice(1).map((p) => p.targetShares)).size === 1],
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
