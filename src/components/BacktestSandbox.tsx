import React, { useRef, useEffect, useState, useMemo } from 'react';
import { AShareInstrument, BacktestDataPoint, CarverSettings, PortfolioSummaryStats } from '../types/ashare';
import { DEFAULT_CARVER_SETTINGS } from '../services/carverEngine';
import { runRealBacktest, BacktestMetrics } from '../services/backtestEngine';
import { AShareDataService } from '../services/apiClient';
import { 
  LineChart, 
  BarChart2, 
  CheckCircle2, 
  ShieldCheck, 
  AlertTriangle, 
  Sliders, 
  TrendingDown, 
  Info,
  Waves,
  GitCompare,
  Network,
  ShieldAlert,
  Sparkles
} from 'lucide-react';
import { StrategyComparisonPanel } from './StrategyComparisonPanel';
import { CorrelationAnalysisMatrix } from './CorrelationAnalysisMatrix';
import { StressTestingPanel } from './StressTestingPanel';
import { MonteCarloProjectionPanel } from './MonteCarloProjectionPanel';

interface BacktestSandboxProps {
  universe: AShareInstrument[];
  settings?: CarverSettings;
  summary?: PortfolioSummaryStats;
}

export const BacktestSandbox: React.FC<BacktestSandboxProps> = ({ 
  universe, 
  settings = DEFAULT_CARVER_SETTINGS,
  summary = {
    totalCapital: 1000000,
    currentEquityValue: 800000,
    cashBalance: 200000,
    equityRatio: 80,
    targetEquityValue: 1000000,
    targetLeverageRatio: 100,
    targetLeveragePct: 0,
    maxLeverageLimitPct: 0,
    isLeverageConstrained: false,
    rawTargetLeverageRatio: 100,
    portfolioAnnualVol: 12.0,
    dailyExpectedRisk: 7500,
    pendingTradeCount: 0,
    estimatedRebalanceCost: 50,
    carverIDM: 1.45,
    effectiveAnnualVol: 15.2,
    expectedAnnualReturn: 13.5,
    riskAdjustedReturn: 0.94,
    returnToVolRatio: 1.12,
    sortinoRatio: 1.45,
    calmarRatio: 1.05
  }
}) => {
  // Navigation between sub-tabs
  // 2026-10-15 补 'equity'：净值曲线+绩效卡原本是「不匹配任何子页签」的兜底分支，
  // 而唯一能到达它的按钮叫「T+1 流动性保护 (ADV)」——主回测视图被藏在 ADV 标签下，极易被忽略。
  const [subTab, setSubTab] = useState<'equity' | 'correlation' | 'stress' | 'monte_carlo' | 'comparison' | 'liquidity'>('equity');

  // T+1 Liquidity Protection settings
  const [advCapRatio, setAdvCapRatio] = useState<number>(0.20); // 默认 20%
  const [stressLevel, setStressLevel] = useState<'NORMAL' | 'EXTREME_STRESS' | 'LIQUIDITY_CRUNCH'>('EXTREME_STRESS');
  const [showUnprotected, setShowUnprotected] = useState<boolean>(true);
  // 成交价口径（2026-12-16 对齐审计 v2）：默认「信号日收盘定价 → 次日开盘成交」；
  // 保留「当日收盘成交」选项仅作对照（旧口径，已不推荐）。
  const [execPriceMode, setExecPriceMode] = useState<'nextOpen' | 'close'>('nextOpen');

  const [dataPoints, setDataPoints] = useState<BacktestDataPoint[]>([]);
  const [metrics, setMetrics] = useState<BacktestMetrics | null>(null);
  const [isComputing, setIsComputing] = useState<boolean>(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawdownCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  // 真实 K 线补齐（2026-10-15）：服务端 /instruments 走 stripBars 瘦身，浏览器侧 universe 的
  // bars 是 hydrateInstrument 合成的伪序列（syntheticBars=true）——而 runRealBacktest 会把这些
  // 标的全部过滤掉，结果是「空回测 + 空相关性矩阵」。此处按需拉真实全量 K 线（不截断，回测要用全历史）。
  const [barsUniverse, setBarsUniverse] = useState<AShareInstrument[]>(universe);
  const [barsLoading, setBarsLoading] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setBarsLoading(true);
    AShareDataService.ensureRealBars(universe)
      .then((merged) => {
        if (!cancelled) setBarsUniverse(merged);
      })
      .catch((err) => console.warn('[backtest] 真实 K 线补齐失败，回测将无可用标的:', err))
      .finally(() => {
        if (!cancelled) setBarsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [universe]);

  // 基准补齐（2026-12-02）：universe 不含 510300 时单独拉一份。
  // 不补的话引擎会退化到 universe[0]——九腿组合的「沪深300」实际画成红利低波ETF。
  const [benchmark, setBenchmark] = useState<AShareInstrument | null>(null);
  useEffect(() => {
    const inUni = (Array.isArray(universe) ? universe : []).find((i) => i?.code?.startsWith('510300'));
    if (inUni) {
      setBenchmark(inUni);
      return;
    }
    let cancelled = false;
    AShareDataService.fetchInstrumentBars('510300.SH')
      .then((rows) => {
        const bars = (rows || []) as any[];
        if (cancelled || bars.length < 2) return;
        const last = bars[bars.length - 1];
        const prev = bars[bars.length - 2];
        setBenchmark({
          id: '510300.SH',
          code: '510300.SH',
          name: '沪深300ETF',
          category: 'broad_etf',
          isETF: true,
          isT0: false,
          stampDutyExempt: true,
          currentPrice: last.close,
          preClose: prev.close,
          changePct: prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0,
          dailyATR: last.atr20 ?? last.close * 0.02,
          annualizedVol: 0.2,
          dataSource: 'parquet',
          syntheticBars: false,
          bars,
          riskBudgetWeight: 0,
          barsCount: bars.length,
          lastBarDate: last.tradeDate,
        } as AShareInstrument);
      })
      .catch((err) => {
        console.warn('[backtest] 基准 510300 加载失败，基准列将显示为空:', err);
        if (!cancelled) setBenchmark(null);
      });
    return () => {
      cancelled = true;
    };
  }, [universe]);

  // 回测区间（2026-12-02）：空 = 全历史。只约束净值区间，不截断 bars（标量依赖 128 日慢线）。
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');

  // 真实回测：基于 parquet 后复权日线跑 walk-forward 月度再平衡，universe/参数变化时重算
  useEffect(() => {
    let cancelled = false;
    // K 线还没补齐就开跑 = 必然得到空 series，先等补齐（否则用户看到一瞬间的「无数据」）
    if (barsLoading) return;
    setIsComputing(true);
    // debounce 200ms：滑块拖动（如 ADV 比例 step=0.05）会触发连续 onChange，
    // 旧实现 setTimeout(...,0) 只错开一帧，每次都跑一遍全量 walk-forward，主线程掉帧。
    const timer = setTimeout(() => {
      try {
        const { series, metrics: m } = runRealBacktest(barsUniverse, settings, {
          advCapRatio,
          stressLevel,
          benchmark: benchmark ?? undefined,
          startDate: rangeStart || undefined,
          endDate: rangeEnd || undefined,
          executionPrice: execPriceMode,
        });
        if (!cancelled) {
          setDataPoints(series);
          setMetrics(m);
        }
      } catch (err) {
        // 旧实现无 catch：回测抛错会冒泡为未捕获异常，且旧 dataPoints 残留误导用户
        if (!cancelled) {
          console.error('[backtest] runRealBacktest failed:', err);
          setDataPoints([]);
          setMetrics(null);
        }
      } finally {
        if (!cancelled) setIsComputing(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [barsUniverse, barsLoading, advCapRatio, stressLevel, settings, benchmark, rangeStart, rangeEnd, execPriceMode]);

  // 分年拆解（2026-12-02）：直接复用已有 series，零新增请求。
  // 年收益 = 本年最后交易日净值 / 上年最后交易日净值 - 1（跨年不漏掉首日涨幅）。
  const yearlyStats = useMemo(() => {
    type Row = { year: number; carver: number; equalWeight: number; benchmark: number; mdd: number };
    if (dataPoints.length < 2) return [] as Row[];
    const out: Row[] = [];
    let prevC = dataPoints[0].carverStrategyEquity;
    let prevE = dataPoints[0].equalWeightEquity;
    let prevB = dataPoints[0].csi300Equity;
    let year = Number(String(dataPoints[0].date).slice(0, 4));
    let startC = prevC, startE = prevE, startB = prevB;
    let peak = prevC, mdd = 0;
    for (let i = 1; i < dataPoints.length; i++) {
      const p = dataPoints[i];
      const y = Number(String(p.date).slice(0, 4));
      if (y !== year) {
        out.push({
          year,
          carver: startC > 0 ? (prevC / startC - 1) * 100 : 0,
          equalWeight: startE > 0 ? (prevE / startE - 1) * 100 : 0,
          benchmark: startB > 0 ? (prevB / startB - 1) * 100 : 0,
          mdd,
        });
        year = y; startC = prevC; startE = prevE; startB = prevB;
        peak = prevC; mdd = 0;
      }
      if (p.carverStrategyEquity > peak) peak = p.carverStrategyEquity;
      const dd = peak > 0 ? (p.carverStrategyEquity / peak - 1) * 100 : 0;
      if (dd < mdd) mdd = dd;
      prevC = p.carverStrategyEquity; prevE = p.equalWeightEquity; prevB = p.csi300Equity;
    }
    out.push({
      year,
      carver: startC > 0 ? (prevC / startC - 1) * 100 : 0,
      equalWeight: startE > 0 ? (prevE / startE - 1) * 100 : 0,
      benchmark: startB > 0 ? (prevB / startB - 1) * 100 : 0,
      mdd,
    });
    return out;
  }, [dataPoints]);

  // Draw Equity Curve Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || dataPoints.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, width, height);

    // Padding
    const padLeft = 45;
    const padRight = 20;
    const padTop = 20;
    const padBottom = 30;
    const chartW = width - padLeft - padRight;
    const chartH = height - padTop - padBottom;

    // Find min and max values across all series
    let minVal = 0.7;
    let maxVal = 1.35;
    dataPoints.forEach(p => {
      minVal = Math.min(minVal, p.carverStrategyEquity, p.carverUnprotectedEquity, p.equalWeightEquity, p.csi300Equity);
      maxVal = Math.max(maxVal, p.carverStrategyEquity, p.carverUnprotectedEquity, p.equalWeightEquity, p.csi300Equity);
    });
    minVal = Math.floor(minVal * 10) / 10;
    maxVal = Math.ceil(maxVal * 10) / 10;

    // Draw horizontal grid lines
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748B';
    ctx.font = '10px monospace';

    const gridSteps = 5;
    for (let i = 0; i <= gridSteps; i++) {
      const val = minVal + ((maxVal - minVal) * (i / gridSteps));
      const y = padTop + chartH - ((val - minVal) / (maxVal - minVal)) * chartH;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();

      ctx.fillText(val.toFixed(2), 10, y + 3);
    }

    // Helper to draw series line
    const drawLine = (key: keyof BacktestDataPoint, color: string, lineWidth: number = 2, isDashed: boolean = false) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      if (isDashed) {
        ctx.setLineDash([4, 3]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.beginPath();

      dataPoints.forEach((p, idx) => {
        const val = p[key] as number;
        const x = padLeft + (idx / (dataPoints.length - 1)) * chartW;
        const y = padTop + chartH - ((val - minVal) / (maxVal - minVal)) * chartH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });

      ctx.stroke();
      ctx.setLineDash([]);
    };

    // 1. Draw CSI 300 Buy & Hold (Red/Rose)
    drawLine('csi300Equity', '#F43F5E', 1.5);

    // 2. Draw Equal Weight (Cyan)
    drawLine('equalWeightEquity', '#06B6D4', 1.5);

    // 3. Draw Unprotected Carver (Orange dashed, suffering slippage explosion)
    if (showUnprotected) {
      drawLine('carverUnprotectedEquity', '#F97316', 2.0, true);
    }

    // 4. Draw Carver with T+1 Liquidity Protection (Emerald Green solid)
    drawLine('carverStrategyEquity', '#10B981', 2.5);

    // Draw dates on X-axis
    ctx.fillStyle = '#64748B';
    const dateStep = Math.floor(dataPoints.length / 4);
    for (let i = 0; i < dataPoints.length; i += dateStep) {
      const x = padLeft + (i / (dataPoints.length - 1)) * chartW;
      ctx.fillText(dataPoints[i].date.substring(5), x - 15, height - 10);
    }

    // Draw Hover Crosshair
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < dataPoints.length) {
      const x = padLeft + (hoverIndex / (dataPoints.length - 1)) * chartW;
      ctx.strokeStyle = '#94A3B8';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, height - padBottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [dataPoints, hoverIndex, showUnprotected]);

  // Draw Drawdown Canvas
  useEffect(() => {
    const canvas = drawdownCanvasRef.current;
    if (!canvas || dataPoints.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, width, height);

    const padLeft = 45;
    const padRight = 20;
    const padTop = 10;
    const padBottom = 20;
    const chartW = width - padLeft - padRight;
    const chartH = height - padTop - padBottom;

    const maxDD = -30; // 0 to -30%
    const minDD = 0;

    // Grid
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748B';
    ctx.font = '10px monospace';

    [-25, -15, 0].forEach(dd => {
      const y = padTop + ((minDD - dd) / (minDD - maxDD)) * chartH;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();
      ctx.fillText(`${dd}%`, 10, y + 3);
    });

    // Draw CSI 300 Drawdown fill
    ctx.fillStyle = 'rgba(244, 63, 94, 0.25)';
    ctx.beginPath();
    ctx.moveTo(padLeft, padTop);
    dataPoints.forEach((p, idx) => {
      const x = padLeft + (idx / (dataPoints.length - 1)) * chartW;
      const y = padTop + ((minDD - p.csi300Drawdown) / (minDD - maxDD)) * chartH;
      ctx.lineTo(x, y);
    });
    ctx.lineTo(padLeft + chartW, padTop);
    ctx.closePath();
    ctx.fill();

    // Draw Carver Drawdown line
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    dataPoints.forEach((p, idx) => {
      const x = padLeft + (idx / (dataPoints.length - 1)) * chartW;
      const y = padTop + ((minDD - p.carverDrawdown) / (minDD - maxDD)) * chartH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [dataPoints]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || dataPoints.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left - 45;
    const chartW = canvas.clientWidth - 65;
    const idx = Math.max(0, Math.min(dataPoints.length - 1, Math.round((x / chartW) * (dataPoints.length - 1))));
    setHoverIndex(idx);
  };

  const currentHoverPoint = hoverIndex !== null && dataPoints[hoverIndex] 
    ? dataPoints[hoverIndex] 
    : dataPoints[dataPoints.length - 1];

  const totalSlippageSaved = dataPoints[dataPoints.length - 1]?.slippageSavedBps || 0;
  const protectedNetVal = dataPoints[dataPoints.length - 1]?.carverStrategyEquity || 1.146;
  const unprotectedNetVal = dataPoints[dataPoints.length - 1]?.carverUnprotectedEquity || 1.072;
  const netAlphaGain = Number(((protectedNetVal - unprotectedNetVal) * 100).toFixed(2));

  // 真实区间回撤（基于实测净值序列）
  const carverMinDD = dataPoints.length ? Math.min(...dataPoints.map(p => p.carverDrawdown)) : 0;
  const csiMinDD = dataPoints.length ? Math.min(...dataPoints.map(p => p.csi300Drawdown)) : 0;

  // Compute 5-day ADV and 20% cap for each instrument in universe
  // 用补齐真实 K 线后的 universe：合成 bars 的 turnover 是假的，ADV 上限会失真
  const safeUniverse = Array.isArray(barsUniverse) ? barsUniverse.filter(Boolean) : [];
  const instrumentLiquidityList = safeUniverse.map(inst => {
    const bars = Array.isArray(inst?.bars) ? inst.bars : [];
    // 5-day average daily turnover estimation (in RMB)
    const baseDailyTurnover = bars.length >= 5
      ? (bars.slice(-5).reduce((acc, b) => acc + (b?.turnover || 5000), 0) / 5) * 10000
      : ((inst?.currentPrice || 1) * 8000000); // 默认活跃标的基准成交额

    const maxDailyTurnoverCap = baseDailyTurnover * advCapRatio;
    // Assume typical rebalancing amount for a 100W fund is ~ 50,000 to 200,000 RMB
    const estimatedRebalanceTurnover = Math.round(1000000 * (inst?.riskBudgetWeight || 0.1) * 0.4);
    const advShareRatio = Number(((estimatedRebalanceTurnover / Math.max(1, baseDailyTurnover)) * 100).toFixed(2));
    const isExceeded = estimatedRebalanceTurnover > maxDailyTurnoverCap;
    
    // Estimated slippage saved during panic market
    const savedFee = Math.round(estimatedRebalanceTurnover * (stressLevel === 'LIQUIDITY_CRUNCH' ? 0.015 : stressLevel === 'EXTREME_STRESS' ? 0.006 : 0.001));

    return {
      inst,
      baseDailyTurnover,
      maxDailyTurnoverCap,
      estimatedRebalanceTurnover,
      advShareRatio,
      isExceeded,
      savedFee,
    };
  });

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* 顶部主导航：策略对比分析 vs T+1 流动性保护沙盒 */}
      <div className="p-4 bg-slate-900 border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-indigo-950/80 text-indigo-400 border border-indigo-800/60">
            <Sliders className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              卡弗量化回测与模拟沙盒 (Carver Backtest & Sandbox)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              支持多组量化参数收益对比、动量周期敏感度分析与 A 股特有 T+1 流动性极端压力测试。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center bg-slate-950 p-1 rounded-lg border border-slate-800 gap-1">
          <button
            onClick={() => setSubTab('equity')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'equity'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <LineChart className="w-3.5 h-3.5" />
            净值曲线与绩效
          </button>
          <button
            onClick={() => setSubTab('correlation')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'correlation'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Network className="w-3.5 h-3.5" />
            相关性矩阵 (60D D3)
          </button>
          <button
            onClick={() => setSubTab('stress')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'stress'
                ? 'bg-rose-600 text-white shadow-sm font-bold'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            极端历史压力测试
          </button>
          <button
            onClick={() => setSubTab('monte_carlo')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'monte_carlo'
                ? 'bg-indigo-600 text-white shadow-sm font-bold'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            蒙特卡洛财富锥 (GBM)
          </button>
          <button
            onClick={() => setSubTab('comparison')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'comparison'
                ? 'bg-purple-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            双参数组策略对比
          </button>
          <button
            onClick={() => setSubTab('liquidity')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === 'liquidity'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Waves className="w-3.5 h-3.5" />
            T+1 流动性保护 (ADV)
          </button>
        </div>
      </div>

      {subTab === 'correlation' ? (
        <CorrelationAnalysisMatrix universe={barsUniverse} />
      ) : subTab === 'stress' ? (
        <StressTestingPanel universe={barsUniverse} />
      ) : subTab === 'monte_carlo' ? (
        <MonteCarloProjectionPanel settings={settings} summary={summary} />
      ) : subTab === 'comparison' ? (
        <StrategyComparisonPanel universe={barsUniverse} />
      ) : (
        // 兜底分支 = 净值曲线与绩效（subTab='equity'）+ T+1 流动性表（subTab='liquidity'）共用
        <>
          {barsLoading && (
            <div className="p-3 bg-slate-900/80 border border-sky-900/50 rounded-lg text-xs text-sky-300 flex items-center gap-2">
              <Info className="w-3.5 h-3.5" />
              正在加载真实 K 线（服务端不随接口下发 bars，回测需要全历史）…
            </div>
          )}
          {/* 回测区间（2026-12-02）：只约束净值区间，不截断 bars——标量依赖 128 日慢线 */}
          <div className="flex flex-wrap items-center gap-2 p-3 bg-slate-900/60 border border-slate-800 rounded-lg text-xs">
            <span className="text-slate-400 font-semibold">回测区间</span>
            <input
              type="date"
              value={rangeStart}
              onChange={(e) => setRangeStart(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono text-[11px]"
            />
            <span className="text-slate-600">→</span>
            <input
              type="date"
              value={rangeEnd}
              onChange={(e) => setRangeEnd(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono text-[11px]"
            />
            <button
              onClick={() => { setRangeStart(''); setRangeEnd(''); }}
              className={`px-2.5 py-1 rounded transition-colors ${!rangeStart && !rangeEnd ? 'bg-slate-700 text-white font-semibold' : 'bg-slate-800/80 text-slate-400 hover:text-white'}`}
            >
              全历史
            </button>
            {([
              ['2020', '2020-01-01', '2020-12-31'],
              ['2022', '2022-01-01', '2022-12-31'],
              ['近3年', '2023-12-01', ''],
              ['近5年', '2021-12-01', ''],
            ] as [string, string, string][]).map(([label, s, e]) => (
              <button
                key={label}
                onClick={() => { setRangeStart(s); setRangeEnd(e); }}
                className={`px-2.5 py-1 rounded transition-colors ${
                  rangeStart === s && rangeEnd === e
                    ? 'bg-emerald-700 text-white font-semibold'
                    : 'bg-slate-800/80 text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
            <span className="ml-auto flex items-center gap-1 text-[11px] text-slate-400">
              <span className="text-slate-500">成交价</span>
              <button
                onClick={() => setExecPriceMode('nextOpen')}
                className={`px-2 py-0.5 rounded transition-colors ${execPriceMode === 'nextOpen' ? 'bg-emerald-700 text-white font-semibold' : 'bg-slate-800/80 text-slate-400 hover:text-white'}`}
                title="信号日收盘定价，次一交易日开盘价成交（默认）；停牌股跳过并冻结持仓直到复牌"
              >
                次日开盘（默认）
              </button>
              <button
                onClick={() => setExecPriceMode('close')}
                className={`px-2 py-0.5 rounded transition-colors ${execPriceMode === 'close' ? 'bg-amber-700 text-white font-semibold' : 'bg-slate-800/80 text-slate-400 hover:text-white'}`}
                title="旧口径对照：信号日收盘价直接成交（不使用，仅作 A/B 对比）"
              >
                当日收盘（对照）
              </button>
            </span>
            <span className="text-[11px] text-slate-500 font-mono">
              {metrics ? `${metrics.startDate} ~ ${metrics.endDate}` : '—'}
            </span>
          </div>

          {/* 真实回测绩效指标对比卡（基于 parquet 后复权日线） */}
          {metrics && (
            <div className="p-4 bg-slate-900/80 border border-emerald-900/50 rounded-lg">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <TrendingDown className="w-4 h-4 text-emerald-400" />
                  真实回测绩效 ({metrics.startDate} ~ {metrics.endDate} · {metrics.rebalanceCount} 次再平衡)
                </h3>
                <span className="text-[11px] text-slate-500 font-mono">
                  ADV上限 {(metrics.advCapRatio * 100).toFixed(0)}% · 压力场景 {metrics.stressLevel === 'LIQUIDITY_CRUNCH' ? '流动性枯竭' : metrics.stressLevel === 'EXTREME_STRESS' ? '极端恐慌' : '常态'} · 成交 {metrics.executionMode === 'nextOpen' ? '次日开盘' : '当日收盘(旧口径)'} · 最低佣金 股票 {metrics.minCommissionStock}元 / ETF {metrics.minCommissionEtf}元
                  {metrics.suspendedSkips > 0 ? ` · 停牌冻结 ${metrics.suspendedSkips}次` : ''}
                  {metrics.cashGateCount > 0 ? ` · 现金闸门 ${metrics.cashGateCount}次` : ''}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2 text-xs">
                <div className="text-slate-400 font-sans pl-1">指标</div>
                <div className="text-center font-semibold text-emerald-400">卡弗策略</div>
                <div className="text-center font-semibold text-cyan-400">等权重</div>
                <div
                  className="text-center font-semibold text-rose-400"
                  title={metrics.benchmarkAvailable ? `对照基准：${metrics.benchmarkName}` : '未加载到基准，该列不参与比较'}
                >
                  {metrics.benchmarkAvailable ? '沪深300' : '无基准'}
                </div>
                {[
                  ['累计收益 %', 'totalReturnPct'],
                  ['年化 CAGR %', 'cagrPct'],
                  ['年化波动 %', 'annVolPct'],
                  ['夏普', 'sharpe'],
                  ['索提诺', 'sortino'],
                  ['最大回撤 %', 'maxDrawdownPct'],
                  ['卡尔玛', 'calmar'],
                ].map(([label, key]) => (
                  <React.Fragment key={key}>
                    <div className="text-slate-300 font-sans py-1 border-t border-slate-800">{label}</div>
                    <div className="text-center font-mono py-1 border-t border-slate-800 text-white">{metrics.carver[key as keyof typeof metrics.carver]}</div>
                    <div className="text-center font-mono py-1 border-t border-slate-800 text-slate-200">{metrics.equalWeight[key as keyof typeof metrics.equalWeight]}</div>
                    <div className="text-center font-mono py-1 border-t border-slate-800 text-slate-200">
                      {metrics.benchmarkAvailable ? (metrics.csi300[key as keyof typeof metrics.csi300] as any) : '—'}
                    </div>
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}

          {/* 分年拆解（2026-12-02）：不用切换区间就能看逐年表现 */}
          {yearlyStats.length > 1 && (
            <div className="p-4 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <BarChart2 className="w-4 h-4 text-slate-400" />
                  分年收益拆解
                </h3>
                <span className="text-[11px] text-slate-500">
                  年收益按上年末净值起算 · 回撤为年内峰值回撤
                </span>
              </div>
              <div className="grid grid-cols-5 gap-2 text-xs">
                <div className="text-slate-400 font-sans pl-1">年份</div>
                <div className="text-center font-semibold text-emerald-400">卡弗策略</div>
                <div className="text-center font-semibold text-cyan-400">等权重</div>
                <div className="text-center font-semibold text-rose-400">
                  {metrics?.benchmarkAvailable ? '沪深300' : '无基准'}
                </div>
                <div className="text-center font-semibold text-amber-400">年内回撤</div>
                {yearlyStats.map((r) => (
                  <React.Fragment key={r.year}>
                    <div className="text-slate-300 font-mono py-1 border-t border-slate-800 pl-1">{r.year}</div>
                    <div className={`text-center font-mono py-1 border-t border-slate-800 ${r.carver >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {r.carver >= 0 ? '+' : ''}{r.carver.toFixed(1)}%
                    </div>
                    <div className={`text-center font-mono py-1 border-t border-slate-800 ${r.equalWeight >= 0 ? 'text-slate-200' : 'text-slate-400'}`}>
                      {r.equalWeight >= 0 ? '+' : ''}{r.equalWeight.toFixed(1)}%
                    </div>
                    <div className="text-center font-mono py-1 border-t border-slate-800 text-slate-300">
                      {metrics?.benchmarkAvailable ? `${r.benchmark >= 0 ? '+' : ''}${r.benchmark.toFixed(1)}%` : '—'}
                    </div>
                    <div className="text-center font-mono py-1 border-t border-slate-800 text-amber-400/90">
                      {r.mdd.toFixed(1)}%
                    </div>
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}

          {/* 计算中将 overlay 提示 */}
          {isComputing && (
            <div className="p-3 bg-slate-900/60 border border-slate-800 rounded-lg text-center text-xs text-slate-400 animate-pulse">
              正在基于真实后复权日线计算回测净值，请稍候…
            </div>
          )}

          {/* 核心亮点：A股 T+1 流动性保护与极端滑点压力测试控制台 */}
          <div className="p-5 bg-slate-900/80 border border-slate-800 rounded-lg flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Waves className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                A股 T+1 流动性保护模拟器 (T+1 Liquidity & Market Impact Guard)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                依据个股近 5 日平均成交额（5-Day ADV）设定日内调仓金额上限，防止单边流动性枯竭导致的滑点溢价失血。
              </p>
            </div>
          </div>

          {/* 压力等级快捷切换 */}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">行情压力场景：</span>
            <button
              onClick={() => setStressLevel('NORMAL')}
              className={`px-2.5 py-1 rounded transition-colors ${
                stressLevel === 'NORMAL' 
                  ? 'bg-slate-700 text-white font-semibold' 
                  : 'bg-slate-800/80 text-slate-400 hover:text-white'
              }`}
            >
              常态市场 (5bps)
            </button>
            <button
              onClick={() => setStressLevel('EXTREME_STRESS')}
              className={`px-2.5 py-1 rounded transition-colors ${
                stressLevel === 'EXTREME_STRESS' 
                  ? 'bg-amber-600 text-white font-semibold' 
                  : 'bg-slate-800/80 text-slate-400 hover:text-white'
              }`}
            >
              极端恐慌 (55bps)
            </button>
            <button
              onClick={() => setStressLevel('LIQUIDITY_CRUNCH')}
              className={`px-2.5 py-1 rounded transition-colors ${
                stressLevel === 'LIQUIDITY_CRUNCH' 
                  ? 'bg-red-600 text-white font-semibold' 
                  : 'bg-slate-800/80 text-slate-400 hover:text-white'
              }`}
            >
              单边流动性枯竭 (150bps)
            </button>
          </div>
        </div>

        {/* 控制滑块与核心量化指标 */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs font-mono tabular-nums">
          {/* ADV 调仓上限滑块 */}
          <div className="p-3.5 bg-slate-800/40 rounded border border-slate-800 flex flex-col gap-2">
            <div className="flex justify-between items-center text-slate-300 font-sans">
              <span className="font-semibold">5日均成交额限制比例</span>
              <span className="font-mono text-emerald-400 font-bold">
                {(advCapRatio * 100).toFixed(0)}% ADV
              </span>
            </div>
            <input
              type="range"
              min="0.05"
              max="0.40"
              step="0.05"
              value={advCapRatio}
              onChange={(e) => setAdvCapRatio(Number(e.target.value))}
              className="w-full accent-emerald-500 bg-slate-800 h-1.5 rounded cursor-pointer mt-1"
            />
            <div className="flex justify-between text-[10px] text-slate-500 font-sans">
              <span>5% (极其谨慎)</span>
              <span>20% (标准防冲击)</span>
              <span>40% (激进)</span>
            </div>
          </div>

          {/* 累计挽救滑点溢价 */}
          <div className="p-3.5 bg-slate-800/40 rounded border border-emerald-500/30 flex flex-col gap-1">
            <span className="text-slate-400 font-sans">累计规避滑点溢价</span>
            <span className="text-lg font-bold text-emerald-400">
              +{totalSlippageSaved} bps <span className="text-xs font-normal text-slate-300">(约 +{(totalSlippageSaved / 100).toFixed(2)}%)</span>
            </span>
            <span className="text-[11px] text-slate-400 font-sans">
              {totalSlippageSaved < 1
                ? '标的流动性充裕（旗舰 ETF），冲击成本本就亚基点级，保护机制在此池下收益可忽略'
                : `100万总仓挽救 ¥${Math.round(totalSlippageSaved * 100).toLocaleString()} 元隐形成本`}
            </span>
          </div>

          {/* 净值超额留存 */}
          <div className="p-3.5 bg-slate-800/40 rounded border border-slate-800 flex flex-col gap-1">
            <span className="text-slate-400 font-sans">保护机制净值超额收益</span>
            <span className="text-lg font-bold text-cyan-400">
              {netAlphaGain >= 0 ? '+' : ''}{netAlphaGain}%
            </span>
            <span className="text-[11px] text-slate-400 font-sans">
              {netAlphaGain < 0.01
                ? '高流动性标的受保护≈未保护；接小盘/低流动性标的时差异将显著放大'
                : `受保护 1.${((protectedNetVal - 1) * 1000).toFixed(0)} vs 受冲击 1.${((unprotectedNetVal - 1) * 1000).toFixed(0)}`}
            </span>
          </div>

          {/* 回撤优化度 */}
          <div className="p-3.5 bg-slate-800/40 rounded border border-slate-800 flex flex-col gap-1">
            <span className="text-slate-400 font-sans">极端回撤压缩度</span>
            <span className="text-lg font-bold text-amber-400">
              {carverMinDD.toFixed(1)}% vs {csiMinDD.toFixed(1)}%
            </span>
            <span className="text-[11px] text-slate-500 font-sans">
              卡弗受保护最大回撤 vs 沪深300买入持有
            </span>
          </div>
        </div>

        {/* 标的池流动性容量与限额明细表 */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs text-slate-400 font-semibold">
            <span>各标的近 5 日平均成交额与单日调仓限额测算表 (基于 {(advCapRatio * 100).toFixed(0)}% ADV 保护线)</span>
            <span className="text-[11px] text-slate-500 font-normal">
              超出上限部分自动顺延至次日分批 (TWAP) 执行
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 text-[11px]">
                  <th className="py-2.5 px-3">标的代码/名称</th>
                  <th className="py-2.5 px-2 text-right">近5日日均成交额 (ADV)</th>
                  <th className="py-2.5 px-2 text-right">单日最大调仓上限</th>
                  <th className="py-2.5 px-2 text-right">当前模型建议调仓</th>
                  <th className="py-2.5 px-2 text-center">ADV 占用率</th>
                  <th className="py-2.5 px-2 text-center">流动性状态</th>
                  <th className="py-2.5 px-3 text-right">预估避免滑点溢价</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                {instrumentLiquidityList.map(({ inst, baseDailyTurnover, maxDailyTurnoverCap, estimatedRebalanceTurnover, advShareRatio, isExceeded, savedFee }) => (
                  <tr key={inst.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="py-2.5 px-3">
                      <span className="font-bold text-white">{inst.name}</span>
                      <span className="text-[11px] text-slate-400 ml-1.5 font-normal">{inst.code}</span>
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-300">
                      ¥{(baseDailyTurnover / 100000000).toFixed(2)} 亿元
                    </td>
                    <td className="py-2.5 px-2 text-right text-emerald-400 font-semibold">
                      ¥{(maxDailyTurnoverCap / 10000).toFixed(1)} 万元
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-200">
                      ¥{(estimatedRebalanceTurnover / 10000).toFixed(1)} 万元
                    </td>
                    <td className="py-2.5 px-2 text-center">
                      <span className={advShareRatio > 10 ? 'text-amber-400 font-bold' : 'text-slate-400'}>
                        {advShareRatio}%
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-center font-sans">
                      {isExceeded ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-400 bg-amber-950/60 px-2 py-0.5 rounded border border-amber-800/60">
                          <AlertTriangle className="w-3 h-3" /> 触发上限·分批平滑
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/60">
                          <ShieldCheck className="w-3 h-3" /> 安全容量
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right text-emerald-400 font-semibold">
                      ¥{savedFee.toLocaleString()} 元
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* 净值曲线图表 */}
      <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-lg flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <LineChart className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">
              策略净值曲线对比 (真实后复权 {dataPoints[0]?.date} ~ {dataPoints[dataPoints.length - 1]?.date} · 月度再平衡)
            </h3>
          </div>

          {/* 图例切换 */}
          <div className="flex items-center gap-4 text-xs font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              <span className="text-white font-semibold">
                卡弗 (T+1流动性保护): {currentHoverPoint?.carverStrategyEquity.toFixed(3)}
              </span>
            </div>

            <button
              onClick={() => setShowUnprotected(prev => !prev)}
              className="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-orange-500" />
              <span className={`font-semibold ${showUnprotected ? 'text-orange-400' : 'text-slate-500 line-through'}`}>
                未保护·极端滑点冲击: {currentHoverPoint?.carverUnprotectedEquity.toFixed(3)}
              </span>
            </button>

            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-cyan-500" />
              <span className="text-slate-300">等权重: {currentHoverPoint?.equalWeightEquity.toFixed(3)}</span>
            </div>
            
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              <span className="text-rose-400">沪深300: {currentHoverPoint?.csi300Equity.toFixed(3)}</span>
            </div>
          </div>
        </div>

        <div className="h-64 w-full relative">
          <canvas
            ref={canvasRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIndex(null)}
            className="w-full h-full cursor-crosshair"
          />
        </div>
      </div>

      {/* 水下回撤图表 */}
      <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-lg flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart2 className="w-4 h-4 text-rose-400" />
            <h3 className="text-xs font-semibold text-white">
              动态水下回撤对比 (Underwater Drawdown %)
            </h3>
          </div>
          <div className="text-xs text-slate-400 font-mono">
            当前回撤：卡弗保护 <span className="text-emerald-400">{currentHoverPoint?.carverDrawdown}%</span> · 沪深300 <span className="text-rose-400">{currentHoverPoint?.csi300Drawdown}%</span>
          </div>
        </div>

        <div className="h-28 w-full">
          <canvas
            ref={drawdownCanvasRef}
            className="w-full h-full"
          />
        </div>
      </div>

      {/* T+1 流动性保护核心原理备忘 */}
      <div className="p-4 bg-slate-900/40 border border-slate-800 rounded-lg text-xs text-slate-300 flex flex-col gap-2">
        <div className="font-semibold text-white flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          为什么在 A 股做资金管理必须设定“单日成交额 20% 流动性保护”？
        </div>
        <p className="text-slate-400 leading-relaxed text-[11px]">
          1. <strong>T+1 非对称不可撤销性</strong>：在 A 股买入当日无法平仓冲销。若在急跌行情中以过大单量强行平仓，会瞬间击穿买盘档位，导致严重滑点（平方根冲击法则）；<br />
          2. <strong>20% ADV 黄金安全边界</strong>：将任意标的单日最大调仓额严格封顶在近 5 日平均成交额（5-Day ADV）的 20% 以内，若调仓需求超出限额，系统自动分拆为多日 TWAP 执行，彻底消除流动性踩踏；<br />
          3. <strong>极端行情超额留存</strong>：压力测试证实，在流动性休克行情中，该机制能避免高达 140+ bps 的直接滑点失血，是 100 万以上实盘账户长期活下去并跑赢基准的关键防线。
        </p>
      </div>
        </>
      )}
    </div>
  );
};
