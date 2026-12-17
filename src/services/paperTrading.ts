/**
 * 模拟观察仓（paper trading）信号与 QDII 溢价闸门（2026-12-17 阶段 2）。
 *
 * 设计要点：
 * - 组合参数沿用系统原生默认（月度再平衡、targetAnnualVol 18%、单腿 25%、债券 20%、
 *   maxIDM 1.80、缓冲带 12%），杠杆显式取 portfolio.paper.maxLeverage（观察仓=0，纯多头）。
 * - QDII 折溢价率：优先用面板手动录入（paper.qdiiPremiumOverrides），其次用行情快照自动值
 *   （instrument.premiumDiscountRate）。两者都缺失 → null（N/A），绝不当作 0%。
 * - 买入闸门：QDII 溢价率 > 5% → 禁买（BUY 强制降级 HOLD 并注明「溢价超限禁买」）；
 *   卖出/减仓不受影响；折溢价率缺失 → 保留买入建议但附带醒目警告，要求人工核对 IOPV。
 */
import type {
  AShareInstrument,
  CarverSettings,
  CustomPortfolio,
  PaperHistoryEntry,
  PaperTradeFill,
  PaperTradingState,
  PositionCalculation,
} from '../types/ashare';
import {
  calculatePortfolio,
  computeCommission,
  DEFAULT_CARVER_SETTINGS,
  type PortfolioCorrelationOverride,
} from './carverEngine';

/** QDII 溢价禁买阈值（%）：溢价率 > 5% 禁止买入/加仓 */
export const QDII_PREMIUM_BUY_LIMIT_PCT = 5;

/**
 * 参考股数列的动态缩放系数（2026-12-17 P0）：scale = realTotalCapital / totalCapital。
 * 不再硬编码 0.211586（那是「21.16 万 / 100 万」的特例）。实盘参考资金缺失/非法 → null（不展示参考列）。
 */
export function computeScaleFactor(totalCapital: number, realTotalCapital?: number | null): number | null {
  if (typeof realTotalCapital !== 'number' || !Number.isFinite(realTotalCapital) || realTotalCapital <= 0) return null;
  if (!Number.isFinite(totalCapital) || totalCapital <= 0) return null;
  return realTotalCapital / totalCapital;
}

export interface PremiumGateResult {
  /** 是否 QDII 腿（仅 QDII 受溢价闸门约束；非 QDII 一律 ok） */
  applicable: boolean;
  /** 生效折溢价率（%），null = 缺失（N/A） */
  rate: number | null;
  source: 'manual' | 'auto' | 'missing' | 'na';
  level: 'ok' | 'warn_missing' | 'blocked';
  buyBlocked: boolean;
  label: string;
  warning?: string;
}

/**
 * 解析某腿的折溢价率闸门状态。
 * @param instrument 标的（自动值读 instrument.premiumDiscountRate）
 * @param manualOverride 面板手动录入值（%，正=溢价），undefined = 未录入
 */
export function resolveQdiiPremiumGate(
  instrument: Pick<AShareInstrument, 'category' | 'premiumDiscountRate'>,
  manualOverride?: number | null,
): PremiumGateResult {
  if (instrument.category !== 'qdii_etf') {
    return {
      applicable: false,
      rate: null,
      source: 'na',
      level: 'ok',
      buyBlocked: false,
      label: '—',
    };
  }
  const manualValid =
    typeof manualOverride === 'number' && Number.isFinite(manualOverride) ? manualOverride : null;
  const autoValid =
    typeof instrument.premiumDiscountRate === 'number' &&
    Number.isFinite(instrument.premiumDiscountRate)
      ? instrument.premiumDiscountRate
      : null;
  const rate = manualValid ?? autoValid;
  const source: PremiumGateResult['source'] =
    manualValid !== null ? 'manual' : autoValid !== null ? 'auto' : 'missing';

  if (rate === null) {
    return {
      applicable: true,
      rate: null,
      source: 'missing',
      level: 'warn_missing',
      buyBlocked: false,
      label: 'N/A（缺失）',
      warning: '折溢价率缺失，下单前请人工核对 IOPV',
    };
  }

  const sign = rate > 0 ? '溢价' : rate < 0 ? '折价' : '平价';
  if (rate > QDII_PREMIUM_BUY_LIMIT_PCT) {
    return {
      applicable: true,
      rate,
      source,
      level: 'blocked',
      buyBlocked: true,
      label: `+${rate.toFixed(2)}% 溢价超限（>${QDII_PREMIUM_BUY_LIMIT_PCT}%）`,
      warning: `溢价超限禁买：折溢价率 +${rate.toFixed(2)}% > ${QDII_PREMIUM_BUY_LIMIT_PCT}%，禁止买入/加仓（卖出不受影响）`,
    };
  }
  return {
    applicable: true,
    rate,
    source,
    level: 'ok',
    buyBlocked: false,
    label: `${rate >= 0 ? '+' : ''}${rate.toFixed(2)}% ${sign}`,
  };
}

