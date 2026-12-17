import React, { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import { 
  AShareInstrument, 
  CarverSettings 
} from './types/ashare';
import { 
  DEFAULT_CARVER_SETTINGS, 
  calculatePortfolio,
  IDM_CORRELATION_WINDOW,
} from './services/carverEngine';
import { computeUniverseCorrelationMatrix } from './services/correlationEngine';
import { AShareDataService, barSyncNotice } from './services/apiClient';
import { Header } from './components/Header';
import type { TabId, SizerView, DataHealth } from './types/navigation';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PortfolioSummary } from './components/PortfolioSummary';
import { CarverPositionSizer } from './components/CarverPositionSizer';
import { AddInstrumentModal } from './components/AddInstrumentModal';

// 代码分割 (Code-splitting)：非首屏重度面板采用懒加载，大幅缩减首屏单体 JS 体积
// 2026-12-07 导航收口：原「A股&ETF定制策略」页已整页删除（其估值/标量/基本面展示由「标的深度」覆盖，
// 且两页各自维护 selectedId 会导致左右选择器不同步）。原页独有的「EWMAC 三周期分解」已搬进标的深度。
const RebalanceExecutionPanel = lazy(() => import('./components/RebalanceExecutionPanel').then(m => ({ default: m.RebalanceExecutionPanel })));
const BacktestSandbox = lazy(() => import('./components/BacktestSandbox').then(m => ({ default: m.BacktestSandbox })));
const DataAdapterConsole = lazy(() => import('./components/DataAdapterConsole').then(m => ({ default: m.DataAdapterConsole })));
const InstrumentDeepAnalysisPanel = lazy(() => import('./components/InstrumentDeepAnalysisPanel').then(m => ({ default: m.InstrumentDeepAnalysisPanel })));
const CustomPortfolioDiagnosticPanel = lazy(() => import('./components/CustomPortfolioDiagnosticPanel').then(m => ({ default: m.CustomPortfolioDiagnosticPanel })));
const DocumentationCenter = lazy(() => import('./components/DocumentationCenter').then(m => ({ default: m.DocumentationCenter })));

// 组合（bundle）层：把 catalog 按组合定义过滤+套权重，得到可切换的测试宇宙
import { DEFAULT_BUNDLES, BALANCED9_ID, resolveUniverseDetailed, InstrumentBundle } from './services/bundles';
import { IMPORTED_BUNDLE_ID } from './services/customPortfolioStore';
import { BundleSelector } from './components/BundleSelector';

// 各 tab 的展示名（ErrorBoundary 报错时告诉用户是哪个模块挂了）
const TAB_LABEL: Record<TabId, string> = {
  sizer: '定仓与调仓',
  analytics: '标的深度',
  backtest: '历史回测',
  portfolio: '自选组合',
  adapter: '数据接口与纪律',
  docs: '系统文档',
};

// 懒加载面板的统一骨架占位（固定高度，避免切视图时页面高度跳动）
const PanelLoading = () => (
  <div className="flex flex-col items-center justify-center min-h-[60vh] p-16 text-slate-400 font-mono gap-3">
    <div className="w-6 h-6 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    <span className="text-xs">按需载入模块资源...</span>
  </div>
);

// 2026-11-26：内置 balanced9 组合成分整体更换（旧9腿ETF → 新9腿股债金）。
// v1 → v2 让存量浏览器以代码内 DEFAULT_BUNDLES 为准，但**必须迁移 v1 里的自定义/导入组合**
// ——否则用户自建的组合会随升 key 一起消失。策略：内置 id 用代码定义强制覆盖，其余原样保留。
const BUNDLES_KEY = 'canver.bundles.v2';
const ACTIVE_KEY = 'canver.activeBundle.v2';
const LEGACY_BUNDLES_KEY = 'canver.bundles.v1';
const LEGACY_ACTIVE_KEY = 'canver.activeBundle.v1';

const RETIRED_BUNDLE_IDS = new Set<string>(['poorlab11']);

