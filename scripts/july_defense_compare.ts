/**
 * 单腿卡弗「能否躲过 2026-07 大跌」对照：沪深300 vs 科创50
 * 用法：node_modules/.bin/tsx scripts/july_defense_compare.ts
 */
const CAP = 1_000_000, TARGET_VOL = 0.18, WEIGHT = 1 / 9, IDM = 1.8, BUFFER = 0.12, REBAL = 21;
const emaArr = (x: number[], n: number) => {
  const k = 2 / (n + 1); const out = [x[0]];
  for (const v of x.slice(1)) out.push(v * k + out[out.length - 1] * (1 - k));
  return out;
};
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };

async function load(sym: string) {
  const u = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=1200`;
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  const raw: any[] = (await r.json()) as any;
  return raw.map((x) => ({ d: x.day as string, c: +x.close, h: +x.high, l: +x.low }));
}

type Rec = { d: string; price: number; s1: number; s2: number; s3: number; sc: number; mult: number; vol: number; w: number };

function build(b: { d: string; c: number; h: number; l: number }[]): Rec[] {
  const c = b.map((x) => x.c);
  const tr: number[] = [];
  for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - c[i - 1]), Math.abs(b[i].l - c[i - 1])));
  const e8 = emaArr(c, 8), e32 = emaArr(c, 32), e16 = emaArr(c, 16), e64 = emaArr(c, 64), e128 = emaArr(c, 128);
  const dcv = (CAP * TARGET_VOL) / Math.sqrt(250);
  const out: Rec[] = [];
  for (let i = 300; i < b.length; i++) {
    const atr = mean(tr.slice(i - 20, i));
    const s1 = Math.max(-20, Math.min(20, ((e8[i] - e32[i]) / atr) * 4.2));
    const s2 = Math.max(-20, Math.min(20, ((e16[i] - e64[i]) / atr) * 4.2));
    const s3 = Math.max(-20, Math.min(20, ((e32[i] - e128[i]) / atr) * 4.2));
    const sc = 0.4 * s1 + 0.35 * s2 + 0.25 * s3;
    const mult = Math.max(0, Math.min(2, (sc + 20) / 20));
    const rets = c.slice(i - 20, i + 1).map((v, k, arr) => (k ? Math.log(v / arr[k - 1]) : 0)).slice(1);
    const vol = Math.max(0.01, sd(rets) * Math.sqrt(250));
    out.push({ d: b[i].d, price: c[i], s1, s2, s3, sc, mult, vol, w: ((dcv * WEIGHT * IDM * Math.sqrt(250)) / (vol * CAP)) * mult });
  }
  return out;
}

function simulate(recs: Rec[]) {
  const s = recs.findIndex((x) => x.d >= '2025-01-02');
  const f = recs[s];
  let shares = (f.w * CAP) / f.price, cash = CAP - shares * f.price, eq = 1, peak = 1, mdd = 0, lastReb = s;
  let maxW = f.w, minW = f.w;
  for (let k = s + 1; k < recs.length; k++) {
    const x = recs[k];
    eq = (shares * x.price + cash) / CAP;
    peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1);
    if (k - lastReb >= REBAL) {
      const curW = (shares * x.price) / (shares * x.price + cash);
      if (Math.abs(x.w - curW) > BUFFER * Math.max(x.w, 0.02)) {
        shares = (x.w * CAP * eq) / x.price; cash = CAP * eq - shares * x.price;
      }
      lastReb = k;
    }
    maxW = Math.max(maxW, x.w); minW = Math.min(minW, x.w);
  }
  const last = recs[recs.length - 1];
  return { eq: (shares * last.price + cash) / CAP, mdd, maxW, minW, buyHold: last.price / f.price };
}

async function main() {
  const targets: [string, string][] = [['sh000300', '沪深300'], ['sh000688', '科创50']];
  const data: Record<string, Rec[]> = {};
  for (const [sym, name] of targets) {
    data[name] = build(await load(sym));
    await new Promise((r) => setTimeout(r, 1500));
  }

  // 2026-07 前后 + 近两年关键月末
  const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-12'];
  console.log('月末        沪深300 标量/乘数/波动/仓位        科创50 标量/乘数/波动/仓位');
  for (const m of months) {
    const cells: string[] = [];
    for (const [, name] of targets) {
      const rs = data[name].filter((x) => x.d.startsWith(m));
      if (!rs.length) { cells.push('—'); continue; }
      const x = rs[rs.length - 1];
      cells.push(`${x.d.slice(5)} 价${x.price.toFixed(0)} 标量${x.sc.toFixed(1).padStart(6)} 乘${x.mult.toFixed(2)} 波动${(x.vol * 100).toFixed(0).padStart(3)}% 仓${(x.w * 100).toFixed(1).padStart(5)}%`);
    }
    console.log(`  ${m}  ${cells.join('   |   ')}`);
  }

  console.log('\n=== 2026-07 单月跌幅 vs 当时仓位 ===');
  for (const [, name] of targets) {
    const rs = data[name];
    const jun = rs.filter((x) => x.d <= '2026-06-30').at(-1)!;
    const jul = rs.filter((x) => x.d <= '2026-07-31').at(-1)!;
    const ret = jul.price / jun.price - 1;
    console.log(`  ${name}: 7月 ${(ret * 100).toFixed(2)}%｜6月末仓位 ${(jun.w * 100).toFixed(2)}%｜单腿亏损 ${(ret * jun.w * 100).toFixed(2)}%｜满仓亏损 ${(ret * 100).toFixed(2)}%｜躲掉 ${((1 - jun.w) * 100).toFixed(0)}%`);
  }

  console.log('\n=== 2025-01-02 → 2026-12-09 模拟（21日再平衡 + 12% 缓冲带）===');
  console.log('  标的      策略净值   最大回撤    满仓净值   仓位区间');
  for (const [, name] of targets) {
    const r = simulate(data[name]);
    console.log(`  ${name.padEnd(8)}  ${r.eq.toFixed(4)}   ${(r.mdd * 100).toFixed(2).padStart(7)}%   ${r.buyHold.toFixed(4)}   ${(r.minW * 100).toFixed(1)}% ~ ${(r.maxW * 100).toFixed(1)}%`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