export interface PaperSignalRow {
  id: string;
  code: string;
  name: string;
  category: string;
  price: number;
  annualizedVol: number;
  forecast: number;
  /** 纯多头倍数（scalarMultiplier，0x ~ 2.0x） */
  longOnlyMultiplier: number;
  /** 引擎模型目标股数（100 股向下取整；尚未经溢价闸门） */
  targetShares: number;
  targetCapital: number;
  baseAction: PositionCalculation['action'];
  /** 经 QDII 溢价闸门后的最终建议动作 */
  action: PositionCalculation['action'];
  recommendedShares: number;
  gate: PremiumGateResult;
  blockedByPremium: boolean;
  /** 仅展示：按动态 scaleFactor 缩放后的**执行口径**参考股数（禁买腿 = 0，防手工对照误下单） */
  scaledRefShares: number | null;
  /** 仅展示：模型目标股数 × scaleFactor（无论是否被禁买；供对照，禁买腿不作为下单参考） */
  modelScaledRefShares: number | null;
  /** 预估手续费（已拦截降级 HOLD 的腿 = 0，不计入） */
  estimatedFee: number;
  withinBuffer: boolean;
  notes: string[];
}

export interface PaperSignalTable {
  rows: PaperSignalRow[];
  totalCapital: number;
  maxLeverage: number;
  /** 模型目标市值合计（未过闸门） */
  modelTargetValue: number;
  /** 执行口径目标市值合计（禁买腿保持当前持仓市值） */
  effectiveTargetValue: number;
  /** 因溢价禁买被冻结的模型目标市值 */
  blockedTargetValue: number;
  /** 预计剩余现金（费前口径）= 总资金 - 执行口径目标市值 */
  remainingCash: number;
  /** 资金闭环核对差额 = 总资金 - (执行口径目标市值 + 预计剩余现金)，应为 0（费前口径） */
  closureDiff: number;
  /** 预估手续费合计（已剔除被溢价闸门拦截降级 HOLD 的腿） */
  totalEstimatedFee: number;
  /** 实盘参考总资金（元），未配置 = null */
  realTotalCapital: number | null;
  /** 参考股数缩放系数 = realTotalCapital / totalCapital；未配置 = null */
  scaleFactor: number | null;
  cashFeasibilityAdjusted: boolean;
  idm: number;
  avgCorrelation: number;
  /** 参与计算的相关性口径是否来自真实 K 线 override */
  usedCorrOverride: boolean;
}

/**
 * 构建首期（或任意期）模拟仓信号表。
 * @param resolvedUniverse 已按组合权重覆盖 riskBudgetWeight 且 currentShares=当前持仓股数 的 7 腿
 * @param portfolio 组合（读 paper.initialCash / maxLeverage / qdiiPremiumOverrides）
 * @param corrOverride 用真实 K 线算好的相关性结果（缺省 → 退化到本地口径，IDM 可能失真）
 */