function mergeWithDefaults(stored: InstrumentBundle[]): InstrumentBundle[] {
  const builtinIds = new Set(DEFAULT_BUNDLES.map((b) => b.id));
  // 内置组合：一律用代码定义（含新成分/名称/权重），不让 localStorage 旧定义遮蔽。
  // 非内置（自定义 + imported 槽位）：原样保留，过滤已弃用组合（防 localStorage 旧副本复活）。
  const customs = stored.filter((b) => !builtinIds.has(b.id) && !RETIRED_BUNDLE_IDS.has(b.id));
  return [...DEFAULT_BUNDLES, ...customs];
}

function loadBundles(): InstrumentBundle[] {
  try {
    // v2 已有数据：正常合并（内置覆盖 + 自定义保留）
    const s = localStorage.getItem(BUNDLES_KEY);
    if (s) return mergeWithDefaults(JSON.parse(s) as InstrumentBundle[]);

    // v2 不存在：从 v1 迁移一次（用户升级前的所有自定义/导入组合都在 v1）
    const legacy = localStorage.getItem(LEGACY_BUNDLES_KEY);
    if (legacy) {
      const migrated = mergeWithDefaults(JSON.parse(legacy) as InstrumentBundle[]);
      localStorage.setItem(BUNDLES_KEY, JSON.stringify(migrated));
      // 迁移激活 id：v1 的激活值同样有效（id 不变，只是换了 storage key）
      const legacyActive = localStorage.getItem(LEGACY_ACTIVE_KEY);
      if (legacyActive) localStorage.setItem(ACTIVE_KEY, legacyActive);
      return migrated;
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_BUNDLES;
}
function persistBundles(b: InstrumentBundle[]) {
  try {
    localStorage.setItem(BUNDLES_KEY, JSON.stringify(b));
  } catch {
    /* ignore */
  }
}
function loadActiveId(): string {
  try {
    const id = localStorage.getItem(ACTIVE_KEY);
    return id && !RETIRED_BUNDLE_IDS.has(id) ? id : BALANCED9_ID;
  } catch {
    return BALANCED9_ID;
  }
}
function persistActiveId(id: string) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* ignore */
  }
}

