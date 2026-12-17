import { AShareInstrument, AShareBar, BacktestDataPoint, CarverSettings } from '../types/ashare';
import { calculatePortfolio, computeCommission, computeRealizedAnnualVol, REALIZED_VOL_WINDOW, VOL_MIN_FLOOR } from './carverEngine';
import { loadValuationSeries, getAsOfValuation, ETF_INDEX_MAP } from './valuationStore';

type StressLevel = 'NORMAL' | 'EXTREME_STRESS' | 'LIQUIDITY_CRUNCH';

export interface BacktestMetrics {
  carver: StrategyMetrics;
  equalWeight: StrategyMetrics;
  csi300: StrategyMetrics;
  startDate: string;
  endDate: string;
  rebalanceCount: number;
  stressLevel: string;
  advCapRatio: number;
  /** 实际用作对照的基准名称（2026-12-02 新增：原来会静默退化到 universe[0] 冒充沪深300） */
  benchmarkName: string;
  /** 是否真的取到了基准；false 时 csi300 三列为占位 0，UI 必须显示「—」而不是 0.00% */
  benchmarkAvailable: boolean;
  /** 成交价口径（2026-12-16 迁入审计 v2）：nextOpen = 信号日收盘定价、次日开盘成交（默认）；close = 旧口径当日收盘 */
  executionMode: 'nextOpen' | 'close';
  /** 股票单笔最低佣金（元） */
  minCommissionStock: number;
  /** ETF 单笔最低佣金（元） */
  minCommissionEtf: number;
  /** 停牌跳过调仓次数（腿在成交日无 bar → 冻结持仓直到复牌） */
  suspendedSkips: number;
  /** 停牌冻结腿复牌后按冻结目标恢复成交的次数 */
  frozenResumes: number;
  /** 执行层现金闸门触发次数（实际费用扣款后待买超可用现金 → 仅等比缩减待买腿、100 股向下取整） */
  cashGateCount: number;
  /** 做了市价尺度归一的标的 code（空 = 全部为恒等变换） */
  priceScaledCodes: string[];
  /** 卡弗受保护账本全期最低现金（元，未扣未来费用口径）；< 0 表示出现负现金 */
  minCash: number;
  /** 卡弗受保护账本最大单日杠杆（持仓市值 / 净值 × 100%） */
  maxDailyLeveragePct: number;
  /** 卡弗受保护账本「现金 < 0 或 杠杆 > 100%」的交易日数（执行层硬约束，应为 0） */
  levExceedDays: number;
}

export interface StrategyMetrics {
  totalReturnPct: number;   // 累计收益 (%)
  cagrPct: number;          // 年化 (%)
  annVolPct: number;        // 年化波动 (%)
  sharpe: number;
  sortino: number;
  maxDrawdownPct: number;   // 负数，例如 -18.3
  calmar: number;
  finalEquity: number;      // 期末净值 (起始=1.0)
}

export interface RunBacktestOptions {
  advCapRatio?: number;     // 5日ADV单日调仓上限比例 (默认 0.20)
  stressLevel?: 'NORMAL' | 'EXTREME_STRESS' | 'LIQUIDITY_CRUNCH';
  minHistoryBars?: number;  // 标的进入回测所需最少历史根数 (默认 252)
  /**
   * 对照基准（2026-12-02）。不传时按 510300 → broad_etf 顺序在 universe 内查找；
   * 都找不到就标记「无基准」，绝不再拿 universe[0] 冒充沪深300
   * （旧行为会让九腿组合的「沪深300」实际画成红利低波ETF）。
   */
  benchmark?: AShareInstrument;
  /**
   * 回测区间（2026-12-02）。只截取净值区间，**不截断 bars**——
   * 标量依赖 128 日慢线，bar 被截断会导致 minHistoryBars 不足、整段回测归零。
   */
  startDate?: string;
  endDate?: string;
  /**
   * 成交价口径（2026-12-16 对齐审计 v2）：
   *  - 'nextOpen'（默认）：信号在再平衡日收盘算出，次一交易日开盘价成交（open 缺失 = 停牌冻结，不回退收盘价）；
   *  - 'close'：旧口径——信号日收盘价直接成交（仅用于对照/兼容，不推荐）。
   */
  executionPrice?: 'nextOpen' | 'close';
  /** 股票单笔最低佣金（元），默认取 settings.minCommissionStock（缺省 5） */
  minCommissionStock?: number;
  /** ETF 单笔最低佣金（元），默认取 settings.minCommissionEtf（缺省 0.30） */
  minCommissionEtf?: number;
  /**
   * hfq 价格尺度归一（2026-12-16 从审计 v2 迁入，默认开启）：
   * parquet bars 是后复权价（福耀 5278 vs 市价 56.7），若直接在 hfq 价上套「100 股整手」，
   * 1 手福耀 = 52.8 万元 > 25% 单腿上限 → 建模期内恒买不到。归一 = 把 bars 的 OHLC/均线/ATR
   * 在内存里乘以 s = 最新市价 / 末根 hfq 收盘（收益率/EwmAC/波动/IDM 不变，仅让价格回到市价尺度）。
   * 已归一化（currentPrice === 末根收盘）时为恒等变换；不修改磁盘数据。
   */
  normalizePriceScale?: boolean;
}

const TRADING_DAYS = 250;
const RISK_FREE = 0.022; // 无风险利率 2.2%

function std(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / arr.length);
}

function logReturns(closes: number[], window?: number): number[] {
  const slice = window ? closes.slice(-(window + 1)) : closes;
  const out: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const p = slice[i - 1];
    const c = slice[i];
    if (p > 0 && c > 0) out.push(Math.log(c / p));
  }
  return out;
}

/**
 * 构建某个交易日 t（union 索引 idx）的单标的"历史快照"：
 * - bars = 截至该日的所有真实日线（供 EWMAC / MA250 / 相关性计算）
 * - currentPrice / preClose / changePct 取真实收盘价
 * - annualizedVol / dailyATR 用截至该日的 trailing 窗口计算
 * - 估值字段留空 -> 估值战术偏置在回测中保持中性（无未来基本面数据，避免前视偏差）
 */