export function buildPaperSignalTable(params: {
  resolvedUniverse: AShareInstrument[];
  portfolio: CustomPortfolio;
  corrOverride?: PortfolioCorrelationOverride | null;
}): PaperSignalTable {
  const { resolvedUniverse, portfolio, corrOverride } = params;
  const paper = portfolio.paper;
  const totalCapital =
    typeof paper?.initialCash === 'number' && paper.initialCash > 0
      ? paper.initialCash
      : portfolio.totalCapital;
  const maxLeverage =
    typeof paper?.maxLeverage === 'number' ? paper.maxLeverage : 0;
  const settings: CarverSettings = {
    ...DEFAULT_CARVER_SETTINGS,
    totalCapital: totalCapital,
    maxLeverage: maxLeverage,
  };
  const { positions, summary } = calculatePortfolio(
    resolvedUniverse,
    settings,
    corrOverride ?? undefined,
  );

  const overrides = paper?.qdiiPremiumOverrides ?? {};
  const realTotalCapital =
    typeof paper?.realTotalCapital === 'number' && Number.isFinite(paper.realTotalCapital) && paper.realTotalCapital > 0
      ? paper.realTotalCapital
      : null;
  const scaleFactor = computeScaleFactor(totalCapital, realTotalCapital);
  let modelTargetValue = 0;
  let effectiveTargetValue = 0;
  let blockedTargetValue = 0;

  const rows: PaperSignalRow[] = positions.map((pos) => {
    const inst = pos.instrument;
    const bare = String(inst.code || inst.id || '').split('.')[0];
    const price = Number(inst.currentPrice) || 0;
    const gate = resolveQdiiPremiumGate(inst, overrides[bare]);
    const baseAction = pos.action;
    const blockedByPremium = gate.buyBlocked && baseAction === 'BUY';
    const action: PositionCalculation['action'] = blockedByPremium ? 'HOLD' : baseAction;
    const recommendedShares = blockedByPremium ? 0 : pos.recommendedShares;

    const currentValue = (pos.currentShares || 0) * price;
    const effectiveValue = blockedByPremium ? currentValue : pos.targetCapital;
    modelTargetValue += pos.targetCapital;
    effectiveTargetValue += effectiveValue;
    if (blockedByPremium) blockedTargetValue += Math.max(0, pos.targetCapital - currentValue);

    const notes: string[] = [];
    if (blockedByPremium) notes.push('溢价超限禁买（强制降级 HOLD）');
    else if (gate.level === 'warn_missing' && baseAction === 'BUY') {
      notes.push('折溢价率缺失，下单前请人工核对 IOPV');
    }
    if (baseAction === 'BUY' && !blockedByPremium) notes.push('新开仓/买入');
    if (baseAction === 'SELL') notes.push('卖出/减仓（不受溢价闸门限制）');
    if (summary.cashFeasibilityAdjusted) notes.push('引擎已触发现金可行性约束');

    return {
      id: inst.id,
      code: inst.code,
      name: inst.name,
      category: inst.category,
      price,
      annualizedVol: Number(inst.annualizedVol ?? 0),
      forecast: pos.forecastScalar,
      longOnlyMultiplier: pos.scalarMultiplier,
      targetShares: pos.targetShares,
      targetCapital: pos.targetCapital,
      baseAction,
      action,
      recommendedShares,
      gate,
      blockedByPremium,
      scaledRefShares: blockedByPremium
        ? 0
        : scaleFactor !== null
          ? Math.floor((pos.targetShares * scaleFactor) / 100) * 100
          : null,
      modelScaledRefShares:
        scaleFactor !== null ? Math.floor((pos.targetShares * scaleFactor) / 100) * 100 : null,
      // 溢价禁买 → 实际不成交，手续费必须计 0（否则资金闭环里的费用把禁买腿也算进去了）
      estimatedFee: blockedByPremium ? 0 : pos.estimatedFee,
      withinBuffer: pos.withinBuffer,
      notes,
    };
  });

  const round2 = (v: number) => Math.round(v * 100) / 100;
  const effectiveRounded = round2(effectiveTargetValue);
  const remainingCash = round2(totalCapital - effectiveRounded);
  const closureDiff = round2(totalCapital - (effectiveRounded + remainingCash));
  const totalEstimatedFee = round2(rows.reduce((acc, r) => acc + (r.estimatedFee || 0), 0));

  return {
    rows,
    totalCapital,
    maxLeverage,
    modelTargetValue: round2(modelTargetValue),
    effectiveTargetValue: effectiveRounded,
    blockedTargetValue: round2(blockedTargetValue),
    remainingCash,
    closureDiff,
    totalEstimatedFee,
    realTotalCapital,
    scaleFactor,
    cashFeasibilityAdjusted: !!summary.cashFeasibilityAdjusted,
    idm: summary.carverIDM,
    avgCorrelation: corrOverride?.avgCorrelation ?? 0,
    usedCorrOverride: !!corrOverride,
  };
}

