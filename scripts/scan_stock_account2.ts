/**
 * 账户2（75%债券+25%纳指）的个股候选扫描
 * 输出：当前标量、MA250、20日涨幅，以及与 511010/511220/513100 的60日相关性
 *
 * 相关性的关键意义：这个账户已经 74.6% 押注利率，配个股必须避开"另一个利率敏感资产"。
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';

const alpha = (s: number) => 2 / (s + 1);
function emaLast(v: number[], span: number) {
  const a = alpha(span);
  let e = v[0];
  for (let i = 1; i < v.length; i++) e = a * v[i] + (1 - a) * e;
  return e;
}
function atr20(c: number[], h: number[], l: number[]) {
  const tr = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const pc = c[i - 1];
    tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc)));
  }
  const w = tr.slice(-20);
  return w.reduce((a, b) => a + b, 0) / w.length;
}
function scalar(c: number[], h: number[], l: number[]) {
  const atr = atr20(c, h, l);
  if (!(atr > 0)) return 0;
  const f = (fa: number, sl: number) => {
    const d = emaLast(c, fa) - emaLast(c, sl);
    return Math.max(-20, Math.min(20, Number(((d / atr) * 4.2).toFixed(1))));
  };
  return Number((f(8, 32) * 0.4 + f(16, 64) * 0.35 + f(32, 128) * 0.25).toFixed(1));
}
function pearson(x: number[], y: number[]) {
  const n = Math.min(x.length, y.length);
  const a = x.slice(-n), b = y.slice(-n);
  const mx = a.reduce((s, v) => s + v, 0) / n;
  const my = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - mx) * (b[i] - my);
    dx += (a[i] - mx) ** 2;
    dy += (b[i] - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
}

const REF = [
  { code: '511010', name: '国债' },
  { code: '511220', name: '城投' },
  { code: '513100', name: '纳指' },
];
const CAND = [
  { code: '600900', name: '长江电力', chg: 0.0006 },
  { code: '601288', name: '农业银行', chg: 0.0000 },
  { code: '600036', name: '招商银行', chg: 0.0019 },
  { code: '601985', name: '中国核电', chg: 0.0114 },
  { code: '600941', name: '中国移动', chg: 0.0122 },
  { code: '601398', name: '工商银行', chg: 0.0022 },
  { code: '600028', name: '中国石化', chg: 0.0196 },
  { code: '601088', name: '中国神华', chg: -0.0038 },
  { code: '601919', name: '中远海控', chg: 0.0154 },
  { code: '000333', name: '美的集团', chg: -0.0021 },
  { code: '002714', name: '牧原股份', chg: 0.0133 },
];

type Row = { code: string; name: string; closes: number[]; highs: number[]; lows: number[] };

async function fetchOne(code: string, name: string): Promise<Row | null> {
  for (let k = 0; k < 3; k++) {
    try {
      const rows = await fetchTencentHfqDaily(code, 400);
      if (rows.length > 200) {
        return { code, name, closes: rows.map((r: any) => r.close), highs: rows.map((r: any) => r.high), lows: rows.map((r: any) => r.low) };
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 700));
  }
  return null;
}
function rets(c: number[]) {
  const out: number[] = [];
  for (let i = 1; i < c.length; i++) out.push(c[i] / c[i - 1] - 1);
  return out;
}

async function main() {
  const refs: Row[] = [];
  for (const r of REF) {
    const got = await fetchOne(r.code, r.name);
    if (got) refs.push(got);
  }

  console.log('标的\t\t标量\tMA250\t20日\tρ国债\tρ城投\tρ纳指\t最大ρ');
  const scored: { name: string; s: number; maxRho: number; above: boolean; note: string }[] = [];

  for (const cd of CAND) {
    const row = await fetchOne(cd.code, cd.name);
    if (!row) { console.log(`${cd.name} 数据不足`); continue; }
    const c = row.closes.slice(), h = row.highs.slice(), l = row.lows.slice();
    const ranges = h.slice(-60).map((x, i) => (x - l[l.length - 60 + i]) / c[c.length - 60 + i]).sort((a, b) => a - b);
    const med = ranges[Math.floor(ranges.length / 2)];
    const px = c[c.length - 1] * (1 + cd.chg);
    c.push(px); h.push(px * (1 + med / 2)); l.push(px * (1 - med / 2));

    const s = scalar(c, h, l);
    const ma250 = c.slice(-250).reduce((a, b) => a + b, 0) / 250;
    const above = px > ma250;
    const chg20 = (px / c[c.length - 22] - 1) * 100;
    const myRet = rets(c).slice(-60);

    const rhos = refs.map((r) => pearson(myRet, rets(r.closes).slice(-60)));
    while (rhos.length < 3) rhos.push(0);
    const maxRho = Math.max(...rhos.map(Math.abs));

    const note = s >= 2 && above && maxRho < 0.4 ? '★ 双条件+低相关'
      : s >= 2 && above ? '✅ 双条件但相关高'
      : s > 0 ? '🟡 标量弱正' : '❌ 标量为负';
    console.log(`${cd.name.padEnd(10)}\t${s > 0 ? '+' : ''}${s}\t${above ? '✅' : '❌'}\t${chg20 > 0 ? '+' : ''}${chg20.toFixed(1)}%\t${rhos[0].toFixed(2)}\t${rhos[1].toFixed(2)}\t${rhos[2].toFixed(2)}\t${maxRho.toFixed(2)}\t${note}`);
    scored.push({ name: cd.name, s, maxRho, above, note });
  }
}

main();