export default function App() {
  const [universe, setUniverse] = useState<AShareInstrument[]>([]);
  // 导航收口（2026-12-07）：8 项 → 4 项主导航 + 2 个图标入口（adapter/docs 仍可达）。
  // sizerView 决定「定仓与调仓」页内部显示定仓表还是执行单（分段控件，不是第三层 tab）。
  const [activeTab, setActiveTab] = useState<TabId>('sizer');
  const [sizerView, setSizerView] = useState<SizerView>('plan');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isMonitoringActive, setIsMonitoringActive] = useState(true);
  const [bundles, setBundles] = useState<InstrumentBundle[]>(() => loadBundles());
  const [activeBundleId, setActiveBundleId] = useState<string>(() => loadActiveId());
  // settings 初始化（2026-12-17 P0）：刷新后若 activeBundleId 指向带 settingsOverrides 的组合
  // （如 etf7_beanmeal 的 maxLeverage=0 / leverageLocked），必须把覆盖值重新注入内存 settings，
  // 不能依赖「导入时写过一次」——刷新后内存态丢失，会回退到默认参数导致无杠杆锁定失效。
  const [settings, setSettings] = useState<CarverSettings>(() => {
    const b = loadBundles().find((x) => x.id === loadActiveId());
    return b?.settingsOverrides && Object.keys(b.settingsOverrides).length > 0
      ? { ...DEFAULT_CARVER_SETTINGS, ...b.settingsOverrides }
      : { ...DEFAULT_CARVER_SETTINGS };
  });

  const [isSyncingLatest, setIsSyncingLatest] = useState(false);
  const [syncToast, setSyncToast] = useState<{ type: 'success' | 'info' | 'error'; message: string } | null>(null);
  // 连点闸门（2026-10-15）：setIsSyncingLatest 是异步的，两次极快的点击都会读到 false →
  // 会发出两个请求。用 ref 做同步互斥，重复点击直接不发请求（用户要求：本地已更新就别再发）。
  const syncInFlightRef = useRef(false);

  // 计算当前数据宇宙的最大实际交易日
  const latestTradeDate = useMemo(() => {
    return AShareDataService.getLatestTradeDate(universe);
  }, [universe]);

  // Initialize data on mount
  useEffect(() => {
    async function init() {
      setIsLoading(true);
      try {
        const loaded = await AShareDataService.loadInstruments();
        setUniverse(loaded);
        // 后台静默检测并增量拉取全市场最新交易日行情
        AShareDataService.syncLatestMarketData()
          .then(syncRes => {
            if (syncRes.instruments?.length) {
              setUniverse(syncRes.instruments);
              // 自动同步保持安静，但「日线这次没同步上」必须让用户看见（否则会拿旧 K 线调仓）
              const bar = barSyncNotice(syncRes.barReport);
              if (bar?.type === 'error') {
                setSyncToast({ type: 'error', message: `自动同步：${bar.message}` });
              } else if (syncRes.report.updatedCount > 0 || bar?.type === 'success') {
                setSyncToast({
                  type: 'info',
                  message: `已自动增量同步至 ${syncRes.report.latestTradingDate} · ${bar?.message || ''}`,
                });
              } else {
                return;
              }
              setTimeout(() => setSyncToast(null), 5000);
            }
          })
          .catch(e => console.warn('[App] initial sync skipped:', e));
      } catch (err) {
        console.error('Failed to load instruments', err);
      } finally {
        setIsLoading(false);
      }
    }
    init();
  }, []);

  // 当前激活组合 → 测试宇宙
  const activeBundle = useMemo(
    () => bundles.find((b) => b.id === activeBundleId) ?? bundles[0],
    [bundles, activeBundleId],
  );
  const activeUniverseResolution = useMemo(
    () => resolveUniverseDetailed(universe, activeBundle),
    [universe, activeBundle],
  );
  const activeUniverse = activeUniverseResolution.universe;
  const droppedLegs = activeUniverseResolution.dropped;

  // 数据健康度（2026-12-07）：给 Header 的「数据接口」齿轮提供红/黄/绿点。
  // 不发新请求，全部复用已加载字段：
  //   bad  = 当前组合有腿不在池中（引擎会按绝对预算低配，钱只投了一半）
  //   warn = 池内有兜底/合成数据，或末根 K 线落后于全池最新交易日（拿旧 K 线调仓是已知高风险）
  // 刻意不按「距今几天」判断 —— 春节/长假会误报。
  // 同时产出 issues 明细：健康点不能只说「异常」而不说「谁异常」，否则用户只能一只只翻。
  const healthState = useMemo(() => {
    if (droppedLegs.length > 0) {
      return { level: 'bad' as DataHealth, issues: [`组合缺腿：${droppedLegs.join('、')}`] };
    }
    const issues: string[] = [];
    for (const i of universe) {
      const code = (i.code || i.id || '').split('.')[0];
      // ⚠️ 不能用 syntheticBars 判「有没有真数据」（2026-12-07 实测）：浏览器里的 bars 本来就是
      // 服务端瘦身后兜底合成的，所以 syntheticBars 对**每一只**都是 true（语义是「前端 bars 是合成的」，
      // 不是「没有真实 K 线」）。真判据是 barsCount（服务端真实根数）与 dataSource。
      if (i.dataSource === 'fallback' || (i.barsCount ?? 0) < 20) {
        issues.push(`${code} 无真实K线`);
      } else if (i.lastBarDate && latestTradeDate && i.lastBarDate !== latestTradeDate) {
        issues.push(`${code} 末根 ${i.lastBarDate}`);
      }
    }
    return { level: (issues.length ? 'warn' : 'ok') as DataHealth, issues };
  }, [universe, droppedLegs, latestTradeDate]);
  const dataHealth: DataHealth = healthState.level;

  // 缓冲带告警 CTA / 深度页「去调仓」按钮的统一落点：定仓页 + 执行单视图
  const openExecution = useCallback(() => {
    setSizerView('exec');
    setActiveTab('sizer');
  }, []);

  // 真实相关性输入（2026-10-15）：浏览器 universe 的 bars 是合成的（服务端瘦身只下发 barsCount），
  // correlationEngine 会把标的全部 filter 掉 → IDM 静默退化成 1.00、ρ 退化成 0
  // （目标股数偏小约 IDM 倍、组合有效波动被低估）。这里按需拉真实 K 线尾部（仅 90 根，够算 60 日收益）
  // 算一次相关性；**刻意不进 universe state**——截断的 bars 若混进 universe，
  // 回测会静默把样本期缩短成 90 天。
  const [corrInputs, setCorrInputs] = useState<{ idm: number; avgCorrelation: number; legCount: number; codes: string[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (activeUniverse.length < 2) {
      setCorrInputs(null);
      return;
    }
    AShareDataService.ensureRealBars(activeUniverse, { limit: 90 })
      .then((withBars) => {
        if (cancelled) return;
        const usable = withBars.filter((i) => !i.syntheticBars);
        if (usable.length < 2) {
          setCorrInputs(null);
          return;
        }
        const r = computeUniverseCorrelationMatrix(usable, IDM_CORRELATION_WINDOW);
        // codes 身份绑定（2026-11-18 tribunal）：carverEngine 校验码表与当前 universe 可用腿
        // 全等，切换组合的过渡帧（本异步完成前）不再消费上一个组合的 IDM/ρ。
        setCorrInputs({
          idm: r.carverIDM,
          avgCorrelation: r.averageUniverseCorrelation,
          legCount: usable.length,
          codes: usable.map((i) => i.id).sort(),
        });
      })
      .catch((e) => {
        console.warn('[App] 真实相关性计算失败，IDM 退回本地口径:', e);
        if (!cancelled) setCorrInputs(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeUniverse]);

  // Recalculate Carver Portfolio Positions whenever universe or settings change
  const { positions, summary } = useMemo(() => {
    return calculatePortfolio(activeUniverse, settings, corrInputs);
  }, [activeUniverse, settings, corrInputs]);

  // 实时监测：当任意标的波动率/持仓偏离触发卡弗缓冲带边界（withinBuffer === false 且需买卖）
  const breachedPositions = useMemo(() => {
    return (positions || []).filter(p => !p?.withinBuffer && (p?.recommendedShares || 0) > 0);
  }, [positions]);

  const hasBufferBreach = isMonitoringActive && breachedPositions.length > 0;
  
  const breachedNames = useMemo(() => {
    return breachedPositions.map(p => `${p?.instrument?.name || '标的'} (${p?.action === 'BUY' ? '买入' : '卖出'}${(p?.recommendedShares || 0) / 100}手)`);
  }, [breachedPositions]);

  // 实时监控心跳轮询机制 (监控波动率与缓冲带状态)
  useEffect(() => {
    if (!isMonitoringActive) return;

    const interval = setInterval(() => {
      // 周期性监测标的波动率与偏离度状态
    }, 12000);

    return () => clearInterval(interval);
  }, [isMonitoringActive]);

  // Handlers
  const handleUpdateSettings = (newSettings: CarverSettings) => {
    setSettings(newSettings);
  };

  const handleUpdateInstrumentWeight = (id: string, weight: number) => {
    // 权重是「组合」的属性：编辑即更新当前激活组合的该标的权重（持久化见下方 useEffect）
    setBundles(prev =>
      prev.map(b =>
        b.id === activeBundleId
          ? { ...b, items: b.items.map(it => (it.id === id ? { ...it, riskBudgetWeight: weight } : it)) }
          : b,
      ),
    );
  };

  // 诊断面板「导入主页面」：以固定 imported 槽位覆盖式接收外部组合（多次导入覆盖不新建），
  // 并切换为主页面激活组合——随后全部按主页面设置计算（Sizer/回测/分析全链路）。
  const handleImportToMain = (bundle: InstrumentBundle) => {
    // slot 契约强制（tribunal D1c4）：固定槽位覆盖语义。旧版隐含假设「调用方一定传
    // id==='imported'」——未来任何传入其他 id 的调用方都会造出重复组合（正是该槽位
    // 要防的 bug）。这里显式归一把契约钉死。
    const normalized: InstrumentBundle =
      bundle.id === IMPORTED_BUNDLE_ID ? bundle : { ...bundle, id: IMPORTED_BUNDLE_ID };
    setBundles(prev => [...prev.filter(b => b.id !== IMPORTED_BUNDLE_ID), normalized]);
    setActiveBundleId(IMPORTED_BUNDLE_ID);
    persistActiveId(IMPORTED_BUNDLE_ID);
    // 组合级显式设置覆盖（2026-12-17）：如观察仓 maxLeverage=0 → 导入即绑定无杠杆，
    // 不依赖/不继承全局默认 0.20；其它设置不被覆盖。
    if (bundle.settingsOverrides && Object.keys(bundle.settingsOverrides).length > 0) {
      setSettings(prev => ({ ...prev, ...bundle.settingsOverrides }));
    }
  };

  // bundles 持久化（tribunal D1c3）：旧版在 setBundles updater 内调 persistBundles——
  // updater 是渲染阶段，渲染期写 localStorage 是副作用（严格模式双调用下今天只因
  // 幂等而无害）。改为状态变化后统一落盘，单一出口。
  useEffect(() => {
    persistBundles(bundles);
  }, [bundles]);

  const handleUpdateCurrentShares = (id: string, shares: number) => {
    setUniverse(prev => {
      const updated = prev.map(inst => inst.id === id ? { ...inst, currentShares: shares } : inst);
      AShareDataService.saveInstruments(updated);
      return updated;
    });
  };

  const handleDeleteInstrument = (id: string) => {
    setUniverse(prev => {
      const updated = prev.filter(inst => inst.id !== id);
      AShareDataService.saveInstruments(updated);
      return updated;
    });
  };

  const handleAddInstrument = (newInst: AShareInstrument) => {
    setUniverse(prev => {
      const updated = [...prev, newInst];
      AShareDataService.saveInstruments(updated);
      return updated;
    });
  };

  const handleExecuteRebalance = () => {
    setUniverse(prev => {
      const updated = prev.map(inst => {
        const pos = positions.find(p => p.instrument.id === inst.id);
        if (pos && !pos.withinBuffer && pos.recommendedShares > 0) {
          return { ...inst, currentShares: pos.targetShares };
        }
        return inst;
      });
      AShareDataService.saveInstruments(updated);
      return updated;
    });
  };

  const handleSyncLatest = async () => {
    // 重复点击直接丢弃（不发请求）：同步是重 IO 且会打外部行情源，连点只会招限流
    if (syncInFlightRef.current) {
      setSyncToast({ type: 'info', message: '同步已在进行中，请稍候…' });
      setTimeout(() => setSyncToast(null), 2500);
      return;
    }
    syncInFlightRef.current = true;
    setIsSyncingLatest(true);
    setIsRefreshing(true);
    try {
      const res = await AShareDataService.syncLatestMarketData();
      setUniverse(res.instruments);
      const rep = res.report;
      // 快照（现价/ATR/PE）与日线 K 线是两件事，必须分别说清：
      // 合成一句「同步成功」会在 K 线失败时把用户骗去用过期信号调仓。
      const bar = barSyncNotice(res.barReport);
      const snapshotLine = `快照 ${rep.updatedCount}/${rep.totalInstruments} 只 @ ${rep.latestTradingDate || '最新交易日'}`;
      setSyncToast({
        type: bar?.type === 'error' ? 'error' : rep.updatedCount > 0 ? 'success' : 'info',
        message: bar ? `${snapshotLine} · ${bar.message}` : snapshotLine,
      });
      setTimeout(() => setSyncToast(null), 6000);
    } catch (err: any) {
      setSyncToast({
        type: 'error',
        message: `行情同步失败: ${err?.message || '网络连接超时'}`,
      });
      setTimeout(() => setSyncToast(null), 5000);
    } finally {
      syncInFlightRef.current = false;
      setIsSyncingLatest(false);
      setIsRefreshing(false);
    }
  };

  const handleRefreshData = handleSyncLatest;

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#090D16] text-slate-300 flex items-center justify-center font-mono">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <div className="text-xs text-slate-400">正在载入 A 股与 ETF 系统化投资管理工作台...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col font-sans selection:bg-emerald-500 selection:text-white relative">
      {/* 顶部标准三区导航 */}
      <Header
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenExecution={openExecution}
        dataHealth={dataHealth}
        dataHealthIssues={healthState.issues}
        pendingTradeCount={summary.pendingTradeCount}
        hasBufferBreach={hasBufferBreach}
        breachedNames={breachedNames}
        isMonitoringActive={isMonitoringActive}
        onToggleMonitoring={() => setIsMonitoringActive(prev => !prev)}
        onOpenAddModal={() => setIsAddModalOpen(true)}
        onRefreshData={handleRefreshData}
        isRefreshing={isRefreshing}
        maxLeverageLimitPct={summary.maxLeverageLimitPct}
        latestTradeDate={latestTradeDate}
        isSyncingLatest={isSyncingLatest}
        onSyncLatest={handleSyncLatest}
      />

      {/* 组合（bundle）切换条：任意换一组打包组合后的标的进行测试 */}
      <div className="border-b border-slate-800 bg-[#0B1120]">
        <div className="max-w-[1520px] w-full mx-auto px-4 py-2 flex items-center gap-3">
          <BundleSelector
            bundles={bundles}
            activeId={activeBundleId}
            onSelect={(id) => {
              setActiveBundleId(id);
              persistActiveId(id);
              // 切换组合时同步应用该组合的显式设置覆盖（如无杠杆锁定）
              const b = bundles.find((x) => x.id === id);
              if (b?.settingsOverrides && Object.keys(b.settingsOverrides).length > 0) {
                setSettings((prev) => ({ ...prev, ...b.settingsOverrides }));
              }
            }}
          />
          {/* 148 字的组合定稿说明按单行截断，必须给 title 兜底，否则用户永远看不到被截掉的后半句 */}
          <span
            className="min-w-0 flex-1 truncate text-[11px] text-slate-500"
            title={activeBundle?.description}
          >
            {activeBundle?.description}
          </span>
          {activeBundle?.leverageLocked && (
            <span
              className="shrink-0 whitespace-nowrap text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-800/70"
              title="该组合已显式绑定 maxLeverage=0（纯多头，总仓位上限 100%），不依赖全局默认值（0）"
            >
              🔒 已锁定无杠杆 · maxLeverage=0
            </span>
          )}
        </div>
      </div>

      {/* 资金总览与风险状态 KPI Strip & 动态风险预算贡献图 */}
      <PortfolioSummary
        summary={summary}
        settings={settings}
        positions={positions}
      />

      {/* 主工作区 View 切换 */}
      <main className="flex-1 max-w-[1520px] w-full mx-auto pb-12">
        {/* 组合丢腿显式告警（tribunal D1c2/G3i1）：组合引用的标的已不在池中时，
            引擎按绝对预算低配（剩余权重和 <1），静默会发生「钱只投了一半」——
            这里明确告知缺哪些腿、影响是什么，绝不悄悄重归一（那会改变用户风险预算）。 */}
        {droppedLegs.length > 0 && (
          <div className="mx-4 mt-4 px-4 py-3 rounded-lg border border-amber-500/50 bg-amber-950/40 text-amber-200 text-xs font-sans flex items-start gap-3">
            <span className="text-amber-400 text-base leading-none">⚠️</span>
            <div className="flex-1">
              <div className="font-semibold text-amber-300">
                当前组合「{activeBundle.name}」有 {droppedLegs.length} 条腿的标的已不在统一池中：
                <span className="font-mono">{droppedLegs.join('、')}</span>
              </div>
              <div className="mt-1 text-amber-200/80">
                这些腿已被跳过，剩余腿按原风险预算绝对配比执行（不会自动放大填满，故组合整体可能低配、留现金）。
                如想恢复：在「数据适配」页重新拉取该标的入池，或编辑当前组合移除这些腿。
              </div>
            </div>
          </div>
        )}
        {/* 主工作区块。ErrorBoundary 用 resetKey 在切 tab 时清错——旧版一旦进入 error 态
            就永久卡住，切到别的 tab 还是错误页（既有隐性 bug）。
            各分支共用一个 Suspense：同一时刻只渲染一个分支，不存在骨架交替闪烁。 */}
        <ErrorBoundary name={TAB_LABEL[activeTab]} resetKey={activeTab}>
          {activeTab === 'sizer' && (
            <div className="flex flex-col">
              {/* 页内视图切换：定仓表 / 调仓执行单。分段控件，不是第三层 tab 条。 */}
              <div className="px-6 pt-5 flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-900/70 border border-slate-800 rounded-lg text-xs">
                  <button
                    onClick={() => setSizerView('plan')}
                    className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                      sizerView === 'plan'
                        ? 'bg-emerald-600 text-white font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    定仓表
                  </button>
                  <button
                    onClick={() => setSizerView('exec')}
                    className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer flex items-center gap-1.5 ${
                      sizerView === 'exec'
                        ? 'bg-emerald-600 text-white font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    调仓执行单
                    {summary.pendingTradeCount > 0 && (
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.2 rounded border ${
                          hasBufferBreach
                            ? 'bg-amber-500/30 text-amber-100 border-amber-500/60 font-bold'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {summary.pendingTradeCount}
                      </span>
                    )}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500">
                  {sizerView === 'plan'
                    ? '全标的的目标仓位与参数；目标股数由引擎按标量 × 波动率预算计算'
                    : '只列超出 12% 缓冲带、需要下单的标的（带内不动）'}
                </span>
              </div>

              {sizerView === 'plan' ? (
                <CarverPositionSizer
                  universe={activeUniverse}
                  positions={positions}
                  settings={settings}
                  effectiveIDM={summary.carverIDM}
                  onUpdateSettings={handleUpdateSettings}
                  onUpdateInstrumentWeight={handleUpdateInstrumentWeight}
                  onUpdateCurrentShares={handleUpdateCurrentShares}
                  onDeleteInstrument={handleDeleteInstrument}
                />
              ) : (
                <Suspense fallback={<PanelLoading />}>
                  <RebalanceExecutionPanel
                    positions={positions}
                    settings={settings}
                    onExecuteRebalance={handleExecuteRebalance}
                  />
                </Suspense>
              )}
            </div>
          )}

          {activeTab === 'analytics' && (
            <Suspense fallback={<PanelLoading />}>
              <InstrumentDeepAnalysisPanel
                universe={activeUniverse}
                positions={positions}
                settings={settings}
                onNavigateToExecution={openExecution}
              />
            </Suspense>
          )}

          {activeTab === 'backtest' && (
            <Suspense fallback={<PanelLoading />}>
              <BacktestSandbox
                universe={activeUniverse}
                settings={settings}
                summary={summary}
              />
            </Suspense>
          )}

          {activeTab === 'adapter' && (
            <Suspense fallback={<PanelLoading />}>
              <DataAdapterConsole
                universe={universe}
                onUniverseUpdated={setUniverse}
                latestTradeDate={latestTradeDate}
                onSyncLatest={handleSyncLatest}
                isSyncingLatest={isSyncingLatest}
              />
            </Suspense>
          )}

          {activeTab === 'portfolio' && (
            <Suspense fallback={<PanelLoading />}>
              <CustomPortfolioDiagnosticPanel
                universe={universe}
                settings={settings}
                onImportToMain={handleImportToMain}
              />
            </Suspense>
          )}

          {activeTab === 'docs' && (
            <Suspense fallback={<PanelLoading />}>
              <DocumentationCenter />
            </Suspense>
          )}
        </ErrorBoundary>
      </main>

      {/* 实时行情同步状态悬浮提示 */}
      {syncToast && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-lg border shadow-2xl flex items-center gap-3 text-xs font-sans transition-all animate-bounce ${
          syncToast.type === 'success'
            ? 'bg-emerald-950/95 text-emerald-200 border-emerald-500/60 shadow-emerald-950/50'
            : syncToast.type === 'error'
            ? 'bg-rose-950/95 text-rose-200 border-rose-500/60 shadow-rose-950/50'
            : 'bg-slate-900/95 text-slate-200 border-slate-700 shadow-slate-950/50'
        }`}>
          <span className={`w-2 h-2 rounded-full ${syncToast.type === 'success' ? 'bg-emerald-400' : syncToast.type === 'error' ? 'bg-rose-400' : 'bg-cyan-400'} animate-ping`} />
          <span className="font-medium">{syncToast.message}</span>
          <button
            onClick={() => setSyncToast(null)}
            className="ml-2 text-slate-400 hover:text-white text-xs px-1 hover:bg-slate-800 rounded"
          >
            ✕
          </button>
        </div>
      )}

      {/* 添加标的模态窗口 */}
      <AddInstrumentModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdd={handleAddInstrument}
      />
    </div>
  );
}