// ──────────────────────────────────────────────────────────────
// 模拟观察仓「最小记账闭环」：确认成交（2026-12-17 P0）
// ──────────────────────────────────────────────────────────────

export interface CommitPaperExecutionParams {
  portfolio: CustomPortfolio;
  /** 当期信号表（buildPaperSignalTable(...).rows）；被溢价闸门禁买（blockedByPremium）的腿自动跳过 */
  rows: PaperSignalRow[];
  /** 逐腿覆盖成交价（裸码或带后缀键均可）；缺省用 row.price（当前现价） */
  priceByCode?: Record<string, number>;
  /** 成交日期 YYYY-MM-DD；缺省取今天 */
  date?: string;
  note?: string;
  /** 费率口径；缺省 DEFAULT_CARVER_SETTINGS（含分品种最低佣金） */
  settings?: CarverSettings;
  /** 标的属性（isETF / stampDutyExempt）；缺省按 category 推断（stock_cn → 股票，其余按 ETF） */
  instrumentMeta?: Record<string, { isETF?: boolean; stampDutyExempt?: boolean }>;
}

export interface CommitPaperExecutionResult {
  ok: boolean;
  error?: string;
  /** 成交后的新 paper 状态（不修改传入 portfolio.paper） */
  paper?: PaperTradingState;
  /** 本次写入 history 的记录 */
  record?: PaperHistoryEntry;
  /** 因溢价禁买被跳过的腿（裸码） */
  skippedBlockedCodes: string[];
  /** 实际成交笔数 */
  executedCount: number;
}

/**
 * 纯函数：把当期未被禁买的建议单按成交价与真实费率写入 holdings/cash，并追加一条 history。
 * 规则：
 *  - 仅执行 action=BUY/SELL 且 recommendedShares>0 且 !blockedByPremium 的腿；禁买腿跳过并记入 skippedBlockedCodes；
 *  - 先卖后买；费用 = 分品种佣金（含单笔最低佣金：股票 5 元 / ETF 0.30 元）+ 股票卖出印花税（ETF 免征）；
 *  - 任一笔买入现金不足（含费用）→ 整体拒绝（ok=false，纸面状态不变，不产生部分成交）；
 *  - navAfter = 成交后现金 + Σ 持仓股数 × 估值价（全部持仓需能从 priceByCode/rows 取到价格）。
 */
