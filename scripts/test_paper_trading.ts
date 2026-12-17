/**
 * 阶段 2 单测：7 腿观察仓定义 / maxLeverage=0 显式绑定 / QDII 溢价闸门 / 折溢价率透传。
 * 运行：npx tsx scripts/test_paper_trading.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { portfolioToBundle } from '../src/services/customPortfolioStore';
import { resolveQdiiPremiumGate, buildPaperSignalTable, computeScaleFactor, QDII_PREMIUM_BUY_LIMIT_PCT } from '../src/services/paperTrading';
import { hydrateInstrument } from '../src/services/apiClient';
import type { AShareInstrument, CustomPortfolio } from '../src/types/ashare';

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) {
    pass++;
    console.log('PASS', name);
  } else {
    fail++;
    console.log('FAIL', name, detail ?? '');
  }
};

const bare = (c: string) => String(c).split('.')[0];

// 1. 组合定义（data/portfolios/custom_portfolios.json 原地迁移）
const pfData = JSON.parse(
  readFileSync(path.resolve(process.cwd(), 'data', 'portfolios', 'custom_portfolios.json'), 'utf-8'),
);
const pf: CustomPortfolio | undefined = pfData.portfolios.find((p: any) => p.id === 'etf7_beanmeal');
check('存在 etf7_beanmeal 且无旧 id etf7_leg_maiphi_20261216', !!pf && !pfData.portfolios.some((p: any) => p.id === 'etf7_leg_maiphi_20261216'));
check('显示名 = 7腿ETF-豆粕（观察）', pf?.name === '7腿ETF-豆粕（观察）', pf?.name);
const codes = (pf?.items ?? []).map((it) => bare(it.code));
check(
  '7 腿清单含 513100、不含 513110',
  codes.length === 7 && codes.includes('513100') && !codes.includes('513110') && ['511260', '512890', '159915', '513130', '518880', '159985'].every((c) => codes.includes(c)),
  codes.join(','),
);
check(
  'items.amount 全为 0（初始 0 持仓）且每腿显式 riskBudgetWeight=1/7',
  (pf?.items ?? []).every((it) => it.amount === 0 && Math.abs((it.riskBudgetWeight ?? 0) - 1 / 7) < 1e-9),
  JSON.stringify((pf?.items ?? []).map((it) => [it.amount, it.riskBudgetWeight])),
);
check(
  'paper 初始状态 100% 现金 1,000,000 / 0 持仓 / maxLeverage=0',
  pf?.paper?.enabled === true &&
    pf?.paper?.initialCash === 1000000 &&
    pf?.paper?.cash === 1000000 &&
    Object.keys(pf?.paper?.holdings ?? {}).length === 0 &&
    pf?.paper?.maxLeverage === 0,
  JSON.stringify(pf?.paper),
);

// 2. portfolioToBundle：权重来自组合 1/7 + maxLeverage=0 显式绑定
const catalog = codes.map((c) => ({ id: c, code: c + '.SH', name: c, bars: [] })) as unknown as AShareInstrument[];
const res = portfolioToBundle(pf as CustomPortfolio, catalog);
check('portfolioToBundle ok / missing 空', res.ok && res.missing.length === 0, JSON.stringify(res.missing));
check('bundle 显式绑定 settingsOverrides.maxLeverage=0 且 leverageLocked=true', res.bundle?.settingsOverrides?.maxLeverage === 0 && res.bundle?.leverageLocked === true, JSON.stringify(res.bundle?.settingsOverrides));
check(
  '7 腿权重均为 1/7（覆盖 registry 权重 0.05/0）',
  (res.bundle?.items ?? []).every((it) => Math.abs(it.riskBudgetWeight - 1 / 7) < 5e-4),
  JSON.stringify(res.bundle?.items),
);

// 3. QDII 溢价闸门
const q = (premium: number | null | undefined, manual?: number | null) =>
  resolveQdiiPremiumGate({ category: 'qdii_etf', premiumDiscountRate: premium as any }, manual);
check(`溢价 > ${QDII_PREMIUM_BUY_LIMIT_PCT}% → 禁买`, q(5.01).buyBlocked === true && q(15.9).level === 'blocked');
check(`溢价恰好 ${QDII_PREMIUM_BUY_LIMIT_PCT}% → 不禁买（规则为 >）`, q(5).buyBlocked === false && q(5).level === 'ok');
check('折价 -0.14% → 放行', q(-0.14).level === 'ok' && q(-0.14).buyBlocked === false);
check(
  'QDII 缺失(null/undefined) → N/A 警告含 IOPV、不静默当 0',
  (() => {
    const a = q(null);
    const b = q(undefined);
    return a.level === 'warn_missing' && a.rate === null && (a.warning || '').includes('IOPV') && b.level === 'warn_missing' && (b.label || '').includes('N/A');
  })(),
);
check('手动录入覆盖自动值（6% 压过 -0.14% → 禁买）', q(-0.14, 6).buyBlocked === true && q(-0.14, 6).source === 'manual');
check('非 QDII 不适用（即使 rate 缺失也不警告）', resolveQdiiPremiumGate({ category: 'broad_etf', premiumDiscountRate: null }).level === 'ok');
check(
  '动态缩放系数 = realTotalCapital/totalCapital（211586/1000000≈0.211586），缺失为 null',
  (() => {
    const f = computeScaleFactor(1000000, 211586);
    return f !== null && Math.abs(f - 0.211586) < 1e-9 && computeScaleFactor(1000000, null) === null && computeScaleFactor(1000000, 0) === null;
  })(),
);

// 4. hydrateInstrument 透传折溢价率（数字 / null / undefined 不伪造 0）
const h1 = hydrateInstrument({ code: '513110.SH', premiumDiscountRate: 15.9 });
const h2 = hydrateInstrument({ code: '513130.SH', premiumDiscountRate: null });
const h3 = hydrateInstrument({ code: '513110.SH' });
check('hydrate 透传数字折溢价率', h1.premiumDiscountRate === 15.9);
check('hydrate 透传 null 且不伪造 0', h2.premiumDiscountRate === null);
check('hydrate 缺失为 undefined（非 0）', h3.premiumDiscountRate === undefined);

// 5. buildPaperSignalTable：禁买腿手续费=0、参考股数=0（保留模型参考值）、闭环费前口径
const mkInst = (
  code: string,
  name: string,
  category: AShareInstrument['category'],
  price: number,
  vol: number,
  premium: number | null,
) =>
  ({
    id: code,
    code: code + '.SH',
    name,
    category,
    isETF: true,
    stampDutyExempt: true,
    currentPrice: price,
    annualizedVol: vol,
    riskBudgetWeight: 1 / 2,
    currentShares: 0,
    premiumDiscountRate: premium,
    signals: { finalForecastScalar: 10, valuationSignal: { valuationZone: 'FAIR' }, absoluteMomentumPass: true },
  }) as unknown as AShareInstrument;

const testPortfolio = {
  id: 't',
  name: 't',
  totalCapital: 1000000,
  items: [],
  paper: { enabled: true, initialCash: 1000000, cash: 1000000, holdings: {}, maxLeverage: 0, asOf: '2026-12-16', qdiiPremiumOverrides: {}, realTotalCapital: 211586, history: [] },
} as unknown as CustomPortfolio;

const tbl = buildPaperSignalTable({
  resolvedUniverse: [
    mkInst('513110', '纳指', 'qdii_etf', 2.288, 0.263, 15.9),
    mkInst('512890', '红利', 'broad_etf', 1.238, 0.136, null),
  ],
  portfolio: testPortfolio,
});
const blockedRow = tbl.rows.find((r) => r.code.startsWith('513110'))!;
const okRow = tbl.rows.find((r) => r.code.startsWith('512890'))!;
check('禁买腿降级 HOLD 且建议 0 股', blockedRow.blockedByPremium && blockedRow.action === 'HOLD' && blockedRow.recommendedShares === 0);
check('禁买腿 estimatedFee = 0（不计入预估手续费）', blockedRow.estimatedFee === 0, String(blockedRow.estimatedFee));
check(
  '禁买腿 scaledRefShares = 0 且保留 modelScaledRefShares（防误下单）',
  blockedRow.scaledRefShares === 0 && (blockedRow.modelScaledRefShares ?? 0) > 0,
  `${blockedRow.scaledRefShares} / ${blockedRow.modelScaledRefShares}`,
);
check(
  '未拦截腿手续费 >0，totalEstimatedFee 只汇总未拦截腿',
  okRow.estimatedFee > 0 && Math.abs(tbl.totalEstimatedFee - okRow.estimatedFee) < 0.02,
  `${tbl.totalEstimatedFee} vs ${okRow.estimatedFee}`,
);
check('闭环差额 = 0 且 remainingCash 为费前口径（总资金 − 执行口径市值）', Math.abs(tbl.closureDiff) < 0.01 && Math.abs(tbl.remainingCash - (tbl.totalCapital - tbl.effectiveTargetValue)) < 0.02);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