function buildSnapshot(inst: AShareInstrument, prefix: AShareInstrument['bars']): AShareInstrument {
  const last = prefix[prefix.length - 1];
  const prev = prefix.length >= 2 ? prefix[prefix.length - 2] : last;
  const closes = prefix.map(b => b.close);
  const annVol = computeRealizedAnnualVol(closes, REALIZED_VOL_WINDOW);
  const atrWindow = prefix.slice(-20).map(b => b.atr20 ?? (b.high - b.low));
  const atr = atrWindow.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) / Math.max(1, atrWindow.length);

  return {
    ...inst,
    bars: prefix,
    currentPrice: last.close,
    preClose: prev.close,
    changePct: prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0,
    annualizedVol: Math.max(VOL_MIN_FLOOR, annVol),
    dailyATR: Math.max(0.001, atr),
    // 强制清空派生/前视字段（2026-12-17）：快照必须只用截至当日的 prefix bars 重算标量。
    // 若透传服务端下发的 signals（用最新全历史算的），回测每个历史再平衡日都会偷看未来标量。
    signals: undefined,
    syntheticBars: false,
    historicalValuation: undefined,
    peTTM: undefined,
    pb: undefined,
    pePercentile: undefined,
    pbPercentile: undefined,
    // 透传真实基本面质量属性
    roe: inst.roe,
    netProfitGrowthYoy: inst.netProfitGrowthYoy,
    revenueGrowthYoy: inst.revenueGrowthYoy,
    fundamentalQualityScore: inst.fundamentalQualityScore,
    valueTrapRisk: inst.valueTrapRisk,
  };
}

function computeMetrics(equity: number[]): StrategyMetrics {
  if (equity.length < 2) {
    return { totalReturnPct: 0, cagrPct: 0, annVolPct: 0, sharpe: 0, sortino: 0, maxDrawdownPct: 0, calmar: 0, finalEquity: 1 };
  }
  const start = equity[0];
  const end = equity[equity.length - 1];
  const totalReturnPct = (end / start - 1) * 100;
  const n = equity.length - 1;
  const daily = [];
  for (let i = 1; i < equity.length; i++) daily.push(equity[i] / equity[i - 1] - 1);
  const meanDaily = daily.reduce((a, b) => a + b, 0) / daily.length;
  const annVol = std(daily) * Math.sqrt(TRADING_DAYS);
  const cagr = Math.pow(end / start, TRADING_DAYS / n) - 1;

  // 回撤
  let peak = equity[0];
  let maxDD = 0;
  for (const e of equity) {
    if (e > peak) peak = e;
    const dd = (e - peak) / peak;
    if (dd < maxDD) maxDD = dd;
  }

  // 下行标准差：标准半方差 sqrt( Σ min(r,0)^2 / N )，分母用全部样本数 N。
  // 旧实现取「负收益子集的 std」：等幅下跌时该子集 std=0 → Sortino=0，完全失真。
  const downsideSq = daily.reduce((a, r) => a + Math.min(0, r) ** 2, 0);
  const downStd = daily.length > 0 ? Math.sqrt(downsideSq / daily.length) * Math.sqrt(TRADING_DAYS) : 0;

  const annRetPct = cagr * 100;
  const sharpe = annVol > 0 ? (annRetPct - RISK_FREE * 100) / (annVol * 100) : 0;
  const sortino = downStd > 0 ? (annRetPct - RISK_FREE * 100) / (downStd * 100) : 0;
  const calmar = maxDD < 0 ? annRetPct / (Math.abs(maxDD) * 100) : 0;

  return {
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    cagrPct: Number((cagr * 100).toFixed(2)),
    annVolPct: Number((annVol * 100).toFixed(2)),
    sharpe: Number(sharpe.toFixed(2)),
    sortino: Number(sortino.toFixed(2)),
    maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
    calmar: Number(calmar.toFixed(2)),
    finalEquity: Number(end.toFixed(4)),
  };
}

interface ImpactResult { protBps: number; unprotBps: number; }

/**
 * 平方根市场冲击模型 + 危机价差走阔：
 * - baseSpread：危机时买卖价差走阔（常态 3bps / 极端 18bps / 流动性枯竭 90bps），对所有成交征收，
 *   使压力场景真实压低收益（如实反映 2020-03 式流动性事件）。
 * - 参与率冲击：未保护随 sqrt(participation) 上升；受保护（T+1 流动性保护，单日参与率封顶 advCapRatio）
 *   将冲击限制在低位。对流动性充裕的旗舰 ETF，参与率极小，故两者差距本就微小——这正是该机制的诚实结论。
 */
function impactBps(participation: number, advCapRatio: number, stressLevel: StressLevel): ImpactResult {
  const coeff = 45; // participation=1 时约 45 bps 的参与率冲击
  const baseSpread = stressLevel === 'LIQUIDITY_CRUNCH' ? 90 : stressLevel === 'EXTREME_STRESS' ? 18 : 3;
  const protPart = Math.min(Math.max(0, participation), advCapRatio);
  const unprotPart = Math.max(0, participation);
  const protBps = baseSpread + coeff * Math.sqrt(protPart);
  const unprotBps = baseSpread + coeff * Math.sqrt(unprotPart);
  return { protBps, unprotBps };
}

/**
 * hfq 价格尺度归一（2026-12-16 从 scripts/audit_etf7_v2.ts 迁入官方引擎）：
 * - s = 最新市价参考（currentPrice，其次 vwapPrice）/ 末根 hfq 收盘；
 * - 仅把价格尺度字段（OHLC / preClose / ma20 / ma60 / ma250 / atr20）乘以 s，收益率与所有比值指标不变；
 * - amount（元）**不做缩放**（parquet amount 是原始成交额，与真实市价匹配；只有 syntheticAmount
 *   （staging 晋升级 vol×hfqClose 构造值）才需要同乘 s 才能与成交量口径一致）；
 * - 返回新对象与新的 bars 数组，绝不修改入参/磁盘 parquet。
 */
