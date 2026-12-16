/**
 * 用户自选 11 腿组合近五年回测（严格走项目卡弗引擎 runRealBacktest）
 *
 * 组合（用户自选 10 只 + 紫金矿业）：
 *   002714 牧原股份 / 601919 中远海控 / 511260 十年国债ETF / 513100 纳指ETF(替 513110 同指数) /
 *   600660 福耀玻璃 / 000333 美的集团 / 600886 国投电力 / 601088 中国神华 /
 *   002223 鱼跃医疗 / 601288 农业银行 / 601899 紫金矿业
 *
 * 对照：项目默认九腿（balanced9）在同一窗口
 *
 * 用法：node_modules/.bin/tsx scripts/backtest_custom11.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const CUSTOM11 = [
  '002714', // 牧原股份
  '601919', // 中远海控
  '511260', // 十年国债ETF
  '513100', // 纳指ETF（用户拿的是 513110，同指数，catalog 无 513110）
  '600660', // 福耀玻璃
  '000333', // 美的集团
  '600886', // 国投电力
  '601088', // 中国神华
  '002223', // 鱼跃医疗
  '601288', // 农业银行
  '601899', // 紫金矿业
];

const NINE = ['512890', '511260', '000333', '601919', '601088', '513100', '518880', '002714', '002223'];

const CUT = '2020-12-01'; // 多留一年预热(252根)，实际回测窗口落在 2021-12 起

function show(tag: string, m: any) {
  console.log(
    `\n【${tag}】${m.startDate} → ${m.endDate}｜${m.rebalanceCount} 次再平衡｜基准=${m.benchmarkName}(${m.benchmarkAvailable})`,
  );
  for (const [k, label] of [
    ['carver', '卡弗策略'],
    ['equalWeight', '等权持有'],
    ['csi300', '沪深300'],
  ] as const) {
    const s = m[k];
    if (!s) continue;
    console.log(
      `  ${label}\t年化 ${s.cagrPct.toFixed(2)}%\t波动 ${s.annVolPct.toFixed(2)}%\t夏普 ${s.sharpe.toFixed(2)}` +
        `\t索提诺 ${s.sortino.toFixed(2)}\t回撤 ${s.maxDrawdownPct.toFixed(2)}%\tCalmar ${s.calmar.toFixed(2)}` +
        `\t胜率 ${(s.winRatePct ?? 0).toFixed(1)}%`,
    );
  }
}

function trim(i: AShareInstrument, cut: string): AShareInstrument | null {
  const bars = (i as any).bars.filter((b: any) => b.tradeDate >= cut);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  return {
    ...i,
    bars,
    currentPrice: last.close,
    preClose: last.preClose,
    changePct: last.changePct,
    dailyATR: last.atr20 ?? last.close * 0.02,
    barsCount: bars.length,
    lastBarDate: last.tradeDate,
  } as AShareInstrument;
}

function run(legs: AShareInstrument[], settings: any, bench?: AShareInstrument) {
  const w = 1 / legs.length;
  return runRealBacktest(
    legs.map((i) => ({ ...i, riskBudgetWeight: w })),
    settings,
    bench ? { benchmark: bench } : {},
  );
}

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i) => !i.syntheticBars);
  const byId = new Map(clean.map((i) => [i.id, i]));

  console.log(`池内 ${clean.length} 只（已剔 syntheticBars）`);
  console.log(`\n腿数据起点（裁剪前）：`);
  for (const id of CUSTOM11) {
    const i = byId.get(id);
    if (!i) {
      console.log(`  ✗ ${id} 缺失`);
      continue;
    }
    const b = (i as any).bars;
    console.log(`  ${id} ${(i.name || '').padEnd(14)} ${String(b.length).padStart(5)} 根  ${b[0].tradeDate} → ${b[b.length - 1].tradeDate}`);
  }

  const settings = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };
  const csiRaw = byId.get('510300');
  const bench = csiRaw ? trim(csiRaw, CUT) : undefined;

  // ---------- 近五年窗口 ----------
  const custom = CUSTOM11.map((id) => byId.get(id)).filter(Boolean) as AShareInstrument[];
  const trimmed = custom.map((i) => trim(i, CUT)).filter(Boolean) as AShareInstrument[];
  if (trimmed.length !== CUSTOM11.length) {
    console.error(`\n⚠️ 裁剪后腿不全：${trimmed.length}/${CUSTOM11.length}，退出`);
    console.log('  缺失：', CUSTOM11.filter((id) => !trimmed.find((t) => t.id === id)).join(','));
    return;
  }

  console.log(`\n=== 近五年（预热自 ${CUT}，11 腿等权 1/11）===`);
  const A = run(trimmed, settings, bench || undefined);
  show('A · 自选11腿 · 卡弗', A.metrics);

  // 九腿同窗口对照
  const nine = NINE.map((id) => byId.get(id)).filter(Boolean) as AShareInstrument[];
  const nineT = nine.map((i) => trim(i, CUT)).filter(Boolean) as AShareInstrument[];
  if (nineT.length === NINE.length) {
    const B = run(nineT, settings, bench || undefined);
    show('B · 项目九腿 · 同窗口（对照）', B.metrics);
  }

  // ---------- 边际：去掉某腿 ----------
  console.log(`\n=== 边际检验：11 腿中各去掉一只（看谁在贡献/拖累）===`);
  const base = A.metrics.carver;
  for (const dropId of CUSTOM11) {
    const sub = trimmed.filter((i) => i.id !== dropId);
    const nm = byId.get(dropId)?.name || dropId;
    const r = run(sub, settings, bench || undefined);
    const c = r.metrics.carver;
    const dc = c.cagrPct - base.cagrPct;
    const ds = c.sharpe - base.sharpe;
    const dd = c.maxDrawdownPct - base.maxDrawdownPct;
    console.log(
      `  去掉 ${dropId} ${nm.padEnd(12)} → 年化 ${c.cagrPct.toFixed(2)}% (${dc >= 0 ? '+' : ''}${dc.toFixed(2)}pt)` +
        `\t夏普 ${c.sharpe.toFixed(2)} (${ds >= 0 ? '+' : ''}${ds.toFixed(2)})` +
        `\t回撤 ${c.maxDrawdownPct.toFixed(2)}% (${dd >= 0 ? '+' : ''}${dd.toFixed(2)}pt)`,
    );
  }
}

main().catch((e) => {
  console.error('回测失败：', e);
  process.exit(1);
});
