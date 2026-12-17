/**
 * P0 单测：分品种最低佣金拆分（ETF 0.30 / 股票 5）+ 模拟观察仓 commitPaperExecution 资金闭环。
 * 运行：npx tsx scripts/test_fee_and_paper_commit.ts
 */
import { DEFAULT_CARVER_SETTINGS, computeCommission } from '../src/services/carverEngine';
import { commitPaperExecution, buildPaperSignalTable, type PaperSignalRow } from '../src/services/paperTrading';
import type { AShareInstrument, CarverSettings, CustomPortfolio } from '../src/types/ashare';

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

// ── 1. 默认费率与分品种最低佣金 ─────────────────────────────
check('DEFAULT etfCommissionRate = 0.00005（万0.5）', DEFAULT_CARVER_SETTINGS.etfCommissionRate === 0.00005);
check('DEFAULT stockCommissionRate = 0.0000691', DEFAULT_CARVER_SETTINGS.stockCommissionRate === 0.0000691);
check('DEFAULT minCommissionStock = 5', DEFAULT_CARVER_SETTINGS.minCommissionStock === 5);
check('DEFAULT minCommissionEtf = 0.30', DEFAULT_CARVER_SETTINGS.minCommissionEtf === 0.3);
check('DEFAULT stockStampDuty = 0.0005（未变）', DEFAULT_CARVER_SETTINGS.stockStampDuty === 0.0005);
check('DEFAULT maxLeverage = 0（无杠杆账户默认）', DEFAULT_CARVER_SETTINGS.maxLeverage === 0);
check(
  'DEFAULT 无全局单一 minCommission 字段',
  !Object.prototype.hasOwnProperty.call(DEFAULT_CARVER_SETTINGS, 'minCommission'),
);

const S = DEFAULT_CARVER_SETTINGS;
check('ETF 低额成交触发最低佣金 0.30（1000 元 * 万0.5=0.05 → 0.30）', Math.abs(computeCommission(1000, true, S) - 0.3) < 1e-12, String(computeCommission(1000, true, S)));
check('ETF 大额按费率（100000 * 万0.5=5.0）', Math.abs(computeCommission(100000, true, S) - 5.0) < 1e-9, String(computeCommission(100000, true, S)));
check('股票低额触发最低佣金 5（1000 元 * 万0.691=0.0691 → 5）', Math.abs(computeCommission(1000, false, S) - 5) < 1e-12, String(computeCommission(1000, false, S)));
check('股票大额按费率（100000 * 万0.691=6.91）', Math.abs(computeCommission(100000, false, S) - 6.91) < 1e-9, String(computeCommission(100000, false, S)));
check('同额 1000 元：ETF 0.30 vs 股票 5（分品种拆分生效）', computeCommission(1000, true, S) === 0.3 && computeCommission(1000, false, S) === 5);

// ── 2. commitPaperExecution 资金闭环 ────────────────────────
const mkInst = (
  code: string,
  name: string,
  category: AShareInstrument['category'],
  price: number,
  vol: number,
  premium: number | null,
  isETF: boolean,
  stampDutyExempt: boolean,
) =>
  ({
    id: code,
    code: code + '.SH',
    name,
    category,
    isETF,
    stampDutyExempt,
    currentPrice: price,
    annualizedVol: vol,
    riskBudgetWeight: 1 / 2,
    currentShares: 0,
    premiumDiscountRate: premium,
    signals: { finalForecastScalar: 10, valuationSignal: { valuationZone: 'FAIR' } },
  }) as unknown as AShareInstrument;

const mkPortfolio = (cash: number, paper?: Partial<CustomPortfolio['paper']>): CustomPortfolio =>
  ({
    id: 't',
    name: 't',
    totalCapital: 1000000,
    items: [],
    paper: {
      enabled: true,
      initialCash: cash,
      cash,
      holdings: {},
      maxLeverage: 0,
      asOf: '2026-12-16',
      qdiiPremiumOverrides: {},
      realTotalCapital: 211586,
      history: [],
      ...paper,
    },
  }) as unknown as CustomPortfolio;

const mkMeta = (codes: { code: string; isETF: boolean; stampDutyExempt: boolean }[]) => Object.fromEntries(codes.map((c) => [c.code, { isETF: c.isETF, stampDutyExempt: c.stampDutyExempt }]));

// 2 腿：513110 QDII 溢价 15.9% → 禁买 BUY；512890 正常 BUY
const uni = [
  mkInst('513110', '纳指', 'qdii_etf', 2.288, 0.263, 15.9, true, true),
  mkInst('512890', '红利', 'broad_etf', 1.238, 0.136, null, true, true),
];
const pf = mkPortfolio(1000000);
const table = buildPaperSignalTable({ resolvedUniverse: uni, portfolio: pf });
const blocked = table.rows.find((r) => r.code.startsWith('513110'))!;
const okRow = table.rows.find((r) => r.code.startsWith('512890'))!;
check('前置：513110 被溢价闸门禁买降级 HOLD，512890 为 BUY', blocked.blockedByPremium && blocked.action === 'HOLD' && okRow.action === 'BUY' && okRow.recommendedShares > 0, `${blocked.action}/${okRow.action}`);