function scaleBarsToMarketScale(inst: AShareInstrument): { inst: AShareInstrument; scaled: boolean } {
  const bars = inst?.bars;
  if (!Array.isArray(bars) || bars.length === 0) return { inst, scaled: false };
  const last = bars[bars.length - 1];
  if (!(Number(last.close) > 0)) return { inst, scaled: false };
  const candidates = [inst.currentPrice, (inst as any).vwapPrice]
    .filter((v: any) => typeof v === 'number' && Number.isFinite(v) && v > 0) as number[];
  if (!candidates.length) return { inst, scaled: false };
  const ref = candidates[0];
  const s = ref / last.close;
  if (!(s > 0) || !Number.isFinite(s) || Math.abs(s - 1) < 1e-4) return { inst, scaled: false };
  // 异常比值不归一（宁可保持原尺度，也不要静默把价格放大/缩小千倍）
  if (s < 1e-3 || s > 1e3) return { inst, scaled: false };

  const sc = (v: number, digits = 4): number => Number((v * s).toFixed(digits));
  const scaleAmount = inst.syntheticAmount === true;
  const scaledBars: AShareBar[] = bars.map((b) => {
    const nb: any = {
      ...b,
      open: sc(b.open),
      high: sc(b.high),
      low: sc(b.low),
      close: sc(b.close),
    };
    if (typeof b.preClose === 'number' && Number.isFinite(b.preClose)) nb.preClose = sc(b.preClose);
    if (scaleAmount && typeof b.amount === 'number' && Number.isFinite(b.amount)) nb.amount = Number((b.amount * s).toFixed(0));
    for (const k of ['ma20', 'ma60', 'ma250', 'atr20'] as const) {
      const v = (b as any)[k];
      if (typeof v === 'number' && Number.isFinite(v)) nb[k] = sc(v, 6);
    }
    return nb as AShareBar;
  });
  const scaledInst: AShareInstrument = {
    ...inst,
    bars: scaledBars,
    currentPrice: sc(inst.currentPrice ?? ref),
    preClose: typeof inst.preClose === 'number' ? sc(inst.preClose) : inst.preClose,
    dailyATR: typeof inst.dailyATR === 'number' && Number.isFinite(inst.dailyATR) ? sc(inst.dailyATR) : inst.dailyATR,
    ...(typeof (inst as any).vwapPrice === 'number' ? { vwapPrice: sc((inst as any).vwapPrice) } : {}),
  } as AShareInstrument;
  return { inst: scaledInst, scaled: true };
}

interface ExecBook {
  held: Map<string, number>;
  cash: number;
}

interface TradeCostEnv {
  settings: CarverSettings;
  stressLevel: StressLevel;
  advCapRatio: number;
  /** 本期费率政策（品种费率 + 分品种单笔最低佣金） */
  commissionPolicy: Pick<CarverSettings, 'etfCommissionRate' | 'stockCommissionRate' | 'minCommissionEtf' | 'minCommissionStock'>;
  protectedCost: boolean;
  advOf: (code: string) => number;
  onExecuted?: (code: string, turnover: number) => void;
}

/** 单笔成交成本：佣金（含分品种最低佣金：ETF/股票各自下限）+ 股票卖出印花税 + 平方根冲击成本 */
function tradeCost(inst: AShareInstrument, turnover: number, side: 'BUY' | 'SELL', env: TradeCostEnv): number {
  const commission = computeCommission(turnover, !!inst.isETF, env.commissionPolicy);
  const stamp = side === 'SELL' && !inst.stampDutyExempt ? turnover * env.settings.stockStampDuty : 0;
  const adv = env.advOf(inst.code) || 0;
  const participation = adv > 0 ? turnover / adv : 1;
  const { protBps, unprotBps } = impactBps(participation, env.advCapRatio, env.stressLevel);
  const bps = env.protectedCost ? protBps : unprotBps;
  return commission + stamp + (turnover * bps) / 10000;
}

/**
 * 在给定成交价表上执行一组目标股数（2026-12-16 迁移 v2 执行层）：
 *  - 先卖后买：卖出回收现金（扣实际费用/冲击成本）计入可用现金；
 *  - 现金闸门：若买入总需求（成交额 + 全部费用）> 现金 → 仅等比缩减待买腿（100 股向下取整），
 *    60 次二分求最大可行缩放，保证成交后 cash ≥ 0 且 invested/nav ≤ 1；
 *  - pxByCode 缺失价格的腿不成交（由调用方按停牌冻结处理），原样返回 suspended 列表。
 */
function executeBookAtPrices(
  book: ExecBook,
  targets: Map<string, number>,
  pxByCode: Map<string, number>,
  instByCode: Map<string, AShareInstrument>,
  env: TradeCostEnv,
): { suspendedCodes: string[]; gateTriggered: boolean } {
  const sells: { code: string; inst: AShareInstrument; delta: number; px: number; turnover: number }[] = [];
  const buys: { code: string; inst: AShareInstrument; delta: number; px: number; turnover: number }[] = [];
  const suspendedCodes: string[] = [];
  for (const [code, tgt] of targets) {
    const cur = book.held.get(code) || 0;
    const delta = tgt - cur;
    if (delta === 0) continue;
    const px = pxByCode.get(code);
    if (!(typeof px === 'number' && px > 0)) {
      suspendedCodes.push(code);
      continue;
    }
    const inst = instByCode.get(code);
    if (!inst) continue;
    const turnover = Math.abs(delta) * px;
    (delta < 0 ? sells : buys).push({ code, inst, delta, px, turnover });
  }

  // 1) 先卖：释放现金
  for (const s of sells) {
    const cost = tradeCost(s.inst, s.turnover, 'SELL', env);
    book.cash += s.turnover - cost;
    env.onExecuted?.(s.code, s.turnover);
    book.held.set(s.code, (book.held.get(s.code) || 0) + s.delta);
  }

  // 2) 再买：不足则等比缩减待买腿（100 股向下取整）
  let gateTriggered = false;
  if (buys.length) {
    const build = (scale: number) =>
      buys.map((b) => {
        const d = Math.floor((b.delta * scale) / 100) * 100;
        return { ...b, delta: d, turnover: d * b.px };
      });
    const requiredAt = (scale: number) => {
      let req = 0;
      for (const b of build(scale)) {
        if (b.delta <= 0) continue;
        req += b.turnover + tradeCost(b.inst, b.turnover, 'BUY', env);
      }
      return req;
    };
    let plan = build(1);
    if (requiredAt(1) > book.cash + 1e-9) {
      gateTriggered = true;
      let lo = 0, hi = 1;
      for (let it = 0; it < 60; it++) {
        const mid = (lo + hi) / 2;
        if (requiredAt(mid) <= book.cash) lo = mid;
        else hi = mid;
      }
      plan = build(lo);
    }
    for (const b of plan) {
      if (b.delta <= 0) continue;
      const cost = tradeCost(b.inst, b.turnover, 'BUY', env);
      // 兜底：边界/浮点仍不足则跳过该腿买盘（绝不产生负现金）
      if (b.turnover + cost > book.cash + 1e-6) continue;
      book.cash -= b.turnover + cost;
      env.onExecuted?.(b.code, b.turnover);
      book.held.set(b.code, (book.held.get(b.code) || 0) + b.delta);
    }
  }
  return { suspendedCodes, gateTriggered };
}

