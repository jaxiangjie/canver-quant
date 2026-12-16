/**
 * 回归单测：mockData 静态字段清理与无估值分位安全展示（2026-12-17）
 *
 * 覆盖：
 *  1) hydrateInstrument 不再给 35/30 默认分位、不再合成 3 年估值历史、缺省 PE/PB 归 0，
 *     且保留 raw.syntheticBars=true 标记；
 *  2) enrichUniverseValuation（服务端 catalog 估值富化）对无真实估值来源的标的（含无指数映射 ETF 512890、
 *     冷启动个股）统一删除 pePercentile/pbPercentile/valuationSource；
 *  3) computeInstrumentAnalytics 在分位缺失时返回 undefined 而非 50，且所有数值指标有限（无 NaN）；
 *  4) realData.loadRealUniverse 剥离模板静态 currentShares/riskBudgetWeight/dividendYield/
 *     peTTM/pb/pePercentile/pbPercentile/historicalValuation（以 512890/510300 验证）；
 *  5) mockData.INITIAL_INSTRUMENTS 全部 syntheticBars=true（fallback 无法绕过 !syntheticBars 过滤）。
 *
 * 用法: npx tsx scripts/test_mock_cleanup.ts
 */
import { INITIAL_INSTRUMENTS } from '../src/services/mockData';
import { hydrateInstrument } from '../src/services/apiClient';
import { enrichUniverseValuation } from '../src/services/valuationStore';
import { computeInstrumentAnalytics } from '../src/services/assetAnalyticsEngine';
import { loadRealUniverse } from '../src/services/realData';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument, StrategySignals } from '../src/types/ashare';

function stubSignals(): StrategySignals {
  return {
    ewmacFastSlow: { ewmac8_32: 0, ewmac16_64: 0, ewmac32_128: 0, compositeScalar: 0 },
    absoluteMomentumPass: true,
    relativeStrengthRank: 50,
    dividendRankScore: 50,
    valuationSignal: {
      peTTM: 0, pb: 0, pePercentile: 50, pbPercentile: 50, compositePercentile: 50,
      valuationZone: 'FAIR', zoneLabel: '', positionAdjustmentSuggestion: '', positionMultiplier: 1,
      history5y: [],
    },
    liquidityState: 'NORMAL',
    finalForecastScalar: 0,
  };
}

