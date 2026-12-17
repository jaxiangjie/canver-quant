import { AShareInstrument, InstrumentBundle } from '../types/ashare';

export type { InstrumentBundle, BundleItem } from '../types/ashare';

/**
 * 组合（bundle）定义：把若干标的 + 各自风险预算权重打包成「一组可切换的测试宇宙」。
 * 引擎层完全感知不到 bundle —— 它只接收 AShareInstrument[]（resolveUniverse 的产物），
 * 因此「换组合测试」在引擎侧只是换一个传入数组，零改动。
 */
export const BALANCED9_ID = 'balanced9';
export const SELECT_ETF5_ID = 'select_etf5';
export const ETF7_BEANMEAL_ID = 'etf7_beanmeal';
/** @deprecated 2026-12-17 已从 DEFAULT_BUNDLES 弃用下线，仅保留常量兼容历史研究脚本 */
export const POORLAB11_ID = 'poorlab11';

export const DEFAULT_BUNDLES: InstrumentBundle[] = [
  {
    id: BALANCED9_ID,
    name: '核心 9 腿（股债金豆粕）',
    description: '2026-12-17 升级（鱼跃→豆粕ETF）：红利/十年国债/美的/中远/神华/纳指/黄金/牧原/豆粕，等权 1/9；债券腿受 maxBondCap 20% 上限约束。12.3年实测年化19.03%/夏普1.45/回撤-14.47%，近6.9年全腿齐16.53%/1.33/-10.15%，全样本11.97%/1.00/-16.38%（100万，maxLeverage=0，NORMAL含摩擦）',
    items: [
      { id: '512890', riskBudgetWeight: 1 / 9 }, // 红利低波 ETF
      { id: '511260', riskBudgetWeight: 1 / 9 }, // 十年国债 ETF（2026-11-26 晋升入池；引擎 maxBondCap=20% 自动限仓）
      { id: '000333', riskBudgetWeight: 1 / 9 }, // 美的集团
      { id: '601919', riskBudgetWeight: 1 / 9 }, // 中远海控
      { id: '601088', riskBudgetWeight: 1 / 9 }, // 中国神华
      { id: '513100', riskBudgetWeight: 1 / 9 }, // 纳指 ETF
      { id: '518880', riskBudgetWeight: 1 / 9 }, // 黄金 ETF
      { id: '002714', riskBudgetWeight: 1 / 9 }, // 牧原股份
      { id: '159985', riskBudgetWeight: 1 / 9 }, // 豆粕 ETF（替代原鱼跃医疗，跨资产零相关分散）
    ],
  },
  {
    id: SELECT_ETF5_ID,
    name: '精选高夏普 ETF 5 腿 (方案B)',
    description: '优选高夏普与成长红利组合 (500+红利低波+黄金+纳指+300)，剔除负收益拖累；18% 目标波动下 Carver 回测年化约 8.2%（3089 日样本，以回测 Tab 实测为准）',
    items: [
      { id: '510500', riskBudgetWeight: 0.30 }, // 中证500ETF
      { id: '512890', riskBudgetWeight: 0.25 }, // 红利低波ETF
      { id: '518880', riskBudgetWeight: 0.20 }, // 黄金ETF
      { id: '513100', riskBudgetWeight: 0.15 }, // 纳指ETF
      { id: '510300', riskBudgetWeight: 0.10 }, // 沪深300ETF (核心基准)
    ],
  },
  {
    id: ETF7_BEANMEAL_ID,
    name: '7 腿 ETF（豆粕）',
    description:
      '全 ETF 等权 1/7：十年国债 511260 / 红利低波 512890 / 创业板 159915 / 纳指100 513100 / 恒生科技 513130 / 黄金 518880 / 豆粕 159985。阶段3 B0 实测（2022-06-15→2026-12-16，100万，NORMAL 含摩擦）年化 10.17% / 夏普 0.79 / 回撤 −10.87%（STRESS 10.14% / 0.79），以回测 Tab 实测为准',
    settingsOverrides: { maxLeverage: 0 },
    leverageLocked: true,
    items: [
      { id: '511260', riskBudgetWeight: 1 / 7 }, // 十年国债 ETF
      { id: '512890', riskBudgetWeight: 1 / 7 }, // 红利低波 ETF
      { id: '159915', riskBudgetWeight: 1 / 7 }, // 创业板 ETF
      { id: '513100', riskBudgetWeight: 1 / 7 }, // 纳指 100 ETF
      { id: '513130', riskBudgetWeight: 1 / 7 }, // 恒生科技 ETF
      { id: '518880', riskBudgetWeight: 1 / 7 }, // 黄金 ETF
      { id: '159985', riskBudgetWeight: 1 / 7 }, // 豆粕 ETF
    ],
  },
];

/**
 * 按组合把 catalog 过滤 + 套用组合内权重，得到当前测试宇宙。
 * 顺序跟随组合定义，便于 UI 稳定展示。组合引用了 catalog 中不存在的标的则跳过。
 */
export function resolveUniverse(
  catalog: AShareInstrument[],
  bundle?: InstrumentBundle | null,
): AShareInstrument[] {
  return resolveUniverseDetailed(catalog, bundle).universe;
}

/**
 * resolveUniverse 的显式丢腿版（tribunal D1c2/G3i1）：
 * 旧版对 catalog 缺失的 id 静默 continue——组合导入后若用户删标的/池丢 code，
 * 剩余腿因引擎「绝对预算、无重归一」而整体低配，界面零提示。
 * dropped 列表让调用方（App.tsx）能对用户显式告警；universe 语义与原版完全一致。
 */
export function resolveUniverseDetailed(
  catalog: AShareInstrument[],
  bundle?: InstrumentBundle | null,
): { universe: AShareInstrument[]; dropped: string[] } {
  if (!bundle || bundle.items.length === 0) return { universe: catalog, dropped: [] };
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const out: AShareInstrument[] = [];
  const dropped: string[] = [];
  for (const it of bundle.items) {
    const inst = byId.get(it.id);
    if (!inst) {
      dropped.push(it.id);
      continue;
    }
    out.push({ ...inst, riskBudgetWeight: it.riskBudgetWeight });
  }
  return { universe: out, dropped };
}
