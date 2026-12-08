import { 
  BarChart3, 
  LineChart, 
  Database, 
  PlusCircle, 
  RefreshCw,
  BellRing,
  Activity,
  Radar,
  BookOpen,
  Scale
} from 'lucide-react';
import type { TabId, DataHealth } from '../types/navigation';

interface HeaderProps {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  /** 直接跳到「定仓与调仓」页的执行单视图（缓冲带告警 CTA 用） */
  onOpenExecution: () => void;
  /** 数据健康度：决定齿轮入口的小圆点颜色 */
  dataHealth?: DataHealth;
  /** 健康度明细（哪些标的异常），写进 title 便于定位，不必逐个翻页排查 */
  dataHealthIssues?: string[];
  pendingTradeCount: number;
  hasBufferBreach: boolean;
  breachedNames?: string[];
  isMonitoringActive?: boolean;
  onToggleMonitoring?: () => void;
  onOpenAddModal: () => void;
  onRefreshData: () => void;
  isRefreshing: boolean;
  maxLeverageLimitPct?: number;
  latestTradeDate?: string;
  isSyncingLatest?: boolean;
  onSyncLatest?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  onOpenExecution,
  dataHealth = 'ok',
  dataHealthIssues = [],
  pendingTradeCount,
  hasBufferBreach,
  breachedNames = [],
  isMonitoringActive = true,
  onToggleMonitoring,
  onOpenAddModal,
  onRefreshData,
  isRefreshing,
  maxLeverageLimitPct = 20,
  latestTradeDate,
  isSyncingLatest = false,
  onSyncLatest,
}) => {
  // 数据健康点（2026-12-07）：把「数据接口与纪律」收进齿轮后，异常必须有外部可见信号，
  // 否则 K 线没同步/组合缺腿都只能靠人主动点进去才发现（旧 K 线调仓是已知高风险）。
  const healthDotClass =
    dataHealth === 'bad'
      ? 'bg-rose-500 animate-pulse'
      : dataHealth === 'warn'
        ? 'bg-amber-400'
        : 'bg-emerald-400';
  const healthTitle =
    dataHealth === 'bad'
      ? `数据异常：${dataHealthIssues.slice(0, 6).join('；')}${dataHealthIssues.length > 6 ? ` 等 ${dataHealthIssues.length} 项` : ''}（点开查看）`
      : dataHealth === 'warn'
        ? `数据待更新：${dataHealthIssues.slice(0, 6).join('；')}${dataHealthIssues.length > 6 ? ` 等 ${dataHealthIssues.length} 项` : ''}（点开查看）`
        : '数据接口与纪律（当前数据健康）';
  return (
    <header className="bg-[#0D131F] border-b border-slate-800 text-slate-200">
      {/* 2026-12-08：Header 内容宽度对齐主内容（max-w-1520 居中）。此前 header 全宽 px-5，
          左边缘比下方主内容外凸 ~56px，视觉上「上宽下窄」。背景/边框仍铺满。 */}
      <div className="max-w-[1520px] w-full mx-auto flex items-center justify-between gap-4 xl:gap-6 px-4 py-3.5">
      {/* Zone 1: Brand Wordmark (Single text element, strict display face) */}
      <div className="flex items-center gap-3 shrink-0">
        <a 
          href="#home" 
          onClick={(e) => { e.preventDefault(); onTabChange('sizer'); }}
          className="text-lg font-bold tracking-tight text-white whitespace-nowrap hover:text-emerald-400 transition-colors"
        >
          SYSTEMATIC WORKBENCH
        </a>
        {/* 2026-12-08：副标题改为 ≥1536 才显示 —— 1366 笔记本上右侧图标会被挤出视口 12px。 */}
        <span className="text-xs text-slate-500 hidden 2xl:inline">· 100万卡弗模型 · A股与ETF专属</span>
      </div>

      {/* Zone 2: Navigation Links —— 4 个主导航（2026-12-07 由 8 项收口；
          数据接口/系统文档改用 Zone 3 图标进入，params 见 types/navigation.ts） */}
      <nav className="hidden lg:flex items-center gap-4 xl:gap-6 text-xs font-medium text-slate-400">
        <button
          onClick={() => onTabChange('sizer')}
          className={`flex items-center gap-1.5 whitespace-nowrap transition-colors py-1 ${
            activeTab === 'sizer' ? 'text-white border-b-2 border-emerald-500 font-semibold' : 'hover:text-slate-200'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>定仓与调仓</span>
          {pendingTradeCount > 0 && (
            <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded border ${
              hasBufferBreach
                ? 'bg-amber-500/30 text-amber-200 border-amber-500/60 animate-pulse font-bold'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}>
              {pendingTradeCount}
            </span>
          )}
        </button>

        <button
          onClick={() => onTabChange('analytics')}
          className={`flex items-center gap-1.5 whitespace-nowrap transition-colors py-1 ${
            activeTab === 'analytics' ? 'text-white border-b-2 border-emerald-500 font-semibold' : 'hover:text-slate-200'
          }`}
        >
          <Radar className="w-3.5 h-3.5 text-emerald-400" />
          <span>标的深度</span>
        </button>

        <button
          onClick={() => onTabChange('backtest')}
          className={`flex items-center gap-1.5 whitespace-nowrap transition-colors py-1 ${
            activeTab === 'backtest' ? 'text-white border-b-2 border-emerald-500 font-semibold' : 'hover:text-slate-200'
          }`}
        >
          <LineChart className="w-3.5 h-3.5" />
          <span>历史回测</span>
        </button>

        <button
          onClick={() => onTabChange('portfolio')}
          className={`flex items-center gap-1.5 whitespace-nowrap transition-colors py-1 ${
            activeTab === 'portfolio' ? 'text-white border-b-2 border-emerald-500 font-semibold' : 'hover:text-slate-200'
          }`}
        >
          <Scale className="w-3.5 h-3.5 text-emerald-400" />
          <span>自选组合</span>
        </button>
      </nav>

      {/* Zone 3: Primary Action & Control (Single line) */}
      <div className="flex items-center gap-3 shrink-0">
        {/* 卡弗调仓缓冲带边界触发闪烁标记 */}
        {hasBufferBreach ? (
          <button
            onClick={onOpenExecution}
            title={`卡弗缓冲带触发：${breachedNames.join('、')}`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-amber-300 bg-amber-950/90 hover:bg-amber-900 border border-amber-500/70 rounded animate-pulse transition-all shadow-md shadow-amber-950/60 whitespace-nowrap cursor-pointer"
          >
            <BellRing className="w-3.5 h-3.5 text-amber-400 shrink-0 animate-bounce" />
            <span className="hidden 2xl:inline">缓冲带触发 · 建议调仓</span>
            <span>({pendingTradeCount}只)</span>
          </button>
        ) : (
          <div className="hidden xl:flex items-center gap-1.5 text-[11px] text-slate-400 font-mono px-2.5 py-1 bg-slate-900/60 rounded border border-slate-800">
            <Activity className="w-3 h-3 shrink-0 text-emerald-400" />
            <span className="whitespace-nowrap">缓冲监控中</span>
          </div>
        )}

        {latestTradeDate && (
          <div className="hidden xl:flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1 bg-slate-900/90 rounded border border-slate-700/70 text-slate-300">
            <span className="w-2 h-2 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
            <span className="whitespace-nowrap text-slate-400">行情至:</span>
            <span className="whitespace-nowrap text-emerald-400 font-semibold">{latestTradeDate}</span>
          </div>
        )}

        <div className="hidden min-[1800px]:flex items-center gap-1.5 text-[11px] text-emerald-400 font-mono px-2.5 py-1 bg-emerald-950/40 rounded border border-emerald-800/40">
          <span className="whitespace-nowrap">🛡️ 杠杆上限 ≤{maxLeverageLimitPct}%</span>
        </div>

        <button
          onClick={onSyncLatest || onRefreshData}
          disabled={isSyncingLatest || isRefreshing}
          title="在线拉取最新真实交易日行情数据 (OHLCV、ATR与波动率)"
          className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded border transition-all whitespace-nowrap cursor-pointer ${
            isSyncingLatest
              ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/60'
              : 'bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 hover:text-white border-emerald-500/40 shadow-sm'
          }`}
        >
          <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${(isSyncingLatest || isRefreshing) ? 'animate-spin' : ''}`} />
          <span>{isSyncingLatest ? '正在同步最新日线...' : '同步最新行情'}</span>
        </button>

        <button
          onClick={onOpenAddModal}
          className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded border border-emerald-500/30 transition-colors whitespace-nowrap"
        >
          <PlusCircle className="w-3.5 h-3.5" />
          <span>添加A股/ETF</span>
        </button>

        {/* 次级入口：数据接口（带健康点）/ 系统文档。收成图标后 main 导航只剩 4 项。 */}
        <div className="flex items-center gap-0.5 pl-1.5 border-l border-slate-800">
          <button
            onClick={() => onTabChange('adapter')}
            title={healthTitle}
            className={`relative p-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'adapter'
                ? 'bg-slate-800 text-white border-slate-600'
                : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            <Database className="w-4 h-4" />
            <span className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ${healthDotClass}`} />
          </button>
          <button
            onClick={() => onTabChange('docs')}
            title="系统文档与架构指南"
            className={`p-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'docs'
                ? 'bg-slate-800 text-white border-slate-600'
                : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-indigo-300 hover:border-slate-700'
            }`}
          >
            <BookOpen className="w-4 h-4" />
          </button>
        </div>
      </div>
      </div>
    </header>
  );
};
