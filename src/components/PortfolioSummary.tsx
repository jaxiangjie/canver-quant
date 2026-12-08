import React from 'react';
import { PortfolioSummaryStats, CarverSettings, PositionCalculation } from '../types/ashare';
import { ShieldAlert, TrendingUp, Wallet, Activity, CheckCircle2, AlertTriangle, Sparkles, Award } from 'lucide-react';
import { PortfolioRiskContributionChart } from './PortfolioRiskContributionChart';

interface PortfolioSummaryProps {
  summary: PortfolioSummaryStats;
  settings: CarverSettings;
  positions?: PositionCalculation[];
}

export const PortfolioSummary: React.FC<PortfolioSummaryProps> = ({ summary, settings, positions = [] }) => {
  const isVolBalanced = Math.abs(summary.portfolioAnnualVol - (settings.targetAnnualVol * 100)) <= 2.5;

  return (
    <div className="bg-[#0A0F1A] border-b border-slate-800/80">
    {/* 2026-12-08：宽度与 Header / 主内容统一到 1520 居中（此前是全宽 p-4，左边缘比主内容外凸 56px）。 */}
    <div className="max-w-[1520px] w-full mx-auto flex flex-col xl:flex-row gap-3 p-4 text-slate-300">
      {/* 左侧/主要区域：9项核心资产与风控 KPI 指标卡
          2026-12-08：一排放 9 张时每卡仅 ≈113px（脚注两个指标挤在一行）→ 改为
          宽屏(≥1400px) 五列两行（每卡 ≈211px）。第 3 张「卡弗目标总持仓」跨两列，
          落位第一行第 2-3 格 → 第一行 4 张、第二行 5 张，恰好排满无空洞。
          分组语义（2026-12-08 互换后）：
            第一行 = 目标与收益：总资金 → 现仓 → 目标持仓 → 预期综合年化
            第二行 = 风险与执行：波动率 → 波动绩效 → 日风险 → 待调仓 → 摩擦成本
          两行后 KPI 高度与右侧图表齐平（实测 1680 下同为 253px）。 */}
      <div className="flex-1 min-w-0 kpi-grid gap-2.5">
      {/* 1. 总资金资产 */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">总投资资本</span>
          <Wallet className="w-3.5 h-3.5 shrink-0 text-slate-500" />
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums">
          ¥{summary.totalCapital.toLocaleString('zh-CN')}
        </div>
        <div className="mt-auto text-[11px] text-slate-400 whitespace-nowrap">
          目标基准 · 100万独立管理
        </div>
      </div>

      {/* 2. 现仓资产与仓位比率 */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">当前证券持仓</span>
          <TrendingUp className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums">
          ¥{summary.currentEquityValue.toLocaleString('zh-CN')}
        </div>
        <div className="mt-auto flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <span className="whitespace-nowrap">现仓率 <span className="text-emerald-400 font-semibold">{(summary.equityRatio ?? 0).toFixed(1)}%</span></span>
          <span className="whitespace-nowrap">杠杆 {Math.max(0, Number((summary.equityRatio - 100).toFixed(1)))}%</span>
        </div>
      </div>

      {/* 3. 目标杠杆率与风控上限 —— ≥1400px 时跨两列（kpi-span2）（内容最长：金额+(占比)+目标杠杆+压缩标签） */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800 kpi-span2">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">卡弗目标总持仓</span>
          <span className="shrink-0 whitespace-nowrap text-[10px] font-mono px-1.5 py-0.2 rounded border bg-emerald-950/60 text-emerald-300 border-emerald-800/60">
            ≤{summary.maxLeverageLimitPct}% 杠杆
          </span>
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums flex items-baseline gap-1.5">
          <span>¥{summary.targetEquityValue.toLocaleString('zh-CN')}</span>
          <span className="text-xs font-normal text-slate-400 whitespace-nowrap">({summary.targetLeverageRatio}%)</span>
        </div>
        <div className="mt-auto flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <span className="whitespace-nowrap">目标杠杆 <span className="text-cyan-400 font-semibold">+{(summary.targetLeveragePct ?? 0).toFixed(1)}%</span></span>
          {summary.isLeverageConstrained ? (
            <span className="whitespace-nowrap text-[11px] text-amber-400 font-sans">🛡️ 20%杠杆压缩</span>
          ) : (
            <span className="whitespace-nowrap text-[11px] text-emerald-400 font-sans">✅ 杠杆合规</span>
          )}
        </div>
      </div>

      {/* 4. 预期综合年化收益率 (基于 IDM 与夏普推导)
          2026-12-08：与下方「组合年化波动率」互换位置 —— 第一行收敛为「目标与收益」族
          （总资金 → 现仓 → 目标持仓 → 预期年化），第二行收敛为「风险与执行」族。 */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-indigo-900/40">
        <div className="flex items-center justify-between gap-1 text-xs text-indigo-300">
          <span className="whitespace-nowrap">预期综合年化</span>
          <Sparkles className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
        </div>
        <div className="text-lg font-bold text-indigo-300 font-mono tabular-nums">
          ~{(summary.expectedAnnualReturn || 13.2).toFixed(1)}%
        </div>
        <div className="mt-auto text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap">
          IDM <span className="text-indigo-400 font-semibold">{summary.carverIDM || 1.45}x</span> · 目标年化
        </div>
      </div>

      {/* 5. 组合实际年化波动率（第二行首发，紧邻「波动调整绩效」构成 波动→单位波动收益 的读法链） */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">组合年化波动率</span>
          <Activity className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums">
          {(summary.portfolioAnnualVol ?? 0).toFixed(1)}%
        </div>
        <div className="mt-auto text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap">
          目标锚定 <span className="text-cyan-400">{(settings.targetAnnualVol * 100).toFixed(0)}%</span> {isVolBalanced ? '· 均衡' : '· 偏离'}
        </div>
      </div>

      {/* 6. 波动率调整后绩效 (Risk-Adjusted Return: Sharpe & Sortino) */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-emerald-900/40">
        <div className="flex items-center justify-between gap-1 text-xs text-emerald-300">
          <span className="whitespace-nowrap" title="波动率调整后绩效 (Sharpe / Sortino / Calmar)">波动调整绩效</span>
          <Award className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
        </div>
        <div className="text-lg font-bold text-emerald-300 font-mono tabular-nums">
          {(summary.riskAdjustedReturn ?? 0.94).toFixed(2)}
          <span className="ml-1 text-xs font-normal text-slate-400 font-sans">夏普</span>
        </div>
        <div className="mt-auto flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <span className="whitespace-nowrap">收益/波动 <span className="text-cyan-400">{(summary.returnToVolRatio ?? 1.12).toFixed(2)}</span></span>
          <span className="whitespace-nowrap">索提诺 <span className="text-emerald-400 font-semibold">{(summary.sortinoRatio ?? 1.45).toFixed(2)}</span></span>
        </div>
      </div>

      {/* 7. 每日期望风险敞口 (Carver Daily Cash Vol) */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">每日期望风险</span>
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-400" />
        </div>
        <div className="text-lg font-bold text-amber-400 font-mono tabular-nums">
          ±¥{summary.dailyExpectedRisk.toLocaleString('zh-CN')}
        </div>
        <div className="mt-auto text-[11px] text-slate-400 whitespace-nowrap">
          卡弗波动率预算 · 1σ日漂移
        </div>
      </div>

      {/* 8. 待调仓交易数量 (缓冲带过滤后) */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">日频待调仓</span>
          {summary.pendingTradeCount > 0 ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
          )}
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums">
          {summary.pendingTradeCount} <span className="text-xs font-normal text-slate-400">笔标的</span>
        </div>
        <div className="mt-auto text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap">
          死区缓冲带 <span className="text-slate-300">{(settings.bufferThreshold * 100).toFixed(0)}%</span> 过滤
        </div>
      </div>

      {/* 9. 预估调仓交易成本 */}
      <div className="flex flex-col gap-1 p-3 bg-slate-900/60 rounded border border-slate-800">
        <div className="flex items-center justify-between gap-1 text-xs text-slate-400">
          <span className="whitespace-nowrap">预估摩擦成本</span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-slate-500">佣金/税费</span>
        </div>
        <div className="text-lg font-bold text-white font-mono tabular-nums">
          ¥{summary.estimatedRebalanceCost.toFixed(1)}
        </div>
        <div className="mt-auto text-[11px] text-slate-400 whitespace-nowrap">
          ETF免印花税 · 费率万1
        </div>
      </div>
      </div>

      {/* 右侧：Recharts 动态仓位风险预算贡献图 */}
      {positions && positions.length > 0 && (
        <div className="w-full xl:w-[350px] 2xl:w-[380px] shrink-0">
          <PortfolioRiskContributionChart positions={positions} settings={settings} />
        </div>
      )}
    </div>
    </div>
  );
};