async function main() {
  const assertions: [string, boolean][] = [];

  // 1) hydrateInstrument：无估值字段 → 不编造分位/估值历史/PE/PB
  const bare: any = { id: '512890', code: '512890.SH', name: '红利低波ETF', category: 'sector_etf', isETF: true, currentPrice: 1.2, annualizedVol: 0.15, bars: [] };
  const h1 = hydrateInstrument(bare);
  assertions.push(['hydrate 缺省分位为 undefined（非 35/30/50）', h1.pePercentile === undefined && h1.pbPercentile === undefined]);
  assertions.push(['hydrate 不回退合成 3 年估值历史', h1.historicalValuation === undefined]);
  assertions.push(['hydrate 缺省 PE/PB 归 0（非 14.5/22/1.45）', h1.peTTM === 0 && h1.pb === 0]);
  assertions.push(['hydrate 无 bars 标记 syntheticBars=true', h1.syntheticBars === true]);

  // raw 显式 syntheticBars=true 即使有 bars 也不得清掉标记
  const hSynthetic = hydrateInstrument({ ...bare, syntheticBars: true, bars: INITIAL_INSTRUMENTS[0].bars.slice(0, 251) });
  assertions.push(['hydrate 保留显式 syntheticBars=true', hSynthetic.syntheticBars === true]);

  // raw 带真实分位/历史序列 → 透传
  const h2 = hydrateInstrument({ ...bare, pePercentile: 22, pbPercentile: 31, historicalValuation: [{ date: '2026-Q1', pe: 6, pb: 0.8, pePercentile: 22, pbPercentile: 31, compositePercentile: 26 }] });
  assertions.push(['hydrate 透传真实分位与真实历史序列', h2.pePercentile === 22 && h2.pbPercentile === 31 && (h2.historicalValuation?.length ?? 0) === 1]);

  // 2) enrichUniverseValuation：无真实来源统一删除分位
  const residual = [
    { id: '512890', code: '512890.SH', name: '红利低波ETF', category: 'sector_etf', isETF: true, peTTM: 6.2, pb: 0.9, pePercentile: 28, pbPercentile: 35, valuationSource: 'direct' },
    { id: '999999', code: '999999.SZ', name: '冷启动个股', category: 'stock_cn', isETF: false, peTTM: 15, pb: 2, pePercentile: 40, pbPercentile: 45 },
    { id: '511260', code: '511260.SH', name: '十年国债ETF', category: 'bond_etf', isETF: true, pePercentile: 50, pbPercentile: 50 },
  ] as unknown as AShareInstrument[];
  const enr = enrichUniverseValuation(residual).instruments as any[];
  assertions.push([
    'enrichUniverseValuation 无指数映射 ETF/冷启动个股/债券 均删除 pePercentile/pbPercentile/valuationSource',
    enr.every((i) => i.pePercentile === undefined && i.pbPercentile === undefined && i.valuationSource === undefined),
  ]);
  assertions.push(['enrichUniverseValuation 无映射 ETF peTTM/pb 清 0', enr[0].peTTM === 0 && enr[0].pb === 0]);

  // 3) computeInstrumentAnalytics：分位缺失不产生 NaN，输出保持 undefined
  const instMissing: AShareInstrument = {
    id: '512890', code: '512890.SH', name: '红利低波ETF', category: 'sector_etf', isETF: true, isT0: false,
    stampDutyExempt: true, currentPrice: 1.2, preClose: 1.19, changePct: 0.5, dailyATR: 0.02, annualizedVol: 0.15,
    riskBudgetWeight: 1 / 9, currentShares: 0, peTTM: 0, pb: 0, bars: [], syntheticBars: true, signals: stubSignals(),
  };
  const analytics = computeInstrumentAnalytics(instMissing, undefined, { ...DEFAULT_CARVER_SETTINGS, maxLeverage: 0 }, [instMissing]);
  const numericFields = [analytics.peTTM, analytics.pb, analytics.compositeValuationPercentile, analytics.equityRiskPremium,
    analytics.dividendYield, analytics.valueScore, analytics.annualizedVol, analytics.volatilityPercentile,
    analytics.carverForecastScalar, analytics.momentumRiskScore, analytics.currentValue, analytics.targetValue] as (number | undefined)[];
  assertions.push(['analytics 缺失分位时返回 undefined（不拿 50 冒充）', analytics.pePercentile === undefined && analytics.pbPercentile === undefined && analytics.compositeValuationPercentile === undefined]);
  assertions.push(['analytics 缺失分位时全部数值指标有限（无 NaN）', numericFields.every((v) => v === undefined || Number.isFinite(v)) && Number.isFinite(analytics.valueScore)]);

  // 4) loadRealUniverse 剥离模板静态字段（本地 parquet 真实存在）
  const real = await loadRealUniverse();
  const pick = real.filter((i) => i.id === '512890' || i.id === '510300');
  assertions.push(['realData 读到 512890/510300 真实 parquet', pick.length === 2 && pick.every((i) => i.dataSource === 'parquet' && i.bars.length > 200)]);
  assertions.push([
    'realData 剥离 currentShares/riskBudgetWeight/dividendYield/peTTM/pb/pePercentile/pbPercentile/historicalValuation',
    pick.every((i: any) =>
      i.currentShares === 0 && i.riskBudgetWeight === 0 && i.dividendYield === undefined &&
      i.peTTM === undefined && i.pb === undefined && i.pePercentile === undefined &&
      i.pbPercentile === undefined && i.historicalValuation === undefined),
  ]);

  // 5) mockData 模板统一 syntheticBars=true
  assertions.push(['mockData INITIAL_INSTRUMENTS 全部 syntheticBars=true', INITIAL_INSTRUMENTS.length > 0 && INITIAL_INSTRUMENTS.every((i) => i.syntheticBars === true)]);

  let ok = true;
  for (const [name, pass] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}`);
    if (!pass) ok = false;
  }
  if (!ok) process.exit(1);
  console.log('ALL PASS');
}

main().catch((e) => { console.error(e); process.exit(1); });
