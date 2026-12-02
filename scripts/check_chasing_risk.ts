/**
 * 回答"涨多了还敢不敢买"：对长江电力/中远海控做三件事
 * 1) 多周期涨幅 + 距52周高低点位置
 * 2) 当前标量（含今日实时）
 * 3) 历史条件分布：过去所有"标量≥8"的日子，未来 20/60 个交易日的收益
 *    —— 这是回答"高位还能不能买"的唯一硬证据
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';

const alpha = (s: number) => 2 / (s + 1);
function emaArr(v: number[], span: number): number[] {
  const a = alpha(span);
  const out = [v[0]];
  for (let i = 1; i < v.length; i++) out.push(a * v[i] + (1 - a) * out[i - 1]);
  return out;
}
function atrArr(c: number[], h: number[], l: number[], win = 20): number[] {
  const tr: number[] = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const pc = c[i - 1];
    tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc)));
  }
  // 滚动均值 ATR（够用）
  const out: number[] = [];
  for (let i = 0; i < c.length; i++) {
    if (i < win) { out.push(NaN); continue; }
    let s = 0;
    for (let k = i - win + 1; k <= i; k++) s += tr[k];
    out.push(s / win);
  }
  return out;
}
function scalarSeries(c: number[], h: number[], l: number[]): number[] {
  const e8 = emaArr(c, 8), e32 = emaArr(c, 32);
  const e16 = emaArr(c, 16), e64 = emaArr(c, 64);
  const e32b = emaArr(c, 32), e128 = emaArr(c, 128);
  const atr = atrArr(c, h, l);
  const out: number[] = [];
  for (let i = 0; i < c.length; i++) {
    if (!(atr[i] > 0)) { out.push(NaN); continue; }
    const f = (ef: number, es: number) =>
      Math.max(-20, Math.min(20, Number((((ef - es) / atr[i]) * 4.2).toFixed(1))));
    const s = f(e8[i], e32[i]) * 0.4 + f(e16[i], e64[i]) * 0.35 + f(e32b[i], e128[i]) * 0.25;
    out.push(Number(s.toFixed(1)));
  }
  return out;
}
function pct(a: number, b: number) { return ((a / b - 1) * 100); }

const TARGETS = [
  { code: '600900', name: '长江电力', chg: 0.0006 },
  { code: '601919', name: '中远海控', chg: 0.0154 },
];

async function main() {
  for (const t of TARGETS) {
    let rows: any[] = [];
    for (let k = 0; k < 3; k++) {
      try { rows = await fetchTencentHfqDaily(t.code, 3000); if (rows.length > 600) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 800));
    }
    if (rows.length < 600) { console.log(`${t.name} 数据不足 ${rows.length}`); continue; }

    const c = rows.map((r) => r.close);
    const h = rows.map((r) => r.high);
    const l = rows.map((r) => r.low);
    const n = c.length;
    const last = c[n - 1];
    const px = last * (1 + t.chg);
    const sc = scalarSeries(c, h, l);
    const cur = sc[n - 1];

    console.log(`\n==================== ${t.name} ${t.code} ====================`);
    console.log(`历史 ${rows.length} 根 | ${rows[0].tradeDate} → ${rows[n - 1].tradeDate} | 今日实时涨幅 ${(t.chg * 100).toFixed(2)}%`);
    console.log(`\n【涨了多少】`);
    const per = (d: number) => pct(px, c[n - 1 - d]);
    console.log(`  5日 ${per(5).toFixed(1)}% | 20日 ${per(20).toFixed(1)}% | 60日 ${per(60).toFixed(1)}% | 120日 ${per(120).toFixed(1)}% | 250日 ${per(250).toFixed(1)}%`);
    const yr = c.slice(-250);
    const hi = Math.max(...yr), lo = Math.min(...yr);
    console.log(`  52周区间 ${lo.toFixed(2)} ~ ${hi.toFixed(2)} | 当前距高点 ${pct(px, hi).toFixed(1)}% | 距低点 +${pct(px, lo).toFixed(1)}%`);

    console.log(`\n【当前标量】${cur > 0 ? '+' : ''}${cur}`);

    // 历史条件分布：标量 ≥ 8 之后 N 日收益
    console.log(`\n【历史证据：标量≥8 之后的表现】`);
    for (const thr of [8, 10]) {
      for (const fwd of [20, 60]) {
        const rets: number[] = [];
        for (let i = 130; i < n - fwd; i++) {
          if (sc[i] >= thr) rets.push(px0(c[i + fwd]) / px0(c[i]) - 1);
        }
        if (!rets.length) { console.log(`  标量≥${thr} → 未来${fwd}日：样本 0`); continue; }
        rets.sort((a, b) => a - b);
        const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
        const win = rets.filter((v) => v > 0).length / rets.length;
        const med = rets[Math.floor(rets.length / 2)];
        console.log(`  标量≥${thr} → 未来${fwd}日：样本 ${rets.length} | 均值 ${(mean * 100).toFixed(1)}% | 中位 ${(med * 100).toFixed(1)}% | 胜率 ${(win * 100).toFixed(0)}% | 最差 ${(rets[0] * 100).toFixed(1)}% | 最好 ${(rets[rets.length - 1] * 100).toFixed(1)}%`);
      }
    }
    // 对照：全部日期的基准
    for (const fwd of [20, 60]) {
      const rets: number[] = [];
      for (let i = 130; i < n - fwd; i++) rets.push(c[i + fwd] / c[i] - 1);
      const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
      const win = rets.filter((v) => v > 0).length / rets.length;
      console.log(`  （对照）任意日买入 → 未来${fwd}日：样本 ${rets.length} | 均值 ${(mean * 100).toFixed(1)}% | 胜率 ${(win * 100).toFixed(0)}%`);
    }
  }
}
function px0(v: number) { return v > 0 ? v : 1e-9; }

main();
