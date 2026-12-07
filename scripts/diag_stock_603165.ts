/**
 * 只读诊断：用项目同款口径评估任意个股（当前目标 603165 荣晟环保）。
 * - 腾讯 hfq 定稿口径拉真实 K 线（end 槽带定稿日期，避免未定稿假跳变）
 * - EWMAC 三尺度 / 年化波动(120d) / ATR20 / MA250 / 区间涨跌 —— 与 carverEngine / realData 同算法
 * - 与三个默认组合逐腿按交易日对齐算 60d 相关性，看纳入后 ρ 与 IDM 的变化
 * 不写盘、不改 store、不晋升 parquet。
 * 跑法: npx tsx scripts/diag_stock_603165.ts
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';
import { loadRealUniverse } from '../src/services/realData';
import { DEFAULT_BUNDLES, resolveUniverseDetailed } from '../src/services/bundles';
import { calculatePearsonCorrelation, computeCarverIDM } from '../src/services/correlationEngine';
import { IDM_CORRELATION_WINDOW } from '../src/services/carverEngine';

const TARGET = { code: '603165', name: '荣晟环保', marketPrice: 10.67 };
const CAP = 1.80;

type Bar = { date: string; close: number; high: number; low: number };

const ema = (v: number[], span: number) => {
  const a = 2 / (span + 1);
  const out = [v[0]];
  for (let i = 1; i < v.length; i++) out.push(a * v[i] + (1 - a) * out[i - 1]);
  return out;
};
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
function stdSample(v: number[]): number {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}
function ewmac(cl: number[], fast: number, slow: number, atr: number) {
  if (cl.length < slow) return 0;
  const f = ema(cl, fast), s = ema(cl, slow);
  const diff = f[f.length - 1] - s[s.length - 1];
  const ratio = atr / cl[cl.length - 1];
  const useAtr = ratio > 0.25 ? cl[cl.length - 1] * 0.02 : Math.max(0.001, atr);
  return Math.max(-20, Math.min(20, Number(((diff / useAtr) * 4.2).toFixed(1))));
}
function label(s: number) {
  if (s >= 15) return '强烈看多';
  if (s >= 6) return '看多';
  if (s >= 2) return '偏多';
  if (s > -2) return '中性';
  if (s > -6) return '偏空';
  if (s > -15) return '看空';
  return '强烈看空';
}
function atr20Of(bars: Bar[]): number {
  const cl = bars.map(b => b.close);
  const tr: number[] = [0];
  for (let i = 1; i < cl.length; i++) {
    const pc = cl[i - 1];
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
  }
  return mean(tr.slice(-20));
}
function logRetMap(bars: Bar[], days: number): Map<string, number> {
  const recent = bars.slice(-(days + 1));
  const m = new Map<string, number>();
  for (let i = 1; i < recent.length; i++) {
    const p = recent[i - 1].close, c = recent[i].close;
    if (p > 0 && c > 0) m.set(recent[i].date, Math.log(c / p));
  }
  return m;
}
function corrAligned(a: Map<string, number>, b: Map<string, number>): number {
  const xs: number[] = [], ys: number[] = [];
  a.forEach((v, d) => { const w = b.get(d); if (w !== undefined) { xs.push(v); ys.push(w); } });
  return calculatePearsonCorrelation(xs, ys);
}
function avgPairCorr(maps: Map<string, number>[]): number {
  const cs: number[] = [];
  for (let i = 0; i < maps.length; i++) for (let j = i + 1; j < maps.length; j++) cs.push(corrAligned(maps[i], maps[j]));
  return mean(cs);
}

(async () => {
  // 1) 拉目标真实 K 线（定稿 end 槽）
  let rows: any[] = [];
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetchTencentHfqDaily(TARGET.code, 500);
      if (r?.length > 250) { rows = r; break; }
    } catch (e: any) { console.error(`拉取重试 ${k + 1}: ${e?.message ?? e}`); }
    await new Promise(res => setTimeout(res, 900));
  }
  if (rows.length < 250) { console.error(`FAIL: 仅拿到 ${rows.length} 根 K 线`); process.exit(1); }
  const bars: Bar[] = rows.map(r => ({ date: r.tradeDate, close: r.close, high: r.high, low: r.low }));
  const cl = bars.map(b => b.close);
  const n = cl.length;

  // 2) 项目同款单票指标
  const retStart = Math.max(1, n - 121);
  const rets: number[] = [];
  for (let i = retStart; i < n; i++) rets.push((cl[i] - cl[i - 1]) / cl[i - 1]);
  const annVol = Number((stdSample(rets) * Math.sqrt(250)).toFixed(4));
  const atr = atr20Of(bars);
  const e8 = ewmac(cl, 8, 32, atr), e16 = ewmac(cl, 16, 64, atr), e32 = ewmac(cl, 32, 128, atr);
  const composite = Number((e8 * 0.4 + e16 * 0.35 + e32 * 0.25).toFixed(1));
  const ma250 = mean(cl.slice(-250));
  const chg = (d: number) => Number((((cl[n - 1] / cl[n - 1 - d]) - 1) * 100).toFixed(1));
  const hfqLast = cl[n - 1];

  console.log('========== 603165 项目口径单票快照 ==========');
  console.log(`数据源: 腾讯 hfq 定稿 | 末根: ${bars[n - 1].date} | 根数: ${n}`);
  console.log(`hfq末收(后复权): ${hfqLast.toFixed(2)}  | 市价(2026-12-07收盘): ${TARGET.marketPrice}`);
  console.log(`年化波动率(120d样本std×√250): ${(annVol * 100).toFixed(2)}%`);
  console.log(`ATR20(hfq口径): ${atr.toFixed(2)}  (占价 ${(atr / hfqLast * 100).toFixed(2)}%)`);
  console.log(`EWMAC: e8/32=${e8}  e16/64=${e16}  e32/128=${e32}  composite=${composite} → ${label(composite)}`);
  console.log(`MA250(hfq)=${ma250.toFixed(2)}  价格在MA250 ${cl[n - 1] > ma250 ? '上方' : '下方'} (${((cl[n-1]/ma250-1)*100).toFixed(1)}%)`);
  console.log(`区间涨跌: 5d=${chg(5)}%  20d=${chg(20)}%  60d=${chg(60)}%  120d=${chg(120)}%`);

  // 3) 与三个默认组合的相关性 / IDM 影响
  const catalog = await loadRealUniverse();
  const targetMap = logRetMap(bars, IDM_CORRELATION_WINDOW);
  console.log(`\n========== 与默认组合关系（${IDM_CORRELATION_WINDOW}d 对数收益，按交易日对齐）==========`);
  for (const b of DEFAULT_BUNDLES) {
    const legs = resolveUniverseDetailed(catalog, b).universe
      .filter((i: any) => !i.syntheticBars && i.bars?.length > IDM_CORRELATION_WINDOW + 1);
    const maps = legs.map((i: any) => logRetMap(
      i.bars.map((x: any) => ({ date: x.tradeDate, close: x.close, high: x.high, low: x.low })),
      IDM_CORRELATION_WINDOW,
    ));
    const rhoBase = avgPairCorr(maps);
    const idmBase = Math.min(CAP, computeCarverIDM(maps.length, rhoBase));

    const pairCorrs = legs.map((i: any, k: number) => ({ name: i.name, code: i.id, r: corrAligned(targetMap, maps[k]) }));
    const avgR = mean(pairCorrs.map(p => p.r));
    const rhoNew = avgPairCorr([...maps, targetMap]);
    const idmNew = Math.min(CAP, computeCarverIDM(maps.length + 1, rhoNew));

    const sorted = [...pairCorrs].sort((a, b2) => a.r - b2.r);
    console.log(`\n【${b.id}】${maps.length}腿  原ρ=${rhoBase.toFixed(3)} 原IDM=${idmBase.toFixed(2)}`);
    console.log(`  603165 与各腿平均ρ=${avgR.toFixed(3)} | 纳入后ρ=${rhoNew.toFixed(3)} IDM=${idmNew.toFixed(2)} (${idmNew === idmBase ? '不变' : (idmNew > idmBase ? '↑分散改善' : '↓分散变差')})`);
    console.log(`  最互补: ${sorted.slice(0, 3).map(p => `${p.name}(${p.code}) ${p.r.toFixed(2)}`).join('  ')}`);
    console.log(`  最拥挤: ${sorted.slice(-3).map(p => `${p.name}(${p.code}) ${p.r.toFixed(2)}`).join('  ')}`);
  }
  console.log('\n（只读诊断，未写任何数据文件）');
})().catch(e => { console.error(e); process.exit(1); });