export function commitPaperExecution(params: CommitPaperExecutionParams): CommitPaperExecutionResult {
  const { portfolio, rows, priceByCode, date, note, instrumentMeta } = params;
  const paper = portfolio.paper;
  const skippedBlockedCodes = rows.filter((r) => r.blockedByPremium).map((r) => bareCode(r.code));
  if (!paper || !paper.enabled) {
    return { ok: false, error: '观察仓未启用，无法记账', skippedBlockedCodes, executedCount: 0 };
  }
  const settled = params.settings ?? DEFAULT_CARVER_SETTINGS;
  const round2 = (v: number) => Math.round(v * 100) / 100;

  const executable = rows.filter(
    (r) => !r.blockedByPremium && (r.action === 'BUY' || r.action === 'SELL') && (r.recommendedShares || 0) > 0,
  );
  if (executable.length === 0) {
    return { ok: false, error: '无可执行建议（全部为 HOLD / 被禁买 / 0 股）', skippedBlockedCodes, executedCount: 0 };
  }
  // 先卖后买，卖出回款可用于买入
  const ordered = [...executable].sort((a, b) => (a.action === b.action ? 0 : a.action === 'SELL' ? -1 : 1));

  const priceOfRow = (r: PaperSignalRow): number => {
    const bare = bareCode(r.code);
    const p = priceByCode?.[bare] ?? priceByCode?.[r.code] ?? r.price;
    return Number(p);
  };

  let cash = Number(paper.cash) || 0;
  const holdings: Record<string, number> = { ...(paper.holdings ?? {}) };
  const fills: PaperTradeFill[] = [];

  for (const r of ordered) {
    const bare = bareCode(r.code);
    const price = priceOfRow(r);
    const shares = Math.floor(r.recommendedShares);
    if (!(price > 0) || !Number.isFinite(price)) {
      return { ok: false, error: `${bare} 成交价无效（${price}）`, skippedBlockedCodes, executedCount: 0 };
    }
    if (shares <= 0) continue;
    const meta = instrumentMeta?.[bare] ?? instrumentMeta?.[r.code];
    const isETF = meta?.isETF ?? r.category !== 'stock_cn';
    const stampDutyExempt = meta?.stampDutyExempt ?? isETF;
    const amount = round2(shares * price);
    const commission = computeCommission(amount, isETF, settled);
    const stamp = r.action === 'SELL' && !stampDutyExempt ? amount * settled.stockStampDuty : 0;
    const fee = round2(commission + stamp);
    const side: 'BUY' | 'SELL' = r.action === 'SELL' ? 'SELL' : 'BUY';

    if (side === 'BUY') {
      const need = round2(amount + fee);
      if (cash + 1e-9 < need) {
        return {
          ok: false,
          error: `${bare} 买入现金不足：需 ¥${need.toFixed(2)}（含费用），可用 ¥${cash.toFixed(2)}；本次成交已整体拒绝`,
          skippedBlockedCodes,
          executedCount: 0,
        };
      }
      cash = round2(cash - need);
      holdings[bare] = (holdings[bare] || 0) + shares;
    } else {
      const held = holdings[bare] || 0;
      if (held < shares) {
        return {
          ok: false,
          error: `${bare} 卖出持仓不足：拟卖 ${shares} 股，当前 ${held} 股；本次成交已整体拒绝`,
          skippedBlockedCodes,
          executedCount: 0,
        };
      }
      const left = held - shares;
      if (left > 0) holdings[bare] = left;
      else delete holdings[bare];
      cash = round2(cash + amount - fee);
    }
    fills.push({ code: bare, name: r.name, action: side, shares, price, amount, fee });
  }

  if (fills.length === 0) {
    return { ok: false, error: '无可执行建议（0 股）', skippedBlockedCodes, executedCount: 0 };
  }

  // navAfter：用成交价（priceByCode 优先 / rows 现价兜底）给全部剩余持仓估值
  let nav = cash;
  for (const [code, sh] of Object.entries(holdings)) {
    if (!sh) continue;
    const rowPx = rows.find((r) => bareCode(r.code) === code)?.price;
    const px = priceByCode?.[code] ?? rowPx;
    if (!(typeof px === 'number' && px > 0)) {
      return {
        ok: false,
        error: `缺少持仓 ${code} 的估值价格，无法计算 navAfter；本次成交已整体拒绝`,
        skippedBlockedCodes,
        executedCount: 0,
      };
    }
    nav += sh * px;
  }

  const tradeDate = date ?? new Date().toISOString().slice(0, 10);
  const totalFee = round2(fills.reduce((a, f) => a + f.fee, 0));
  const record: PaperHistoryEntry = {
    date: tradeDate,
    trades: fills,
    totalFee,
    cashAfter: round2(cash),
    navAfter: round2(nav),
    note,
  };
  const nextPaper: PaperTradingState = {
    ...paper,
    holdings,
    cash: record.cashAfter,
    asOf: tradeDate,
    history: [...(paper.history ?? []), record],
  };
  return {
    ok: true,
    paper: nextPaper,
    record,
    skippedBlockedCodes,
    executedCount: fills.length,
  };
}

function bareCode(code: string): string {
  return String(code || '').split('.')[0];
}