const meta = mkMeta([{ code: '513110', isETF: true, stampDutyExempt: true }, { code: '512890', isETF: true, stampDutyExempt: true }]);
const res = commitPaperExecution({ portfolio: pf, rows: table.rows, instrumentMeta: meta, date: '2026-12-17', note: '首期建仓' });
check('commit ok=true 且记账笔数 = 1（跳过禁买腿）', res.ok && res.executedCount === 1 && res.skippedBlockedCodes.includes('513110'), JSON.stringify({ ok: res.ok, n: res.executedCount, skip: res.skippedBlockedCodes }));
const buyAmount = okRow.recommendedShares * okRow.price;
const expFee = Math.round(Math.max(buyAmount * DEFAULT_CARVER_SETTINGS.etfCommissionRate, DEFAULT_CARVER_SETTINGS.minCommissionEtf) * 100) / 100;
check('禁买腿未写入 holdings / 未成交', !!res.paper && !res.paper.holdings['513110'] && res.paper.holdings['512890'] === okRow.recommendedShares);
check('费用 = ETF 万0.5（最低 0.30）单笔', !!res.record && Math.abs(res.record.totalFee - expFee) < 0.011 && Math.abs(res.record.trades[0].fee - expFee) < 0.011, `${res.record?.totalFee} vs ${expFee}`);
check('现金闭环：cashAfter = 初始现金 − 成交额 − 费用', !!res.paper && Math.abs(res.paper.cash - (1000000 - buyAmount - expFee)) < 0.02, `${res.paper?.cash}`);
check('净值闭环：navAfter = cashAfter + 持仓市值 = 初始现金 − 费用', !!res.record && Math.abs(res.record.navAfter - (1000000 - expFee)) < 0.02, `${res.record?.navAfter}`);
check('history 追加 1 条且字段齐全', !!res.paper && res.paper.history?.length === 1 && res.record?.date === '2026-12-17' && res.record?.note === '首期建仓' && Array.isArray(res.record?.trades));
check('原 portfolio.paper 未被修改（纯函数）', pf.paper!.cash === 1000000 && Object.keys(pf.paper!.holdings).length === 0 && (pf.paper!.history ?? []).length === 0);

// 2b. 现金不足 → 整体拒绝，无部分成交
const poor = mkPortfolio(1000);
const resPoor = commitPaperExecution({ portfolio: poor, rows: table.rows, instrumentMeta: meta });
check('现金不足 → ok=false 且不产生部分成交', !resPoor.ok && !!resPoor.error && (resPoor.error || '').includes('现金不足') && poor.paper!.cash === 1000 && Object.keys(poor.paper!.holdings).length === 0, resPoor.error);

// 2c. 股票费率与印花税（手工构造行）：卖出股票扣印花税 0.0005 + 最低佣金 5
const stockRows: PaperSignalRow[] = [
  {
    id: '600000', code: '600000.SH', name: '浦发银行', category: 'stock_cn', price: 10, annualizedVol: 0.2,
    forecast: 0, longOnlyMultiplier: 1, targetShares: 0, targetCapital: 0, baseAction: 'SELL', action: 'SELL',
    recommendedShares: 1000, gate: { applicable: false, rate: null, source: 'na', level: 'ok', buyBlocked: false, label: '—' },
    blockedByPremium: false, scaledRefShares: 0, modelScaledRefShares: 0, estimatedFee: 0, withinBuffer: false, notes: [],
  },
];
const pfStock = mkPortfolio(100, { holdings: { '600000': 1000 } });
const resStock = commitPaperExecution({
  portfolio: pfStock, rows: stockRows,
  instrumentMeta: { '600000': { isETF: false, stampDutyExempt: false } }, date: '2026-12-17',
});
const stockAmt = 1000 * 10;
// 佣金：10000 × 万0.691 = 0.691 < 5 → 取最低 5；印花税：10000 × 0.0005 = 5 → 合计 10
const stockFee = Math.round((Math.max(stockAmt * DEFAULT_CARVER_SETTINGS.stockCommissionRate, 5) + stockAmt * DEFAULT_CARVER_SETTINGS.stockStampDuty) * 100) / 100;
check('股票卖出费用 = 佣金最低 5（万0.691 不足 5）+ 印花税 0.05%(5) = 10.00', resStock.ok && Math.abs(resStock.record!.totalFee - stockFee) < 0.011 && Math.abs(stockFee - 10) < 0.011, `${resStock.record?.totalFee} vs ${stockFee}`);
check('股票卖出后持仓清零、现金 = 100 + 10000 − 10', resStock.ok && resStock.paper!.holdings['600000'] === undefined && Math.abs(resStock.paper!.cash - (100 + stockAmt - stockFee)) < 0.02, `${resStock.paper?.cash}`);

// 2d. 二次提交：history 追加（保留第一条）；全 HOLD 时拒绝且不新增 history
const pfAfter = { ...pf, paper: res.paper } as CustomPortfolio;
const second = commitPaperExecution({ portfolio: pfAfter, rows: table.rows, instrumentMeta: meta, date: '2026-12-18' });
check(
  '二次提交成功 → history 追加为 2 条且首条保留',
  second.ok && second.paper!.history?.length === 2 && second.paper!.history![0].date === '2026-12-17' && second.paper!.history![1].date === '2026-12-18',
  `ok=${second.ok} n=${second.paper?.history?.length} err=${second.error}`,
);
const holdOnly = table.rows.map((r) => ({ ...r, action: 'HOLD' as const, recommendedShares: 0, blockedByPremium: false }));
const none = commitPaperExecution({ portfolio: pfAfter, rows: holdOnly, instrumentMeta: meta });
check('无建议（全 HOLD）→ 拒绝且不新增 history', !none.ok && pfAfter.paper!.history!.length === 1);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
