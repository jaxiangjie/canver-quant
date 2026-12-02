/**
 * 当前标量快照：拉腾讯 hfq 历史（截至上一交易日），再按今日实时涨幅追加一根，
 * 重算与生产同口径的 EWMAC composite scalar + MA250 状态。
 *
 * 关键：标量对标度不变（整条序列同比例缩放不影响结果），所以不必精确换算复权因子，
 * 只要追加那根的相对幅度正确即可。
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';

const alpha = (span: number) => 2 / (span + 1);
function emaLast(v: number[], span: number): number {
  const a = alpha(span);
  let e = v[0];
  for (let i = 1; i < v.length; i++) e = a * v[i] + (1 - a) * e;
  return e;
}
function atr20(c: number[], h: number[], l: number[]): number {
  const tr: number[] = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const pc = c[i - 1];
    tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc)));
  }
  const w = tr.slice(-20);
  return w.reduce((a, b) => a + b, 0) / w.length;
}
function scalar(c: number[], h: number[], l: number[]): number {
  const atr = atr20(c, h, l);
  if (!(atr > 0)) return 0;
  const f = (fast: number, slow: number) => {
    const d = emaLast(c, fast) - emaLast(c, slow);
    return Math.max(-20, Math.min(20, Number(((d / atr) * 4.2).toFixed(1))));
  };
  return Number((f(8, 32) * 0.4 + f(16, 64) * 0.35 + f(32, 128) * 0.25).toFixed(1));
}

// 今日实时涨幅（11:30 上午收盘快照）
const TARGETS = [
  { code: '513180', name: '恒科ETF', chg: -0.02838 },
];

async function main() {
  console.log('标的\t\t当前标量\tMA250\t近20日\t判定');
  for (const t of TARGETS) {
    let rows: any[] = [];
    for (let k = 0; k < 3; k++) {
      try { rows = await fetchTencentHfqDaily(t.code, 400); if (rows.length > 200) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 700));
    }
    if (rows.length < 200) { console.log(`${t.name}\t数据不足(${rows.length})`); continue; }

    const c = rows.map((r) => r.close);
    const h = rows.map((r) => r.high);
    const l = rows.map((r) => r.low);
    const ranges = rows.slice(-60).map((r) => (r.high - r.low) / r.close).sort((a, b) => a - b);
    const med = ranges[Math.floor(ranges.length / 2)];

    // 追加今日
    const px = c[c.length - 1] * (1 + t.chg);
    c.push(px); h.push(px * (1 + med / 2)); l.push(px * (1 - med / 2));

    const s = scalar(c, h, l);
    const ma250 = c.slice(-250).reduce((a, b) => a + b, 0) / 250;
    const aboveMA = px > ma250;
    const chg20 = (px / c[c.length - 22] - 1) * 100;
    const tag = s >= 2 && aboveMA ? '✅ 双条件满足'
      : s > 0 && aboveMA ? '🟡 标量正+过线'
      : s >= 2 ? '🟠 标量正但破线'
      : '❌ 不满足';
    console.log(`${t.name.padEnd(10)}\t${(s > 0 ? '+' : '') + s}${' '.repeat(Math.max(0, 8 - String(s).length))}\t${aboveMA ? '✅' : '❌'}\t${chg20 > 0 ? '+' : ''}${chg20.toFixed(1)}%\t${tag}`);
  }
}

main();