/**
 * 合并「停牌冻结目标」与「新信号目标」（2026-12-17 显式化为纯函数便于单测）：
 * 同一腿新信号优先覆盖旧冻结目标 —— 停牌跨过下一个月度再平衡日时，复牌补单按最新目标执行，
 * 而不是恢复过期冻结值；未出现在新信号里的冻结腿保留原冻结目标。
 */
export function mergeFrozenWithPending(
  frozen: Map<string, number>,
  pending?: Map<string, number> | null,
): Map<string, number> {
  const merged = new Map<string, number>(frozen);
  pending?.forEach((v, k) => merged.set(k, v));
  return merged;
}

interface PendingExecution {
  carverTarget: Map<string, number>;
  ewTarget: Map<string, number>;
  /** 信号日收盘时算出的 5 日 ADV（供次日开盘执行使用，避免引入当日成交额的前视） */
  advs: Map<string, number>;
}

/**
 * 真实 parquet 数据的 walk-forward 回测（2026-12-16 对齐审计 v2 口径）：
 * 月度再平衡，复用 canver-quant 既有的 calculatePortfolio（波动率定仓 + IDM + 杠杆硬顶 + 缓冲带），
 * 对截至每个再平衡日的"历史快照"计算目标持仓：
 *  - 默认次日开盘价成交（executionPrice:'nextOpen'）；成交日无 bar（停牌）的腿跳过调仓并冻结持仓直到复牌；
 *  - 成交成本 = 佣金（含最低 5 元/笔）+ 卖出印花税 + 平方根冲击成本（保护/未保护两条）；
 *  - 执行层现金闸门：待买金额 + 实际费用超过可用现金 → 等比缩减待买腿（100 股向下取整），保证 cash ≥ 0、杠杆 ≤ 100%；
 *  - hfq 价格尺度在内存归一到市价尺度（normalizePriceScale 默认开），修复 100 股整手颗粒度。
 * 输出四组净值：卡弗(受流动性保护) / 卡弗(未保护) / 等权重月度再平衡 / 沪深300买入持有，以及各策略绩效指标。
 */
