/**
 * 近两年（2025-01 ~ 2026-12）沪深300 卡弗仓位月度快照 + 能否躲过 2026-07 大跌
 * 用法：node_modules/.bin/tsx scripts/hs300_2026_july.ts
 */
const CAP = 1_000_000, TARGET_VOL = 0.18, WEIGHT = 1 / 9, IDM = 1.8, BUFFER = 0.12;
const emaArr = (x: number[], n: number) => {
  const k = 2 / (n + 1);
  const out = [x[0]];
  for (const v of x.slice(1)) out.push(v * k + out[out.length - 1] * (1 - k));
  return out;
};
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };

async function main() {
  const u = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh000300&scale=240&ma=no&datalen=1200';
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  const raw: any[] = (await r.json()) as any;
  const b = raw.map((x) => ({ d: x.day as string, c: +x.close, h: +x.high, l: +x.low }));
  const c = b.map((x) => x.c);
  const tr: number[] = [];
  for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - c[i - 1]), Math.abs(b[i].l - c[i - 1])));
  const e8 = emaArr(c, 8), e32 = emaArr(c, 32), e16 = emaArr(c, 16), e64 = emaArr(c, 64), e128 = emaArr(c, 128);
  const dcv = (CAP * TARGET_VOL) / Math.sqrt(250);

  type Rec = { i: number; d: string; price: number; s1: number; s2: number; s3: number; sc: number; mult: number; vol: number; w: number };
  const recs: Rec[] = [];
  for (let i = 300; i < b.length; i++) {
    const atr = mean(tr.slice(i - 20, i));
    const s1 = Math.max(-20, Math.min(20, ((e8[i] - e32[i]) / atr) * 4.2));
    const s2 = Math.max(-20, Math.min(20, ((e16[i] - e64[i]) / atr) * 4.2));
    const s3 = Math.max(-20, Math.min(20, ((e32[i] - e128[i]) / atr) * 4.2));
    const sc = 0.4 * s1 + 0.35 * s2 + 0.25 * s3;
    const mult = Math.max(0, Math.min(2, (sc + 20) / 20));
    const rets = c.slice(i - 20, i + 1).map((v, k, arr) => (k ? Math.log(v / arr[k - 1]) : 0)).slice(1);
    const vol = Math.max(0.01, sd(rets) * Math.sqrt(250));
    const w = ((dcv * WEIGHT * IDM * Math.sqrt(250)) / (vol * CAP)) * mult;
    recs.push({ i, d: b[i].d, price: c[i], s1, s2, s3, sc, mult, vol, w });
  }

  // 月度快照（每月最后一个交易日）
  console.log('  月份末     价格    8/32   16/64  32/128   标量  乘数   波动   目标占比');
  const seen = new Set<string>();
  const monthly: Rec[] = [];
  for (const x of recs) {
    const m = x.d.slice(0, 7);
    if (seen.has(m)) { monthly[monthly.length - 1] = x; } else { seen.add(m); monthly.push(x); }
  }
  for (const x of monthly.filter((x) => x.d >= '2025-01')) {
    console.log(`  ${x.d}  ${x.price.toFixed(0).padStart(6)}  ${x.s1.toFixed(1).padStart(6)} ${x.s2.toFixed(1).padStart(6)} ${x.s3.toFixed(1).padStart(6)}  ${x.sc.toFixed(1).padStart(6)} ${x.mult.toFixed(2).padStart(5)}  ${(x.vol * 100).toFixed(0).padStart(4)}%  ${(x.w * 100).toFixed(2).padStart(6)}%`);
  }

  // 模拟：2025-01-02 起，初始按策略目标配仓，之后每 21 个交易日再平衡一次（含 12% 缓冲带）
  const startIdx = recs.findIndex((x) => x.d >= '2025-01-02');
  let equity = 1, shares = 0, cash = CAP;
  let heldW = 0;
  let lastReb = startIdx;
  let peak = 1, mdd = 0;
  const mddRows: { d: string; eq: number; dd: number; w: number }[] = [];
  const first = recs[startIdx];
  shares = (first.w * CAP) / first.price; cash = CAP - shares * first.price; heldW = first.w;

  for (let k = startIdx + 1; k < recs.length; k++) {
    const x = recs[k];
    equity = (shares * x.price + cash) / CAP;
    peak = Math.max(peak, equity);
    const dd = equity / peak - 1;
    if (dd < mdd) mdd = dd;
    mddRows.push({ d: x.d, eq: equity, dd, w: heldW });
    // 月度再平衡 + 缓冲带
    if (k - lastReb >= 21) {
      const curW = (shares * x.price) / (shares * x.price + cash);
      if (Math.abs(x.w - curW) > BUFFER * Math.max(x.w, 0.02)) {
        const targetVal = x.w * CAP * equity;
        shares = targetVal / x.price;
        cash = CAP * equity - targetVal;
        heldW = x.w;
      }
      lastReb = k;
    }
  }
  const last = recs[recs.length - 1];
  const finalEq = (shares * last.price + cash) / CAP;
  console.log(`\n模拟（2025-01-02 → ${last.d}，21 个交易日再平衡 + 12% 缓冲带，仅沪深300 单腿）：`);
  console.log(`  策略净值 ${finalEq.toFixed(4)}｜期间最大回撤 ${(mdd * 100).toFixed(2)}%`);

  // 对照：恒定持有当前目标仓位 10.21%
  const wFix = last.w;
  console.log(`  对照·恒定 ${(wFix * 100).toFixed(1)}% 仓位净值 ${((wFix * (last.price / first.price) + (1 - wFix))).toFixed(4)}｜满仓净值 ${(last.price / first.price).toFixed(4)}`);

  // 2026-07 前后的仓位轨迹
  console.log('\n2026-06-20 ~ 2026-08-10 仓位轨迹：');
  for (const x of recs.filter((x) => x.d >= '2026-06-20' && x.d <= '2026-08-10')) {
    if (x.d.slice(8) % 3 === '0' || x.d === '2026-07-31' || x.d === '2026-06-30')
      console.log(`  ${x.d}  价 ${x.price.toFixed(0).padStart(5)}  标量 ${x.sc.toFixed(1).padStart(6)}  乘数 ${x.mult.toFixed(2)}  波动 ${(x.vol * 100).toFixed(0)}%  目标 ${(x.w * 100).toFixed(2)}%`);
  }

  // 7 月跌幅区间
  const jun = recs.find((x) => x.d >= '2026-06-30')!;
  const jul = recs.find((x) => x.d >= '2026-07-31')!;
  console.log(`\n2026-06-30 → 2026-07-31：沪深300 ${(((jul.price / jun.price) - 1) * 100).toFixed(2)}%｜目标仓位 ${(jun.w * 100).toFixed(2)}% → ${(jul.w * 100).toFixed(2)}%`);
}

main().catch((e) => { console.error(e); process.exit(1); });