export function runRealBacktest(
  universe: AShareInstrument[],
  settings: CarverSettings,
  options: RunBacktestOptions = {}
): { series: BacktestDataPoint[]; metrics: BacktestMetrics; valuationTiltTriggers: number } {
  const advCapRatio = options.advCapRatio ?? 0.20;
  const stressLevel: StressLevel = options.stressLevel ?? 'EXTREME_STRESS';
  const minHist = options.minHistoryBars ?? 252;
  const executionMode: 'nextOpen' | 'close' = options.executionPrice === 'close' ? 'close' : 'nextOpen';
  const validFee = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const minCommissionStock = validFee(options.minCommissionStock)
    ? options.minCommissionStock
    : validFee(settings?.minCommissionStock)
      ? settings.minCommissionStock
      : 5;
  const minCommissionEtf = validFee(options.minCommissionEtf)
    ? options.minCommissionEtf
    : validFee(settings?.minCommissionEtf)
      ? settings.minCommissionEtf
      : 0.30;
  const normalizePrice = options.normalizePriceScale !== false;

  // 排除合成伪数据标的：其 bars 是前端生成的伪随机 K 线，不能参与回测结论
  const rawUniverse = (Array.isArray(universe) ? universe : []).filter(Boolean).filter((i) => !i.syntheticBars);
  const priceScaledCodes: string[] = [];
  const safeUniverse: AShareInstrument[] = normalizePrice
    ? rawUniverse.map((inst) => {
        const r = scaleBarsToMarketScale(inst);
        if (r.scaled) priceScaledCodes.push(inst.code);
        return r.inst;
      })
    : rawUniverse;

  const points: BacktestDataPoint[] = [];
  if (safeUniverse.length === 0) {
    return {
      series: points,
      metrics: emptyMetrics(stressLevel, advCapRatio, executionMode, minCommissionStock, minCommissionEtf, priceScaledCodes),
      valuationTiltTriggers: 0,
    };
  }

  // 1. 构建 union 交易日轴 + 每只标的在每个 union 日的可用 bars 数量（two-pointer）
  const dateSet = new Set<string>();
  for (const inst of safeUniverse) for (const b of inst.bars) dateSet.add(b.tradeDate);
  const unionDates = Array.from(dateSet).sort();

  const prefixLen: number[][] = []; // prefixLen[instIdx][unionIdx]
  safeUniverse.forEach((inst) => {
    const arr = new Array(unionDates.length).fill(0);
    let p = 0;
    const bars = inst.bars;
    for (let i = 0; i < unionDates.length; i++) {
      while (p < bars.length && bars[p].tradeDate <= unionDates[i]) p++;
      arr[i] = p;
    }
    prefixLen.push(arr);
  });

  // 2. 每只标的在 union 轴上"激活"的起始索引（达到 minHist 根历史）
  const activeFrom: number[] = safeUniverse.map((inst) => {
    const need = Math.min(minHist, inst.bars.length);
    if (need <= 0) return unionDates.length;
    const targetDate = inst.bars[need - 1].tradeDate;
    return unionDates.indexOf(targetDate);
  });
  // 渐进入池：从最早有足够历史的标的处开始回测，其余标的达到 minHist 后自动加入。
  // 旧实现取 max(activeFrom)，导致最晚上市的标的（如 513180 恒生科技）把回测起点整体拖后，
  // 早期标的（如 510300 自 2013 起）的历史被白白丢弃，样本期被无谓截断。
  //
  // 基准优先级（2026-12-02）：显式传入 → universe 内 510300 → universe 内宽基 → 无基准。
  // 旧实现末尾有 `|| safeUniverse[0]`，九腿这类不含宽基的组合会把「沪深300」静默画成第一只腿
  // （实测 2020 年显示 +8.67%、2022 年 +1.12%，实际是红利低波ETF），超额收益全盘失真。
  // 解析必须早于 startIdx：基准要覆盖整个回测期，两条曲线才可比。
  const csiInst =
    options.benchmark && !options.benchmark.syntheticBars && options.benchmark.bars?.length
      ? options.benchmark
      : safeUniverse.find((i) => i.code.startsWith('510300')) ??
        safeUniverse.find((i) => i.category === 'broad_etf') ??
        null;
  const csiFirstIdx = csiInst && csiInst.bars.length ? unionDates.findIndex((d) => d >= csiInst.bars[0].tradeDate) : -1;

  let startIdx = Math.max(0, Math.min(...activeFrom));
  // 基准约束：基准上市晚于策略腿时，回测起点对齐到基准首日。
  // 九腿组合 union 从 2007 起（神华），而 510300 自 2013 才有——不对齐就会出现
  // 「策略跑了 2008-2012 五年、基准一动没动」，基准收益被平坦期稀释。
  if (csiFirstIdx > startIdx) startIdx = csiFirstIdx;

  // 用户指定回测起点：只前移起点，不删历史（128 日慢线仍需前置数据）
  if (options.startDate) {
    const si = unionDates.findIndex((d) => d >= options.startDate!);
    if (si > startIdx) startIdx = si;
  }
  // 回测终点（不含）：找不到比 endDate 更晚的日期就跑到最后
  const endIdxRaw = options.endDate ? unionDates.findIndex((d) => d > options.endDate!) : -1;
  const endIdx = endIdxRaw > 0 ? endIdxRaw : unionDates.length;

  if (startIdx < 0 || startIdx >= endIdx - 1) {
    return {
      series: points,
      metrics: emptyMetrics(stressLevel, advCapRatio, executionMode, minCommissionStock, minCommissionEtf, priceScaledCodes),
      valuationTiltTriggers: 0,
    };
  }

  // 3. 初始资金与状态
  const totalCap = settings?.totalCapital || 1000000;
  // 估值历史（闸门④）：指数 pe/pb 月频回补 + 每日快照，用于 as-of 分位注入
  const valuationSeriesMap = loadValuationSeries();
  let valuationTiltTriggers = 0;
  const csiIdx = csiInst ? safeUniverse.indexOf(csiInst) : -1;
  // 渐进入池后 startIdx 可能早于基准标的自身的激活点，需避免下标为 -1
  const csiLen = csiIdx >= 0 ? prefixLen[csiIdx]?.[startIdx] ?? 0 : 0;
  // 基准在回测起点就必须有数据，否则起手价无意义 → 视为无基准
  const csiUsable = !!csiInst && csiInst.bars.length > 0 && csiInst.bars[0].tradeDate <= unionDates[startIdx];
  // 基准起手价必须落在回测起点当日——外部传入的 benchmark 不在 universe 里，
  // prefixLen 帮不上忙，只能用「<= 起点日的最后一根」自己找，否则会误取基准上市首日价。
  const csiStartPrice = csiUsable
    ? csiLen > 0
      ? csiInst!.bars[csiLen - 1]?.close || csiInst!.currentPrice || csiInst!.bars[0].close
      : (() => {
          const bars = csiInst!.bars;
          let hit = -1;
          for (let k = 0; k < bars.length; k++) {
            if (bars[k].tradeDate <= unionDates[startIdx]) hit = k;
            else break;
          }
          return hit >= 0 ? bars[hit].close : bars[0].close;
        })()
    : 0;

  const instByCode = new Map<string, AShareInstrument>();
  safeUniverse.forEach((i) => instByCode.set(i.code, i));

  // 持仓（股数）+ 现金（三套并行账本：卡弗受保护 / 卡弗未保护 / 等权）
  const bookProt: ExecBook = { held: new Map(), cash: totalCap };
  const bookUnprot: ExecBook = { held: new Map(), cash: totalCap };
  const bookEw: ExecBook = { held: new Map(), cash: totalCap };
  const heldCsi = csiUsable && csiStartPrice > 0 ? Math.floor((totalCap / csiStartPrice) / 100) * 100 : 0;
  const cashCsi = totalCap - heldCsi * csiStartPrice;

  // 累计规避滑点（货币 & 成交额）
  let savedCum = 0;
  let turnoverCum = 0;
  let rebalanceCount = 0;
  let suspendedSkips = 0;
  let frozenResumes = 0;
  let cashGateCount = 0;
  let minCash = Number.POSITIVE_INFINITY;
  let maxDailyLeverage = 0;
  let levExceedDays = 0;

  // 次日开盘调仓：信号日挂起计划 + 停牌腿冻结目标（复牌日按冻结目标恢复成交）
  let pending: PendingExecution | null = null;
  const frozenCarver = new Map<string, number>();
  const frozenEw = new Map<string, number>();

  const navOf = (cash: number, held: Map<string, number>, prices: Map<string, number>) => {
    let v = cash;
    held.forEach((sh, code) => { v += sh * (prices.get(code) || 0); });
    return v;
  };

  /** 某日开盘价表：仅包含当日有真实 bar（即未停牌）的腿；停牌腿缺失 → 触发冻结 */
  const openPricesForDay = (dayIdx: number): Map<string, number> => {
    const m = new Map<string, number>();
    const date = unionDates[dayIdx];
    for (let k = 0; k < safeUniverse.length; k++) {
      const len = prefixLen[k]?.[dayIdx] ?? 0;
      if (len <= 0) continue;
      const bar = safeUniverse[k].bars[len - 1];
      if (bar && bar.tradeDate === date && Number.isFinite(bar.open) && bar.open > 0) {
        m.set(safeUniverse[k].code, bar.open);
      }
    }
    return m;
  };

  /** 成交日之前（不含当日）的 5 日 ADV（元）——开盘执行时避免引入当日成交额前视 */
  const advsBeforeDay = (dayIdx: number): Map<string, number> => {
    const m = new Map<string, number>();
    const refIdx = dayIdx - 1;
    for (let k = 0; k < safeUniverse.length; k++) {
      const len = refIdx >= 0 ? prefixLen[k]?.[refIdx] ?? 0 : 0;
      if (len <= 0) { m.set(safeUniverse[k].code, 0); continue; }
      const recent = safeUniverse[k].bars.slice(Math.max(0, len - 5), len);
      const adv = recent.reduce(
        (a, b) => a + (Number(b.amount) > 0 ? Number(b.amount) : (b.turnover || 0) * 10000),
        0,
      ) / Math.max(1, recent.length);
      m.set(safeUniverse[k].code, adv);
    }
    return m;
  };

  const makeEnv = (
    protectedCost: boolean,
    advs: Map<string, number>,
    onExecuted?: (code: string, turnover: number) => void,
  ): TradeCostEnv => ({
    settings,
    stressLevel,
    advCapRatio,
    commissionPolicy: {
      etfCommissionRate: settings.etfCommissionRate,
      stockCommissionRate: settings.stockCommissionRate,
      minCommissionStock,
      minCommissionEtf,
    },
    protectedCost,
    advOf: (code: string) => advs.get(code) || 0,
    onExecuted,
  });

  // 运行期累计最高净值（用于 O(1) 增量计算回撤，避免每日全表扫描 O(N^2) 导致界面卡顿）
  let maxCarverPeak = 1.0;
  let maxCsiPeak = 1.0;

  // 基准收盘价独立推进：benchmark 可能由外部传入、不在 safeUniverse 里，
  // 不能复用 prices（那里只有参与交易的腿）。按交易日单指针前进，O(N)。
  let csiBarPtr = -1;
  const csiPriceAt = (date: string): number => {
    if (!csiUsable || !csiInst) return 0;
    const bars = csiInst.bars;
    while (csiBarPtr + 1 < bars.length && bars[csiBarPtr + 1].tradeDate <= date) csiBarPtr++;
    return csiBarPtr >= 0 ? bars[csiBarPtr].close : 0;
  };

  const applyRebalanceAtClose = (
    prices: Map<string, number>,
    advs: Map<string, number>,
    carverTarget: Map<string, number>,
    ewTarget: Map<string, number>,
  ) => {
    const r1 = executeBookAtPrices(bookProt, carverTarget, prices, instByCode, makeEnv(true, advs));
    if (r1.gateTriggered) cashGateCount++;
    const savedCb = (code: string, turnover: number) => {
      const adv = advs.get(code) || 0;
      const participation = adv > 0 ? turnover / adv : 1;
      const { protBps, unprotBps } = impactBps(participation, advCapRatio, stressLevel);
      savedCum += ((unprotBps - protBps) / 10000) * turnover;
      turnoverCum += turnover;
    };
    const r2 = executeBookAtPrices(bookUnprot, carverTarget, prices, instByCode, makeEnv(false, advs, savedCb));
    if (r2.gateTriggered) cashGateCount++;
    const r3 = executeBookAtPrices(bookEw, ewTarget, prices, instByCode, makeEnv(true, advs));
    if (r3.gateTriggered) cashGateCount++;
  };

  // 4. 主循环
  for (let i = startIdx; i < endIdx; i++) {
    const date = unionDates[i];
    const isFirst = i === startIdx;
    const isRebalance = isFirst || (new Date(date).getMonth() !== new Date(unionDates[i - 1]).getMonth());

    // 当日收盘价表 + 5日ADV（元）
    const prices = new Map<string, number>();
    const advMap = new Map<string, number>();
    safeUniverse.forEach((inst, k) => {
      const len = prefixLen[k][i];
      if (len > 0) {
        const bar = inst.bars[len - 1];
        prices.set(inst.code, bar.close);
        const recent = inst.bars.slice(Math.max(0, len - 5), len);
        // ADV 用真实成交额 (元)：优先 bar.amount，缺失才退回 turnover(万元)×10000。
        // 旧实现直接用合成并取整的 turnover×10000，早期小成交额样本会得到 0
        // → participation=1 → 恒定 45bps 冲击，使流动性保护结论失真。
        const adv = recent.reduce(
          (a, b) => a + (Number(b.amount) > 0 ? Number(b.amount) : (b.turnover || 0) * 10000),
          0,
        ) / Math.max(1, recent.length);
        advMap.set(inst.code, adv);
      }
    });

    // 1) 次日开盘执行：把上一信号日挂起的计划 + 停牌冻结腿，在今日开盘价上成交
    if (executionMode === 'nextOpen' && (pending || frozenCarver.size > 0 || frozenEw.size > 0)) {
      const opens = openPricesForDay(i);
      const advs = pending ? pending.advs : advsBeforeDay(i);

      // 合并「冻结目标」与「新信号目标」（新信号优先覆盖冻结目标；见 mergeFrozenWithPending）
      const mergedCarver = mergeFrozenWithPending(frozenCarver, pending?.carverTarget);
      const mergedEw = mergeFrozenWithPending(frozenEw, pending?.ewTarget);

      // 停牌判定：成交日没有有效开盘价（无当日 bar）→ 跳过该腿、冻结当前持仓
      const tradeableCarver = new Map<string, number>();
      const suspendedCarver: string[] = [];
      mergedCarver.forEach((tgt, code) => {
        const px = opens.get(code);
        if (typeof px === 'number' && px > 0) tradeableCarver.set(code, tgt);
        else suspendedCarver.push(code);
      });
      if (pending) {
        for (const code of pending.carverTarget.keys()) {
          if (suspendedCarver.includes(code)) suspendedSkips++;
        }
      }
      for (const code of frozenCarver.keys()) {
        if (tradeableCarver.has(code)) frozenResumes++;
      }
      // 更新冻结表：可成交的腿移除（本次按目标成交/已无需成交），停牌腿保留或写入新目标
      for (const code of [...frozenCarver.keys()]) {
        if (tradeableCarver.has(code)) frozenCarver.delete(code);
      }
      for (const code of suspendedCarver) frozenCarver.set(code, mergedCarver.get(code)!);

      const tradeableEw = new Map<string, number>();
      const suspendedEw: string[] = [];
      mergedEw.forEach((tgt, code) => {
        const px = opens.get(code);
        if (typeof px === 'number' && px > 0) tradeableEw.set(code, tgt);
        else suspendedEw.push(code);
      });
      for (const code of [...frozenEw.keys()]) {
        if (tradeableEw.has(code)) frozenEw.delete(code);
      }
      for (const code of suspendedEw) frozenEw.set(code, mergedEw.get(code)!);

      if (tradeableCarver.size) {
        const rProt = executeBookAtPrices(bookProt, tradeableCarver, opens, instByCode, makeEnv(true, advs));
        if (rProt.gateTriggered) cashGateCount++;
        const savedCb = (code: string, turnover: number) => {
          const adv = advs.get(code) || 0;
          const participation = adv > 0 ? turnover / adv : 1;
          const { protBps, unprotBps } = impactBps(participation, advCapRatio, stressLevel);
          savedCum += ((unprotBps - protBps) / 10000) * turnover;
          turnoverCum += turnover;
        };
        const rUnprot = executeBookAtPrices(bookUnprot, tradeableCarver, opens, instByCode, makeEnv(false, advs, savedCb));
        if (rUnprot.gateTriggered) cashGateCount++;
      }
      if (tradeableEw.size) {
        const rEw = executeBookAtPrices(bookEw, tradeableEw, opens, instByCode, makeEnv(true, advs));
        if (rEw.gateTriggered) cashGateCount++;
      }
      pending = null;
    }

    if (isRebalance) {
      rebalanceCount++;
      // 构建快照 universe（仅已激活标的）
      const snapshot: AShareInstrument[] = [];
      safeUniverse.forEach((inst, k) => {
        if (prefixLen[k][i] >= minHist) {
          const prefix = inst.bars.slice(0, prefixLen[k][i]);
          const snap = buildSnapshot(inst, prefix);
          snap.currentShares = bookProt.held.get(inst.code) || 0;
          snapshot.push(snap);
        }
      });

      // 闸门④：注入 as-of 估值分位（point-in-time，仅用再平衡日之前的数据，无未来函数）。
      // 宽基 ETF 映射指数（pe+pb 分位均真实才放行 hasValuation 闸门）；个股无历史 PE → 不给信号（诚实冷启动）。
      let tiltTriggeredThisRebalance = false;
      snapshot.forEach(snap => {
        const six = snap.code.split('.')[0];
        const key = snap.isETF !== false ? ETF_INDEX_MAP[six] : six;
        if (!key) return;
        const av = getAsOfValuation(valuationSeriesMap, key, date);
        if (av.pePercentile !== undefined) snap.pePercentile = av.pePercentile;
        if (av.pbPercentile !== undefined) snap.pbPercentile = av.pbPercentile;
        if (snap.isETF !== false) {
          // ETF：以映射指数的 as-of 值充当（自身无 PE/PB）
          snap.peTTM = av.pePercentile !== undefined && av.pe && av.pe > 0 ? av.pe : undefined;
          snap.pb = av.pbPercentile !== undefined && av.pb && av.pb > 0 ? av.pb : undefined;
        } else {
          // 个股：历史估值来自百度周频回补，as-of 值真实（亏损期 PE 缺失则该分位段自然缩短）
          snap.peTTM = av.pePercentile !== undefined && av.pe && av.pe > 0 ? av.pe : undefined;
          snap.pb = av.pbPercentile !== undefined && av.pb && av.pb > 0 ? av.pb : undefined;
        }
        if (
          settings.useERPTilt !== false &&
          snap.pePercentile != null && snap.pbPercentile != null &&
          (snap.category === 'broad_etf' || snap.category === 'stock_cn' || snap.category === 'sector_etf')
        ) {
          const comp = Math.round(snap.pePercentile * 0.55 + snap.pbPercentile * 0.45);
          if (comp < 40) tiltTriggeredThisRebalance = true; // EXTREME_LOW(<20) +3.0 / UNDERVALUED(<40) +1.5
        }
      });
      if (tiltTriggeredThisRebalance) valuationTiltTriggers++;

      // --- 卡弗策略目标持仓 ---
      // 复利修正（2026-11-18）：目标仓必须按【当前净值】定规模，而非固定初始资金。
      // 旧实现每次再平衡都用 settings.totalCapital（=初始 100 万）定仓 —— 持仓名义规模
      // 恒定，净值增长后敞口占比逐年衰减（poorlab11 实测：期末 ew=198x vs carver=3.9x，
      // 2026 窗口 carver 实际敞口仅 ~20-30%，年化波动 5.5% vs 目标 18%），而等权基准
      // 是按当前净值复利的 —— 同一张图里两条曲线口径不一致，A/B 对比全部失真。
      // 修正：按再平衡日的受保护账本净值（现金+持仓市值）定仓，与 UI 实盘「总资金」语义一致。
      const navBeforeTrade = bookProt.cash + navOf(0, bookProt.held, prices);
      const { positions } = calculatePortfolio(snapshot, { ...settings, totalCapital: navBeforeTrade });
      const targetCarver = new Map<string, number>();
      // 缓冲带（12% 死区）必须在回测中生效：落在死区内则维持当前持仓、不调仓。
      // 旧实现直接取 targetShares，导致每次再平衡都全量换仓，
      // 系统性放大换手与成本，且与 UI「建议执行股数」口径不一致。
      positions.forEach(p =>
        targetCarver.set(
          p.instrument.code,
          p.withinBuffer ? (p.currentShares || 0) : p.targetShares,
        ),
      );

      // --- 等权重目标持仓（仅在已激活标的中均分）---
      const nActive = snapshot.length;
      const ewNav = bookEw.cash + navOf(0, bookEw.held, prices); // 当前 ew 组合净值（现金 + 持仓市值）
      const ewTarget = new Map<string, number>();
      if (nActive > 0) {
        const weight = 1 / nActive;
        snapshot.forEach(inst => {
          const price = prices.get(inst.code) || inst.currentPrice;
          const targetCap = ewNav * weight;
          ewTarget.set(inst.code, Math.max(0, Math.floor((targetCap / price) / 100) * 100));
        });
      }

      if (executionMode === 'close') {
        // 收盘价口径（旧行为/对照）：当日收盘价直接成交（含执行层现金闸门）
        applyRebalanceAtClose(prices, advMap, targetCarver, ewTarget);
      } else if (i < endIdx - 1) {
        // 次日开盘成交：挂起目标，下一交易日开盘执行
        pending = { carverTarget: targetCarver, ewTarget, advs: advMap };
      }
    }

    // 5. 当日净值
    const navProt = navOf(bookProt.cash, bookProt.held, prices);
    // 每日硬约束遥测（2026-12-17 迁入 v2 断言口径）：现金 ≥ 0 且 持仓市值/净值 ≤ 100%
    if (bookProt.cash < minCash) minCash = bookProt.cash;
    if (navProt > 0) {
      const levProt = (navProt - bookProt.cash) / navProt;
      if (levProt > maxDailyLeverage) maxDailyLeverage = levProt;
      if (bookProt.cash < -1e-6 || levProt > 1 + 1e-9) levExceedDays++;
    } else if (bookProt.cash < -1e-6) {
      levExceedDays++;
    }
    const navUnprot = navOf(bookUnprot.cash, bookUnprot.held, prices);
    const navEw = navOf(bookEw.cash, bookEw.held, prices);
    const navCsi = cashCsi + heldCsi * (csiPriceAt(date) || csiStartPrice || 0);

    const eqProt = navProt / totalCap;
    const eqUnprot = navUnprot / totalCap;
    const eqEw = navEw / totalCap;
    const eqCsi = navCsi / totalCap;

    // 回撤（基于截至今日的峰值，O(1) 增量更新）
    if (eqProt > maxCarverPeak) maxCarverPeak = eqProt;
    if (eqCsi > maxCsiPeak) maxCsiPeak = eqCsi;
    const carverPeak = maxCarverPeak;
    const csiPeak = maxCsiPeak;

    points.push({
      date,
      carverStrategyEquity: Number(eqProt.toFixed(4)),
      carverUnprotectedEquity: Number(eqUnprot.toFixed(4)),
      equalWeightEquity: Number(eqEw.toFixed(4)),
      csi300Equity: Number(eqCsi.toFixed(4)),
      carverDrawdown: Number(((eqProt - carverPeak) / carverPeak * 100).toFixed(2)),
      csi300Drawdown: Number(((eqCsi - csiPeak) / csiPeak * 100).toFixed(2)),
      slippageSavedBps: Number((turnoverCum > 0 ? (savedCum / turnoverCum * 10000) : 0).toFixed(1)),
    });
  }

  const equitySeries = (key: keyof BacktestDataPoint) => points.map(p => p[key] as number);
  const metrics: BacktestMetrics = {
    carver: computeMetrics(equitySeries('carverStrategyEquity')),
    equalWeight: computeMetrics(equitySeries('equalWeightEquity')),
    csi300: computeMetrics(equitySeries('csi300Equity')),
    benchmarkName: csiUsable ? csiInst!.name || csiInst!.code : '无基准',
    benchmarkAvailable: csiUsable,
    startDate: points[0]?.date || '',
    endDate: points[points.length - 1]?.date || '',
    rebalanceCount,
    stressLevel,
    advCapRatio,
    executionMode,
    minCommissionStock,
    minCommissionEtf,
    suspendedSkips,
    frozenResumes,
    cashGateCount,
    priceScaledCodes,
    minCash: Number.isFinite(minCash) ? Number(minCash.toFixed(2)) : totalCap,
    maxDailyLeveragePct: Number((maxDailyLeverage * 100).toFixed(2)),
    levExceedDays,
  };

  return { series: points, metrics, valuationTiltTriggers };
}

function emptyMetrics(
  stressLevel: string,
  advCapRatio: number,
  executionMode: 'nextOpen' | 'close' = 'nextOpen',
  minCommissionStock = 5,
  minCommissionEtf = 0.30,
  priceScaledCodes: string[] = [],
): BacktestMetrics {
  const z: StrategyMetrics = { totalReturnPct: 0, cagrPct: 0, annVolPct: 0, sharpe: 0, sortino: 0, maxDrawdownPct: 0, calmar: 0, finalEquity: 1 };
  return {
    carver: z,
    equalWeight: z,
    csi300: z,
    startDate: '',
    endDate: '',
    rebalanceCount: 0,
    stressLevel,
    advCapRatio,
    benchmarkName: '无基准',
    benchmarkAvailable: false,
    executionMode,
    minCommissionStock,
    minCommissionEtf,
    suspendedSkips: 0,
    frozenResumes: 0,
    cashGateCount: 0,
    priceScaledCodes,
    minCash: 0,
    maxDailyLeveragePct: 0,
    levExceedDays: 0,
  };
}
