/**
 * 单腿卡弗「神华能否躲过 2026-06 大跌」检验（与 july_defense_compare 同口径）
 * 1/9 权重、18% 目标波动、IDM 1.8、21 日再平衡 + 12% 缓冲带
 * 用法：node_modules/.bin/tsx scripts/shenhua_june_defense.ts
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
  const u = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=1600`;
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  const raw: any[] = (await r.json()) as any;
  return raw.map((x) => ({ d: x.day as string, c: +x.close, h: +x.high, l: +x.low }));
}

type Rec = { d: string; price: number; s1: number; s2: number; s3: number; sc: number; mult: number; vol: number; w: number; w12: number; atr: number };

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
    out.push({
      d: b[i].d, price: c[i], s1, s2, s3, sc, mult, vol, atr,
      w: ((dcv * WEIGHT * IDM * Math.sqrt(250)) / (vol * CAP)) * mult,
      w12: ((dcv * (1 / 12) * IDM * Math.sqrt(250)) / (vol * CAP)) * mult,
    });
  }
  return out;
}

function simulate(recs: Rec[], from: string, to: string) {
  const s = recs.findIndex((x) => x.d >= from);
  const ei = recs.findIndex((x) => x.d > to);
  const e = ei === -1 ? recs.length - 1 : ei - 1;
  const f = recs[s];
  let shares = (f.w * CAP) / f.price, cash = CAP - shares * f.price, eq = 1, peak = 1, mdd = 0, lastReb = s;
  let maxW = f.w, minW = f.w;
  for (let k = s + 1; k <= e; k++) {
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
  return { eq: (shares * recs[e].price + cash) / CAP, mdd, maxW, minW };
}

async function main() {
  const b = await load('sh601088');
  const recs = build(b);
  const by = (d: string) => recs.find((x) => x.d === d) ?? recs.filter((x) => x.d <= d).at(-1)!;

  console.log('=== 神华 2026 年逐月：月末指标（1/9 权重口径）===');
  console.log('月份      日期        收盘    标量(8/32,16/64,32/128)      乘数   波动   单腿仓位  12腿仓位');
  const months = ['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11','2026-12'];
  for (const m of months) {
    const rs = recs.filter((x) => x.d.startsWith(m));
    if (!rs.length) continue;
    const x = rs[rs.length - 1];
    console.log(`  ${m}  ${x.d}  ${x.price.toFixed(2).padStart(7)}   ${x.sc.toFixed(1).padStart(6)} (${x.s1.toFixed(1)},${x.s2.toFixed(1)},${x.s3.toFixed(1)})   ${x.mult.toFixed(2)}  ${(x.vol*100).toFixed(0).padStart(3)}%   ${(x.w*100).toFixed(1).padStart(5)}%    ${(x.w12*100).toFixed(1).padStart(5)}%`);
  }

  console.log('\n=== 2026-06 逐周（关键日）===');
  console.log('日期        收盘   当日%   标量    乘数   波动   仓位%');
  let prev: Rec | null = null;
  const jun = recs.filter((x) => x.d >= '2026-05-25' && x.d <= '2026-07-10');
  for (let i = 0; i < jun.length; i++) {
    const x = jun[i];
    const p = i ? jun[i - 1] : by('2026-05-22');
    const chg = (x.price / p.price - 1) * 100;
    const show = x.d.endsWith('-01') || x.d.endsWith('-05') || x.d.endsWith('-08') || x.d.endsWith('-10') || x.d.endsWith('-15') || x.d.endsWith('-19') || x.d.endsWith('-22') || x.d.endsWith('-26') || x.d.endsWith('-30') || chg <= -4;
    if (show) console.log(`  ${x.d}  ${x.price.toFixed(2).padStart(7)} ${chg.toFixed(2).padStart(6)}%  ${x.sc.toFixed(1).padStart(6)}  ${x.mult.toFixed(2)}  ${(x.vol*100).toFixed(0).padStart(3)}%  ${(x.w*100).toFixed(1).padStart(5)}%`);
  }

  // 极值
  const junRecs = recs.filter((x) => x.d.startsWith('2026-06'));
  const lo = junRecs.reduce((a, x) => (x.price < a.price ? x : a));
  const maxVol = junRecs.reduce((a, x) => (x.vol > a.vol ? x : a));
  console.log(`\n6月最低收盘 ${lo.d} ${lo.price.toFixed(2)}（距5月末 ${((lo.price/junRecs[0].price-1)*100).toFixed(1)}%）｜6月最高20日波动 ${(maxVol.vol*100).toFixed(0)}% @${maxVol.d}`);

  // 单月对照：2026-06
  console.log('\n=== 2026-06 单月：策略 vs 满仓 ===');
  const mayEnd = recs.filter((x) => x.d <= '2026-05-29').at(-1)!;
  const junEnd = recs.filter((x) => x.d <= '2026-06-30').at(-1)!;
  const retJun = junEnd.price / mayEnd.price - 1;
  console.log(`  5月末收 ${mayEnd.price.toFixed(2)} / 6月末收 ${junEnd.price.toFixed(2)} → 6月 ${(retJun*100).toFixed(2)}%`);
  console.log(`  5月末仓位 ${(mayEnd.w*100).toFixed(1)}%（12腿口径 ${(mayEnd.w12*100).toFixed(1)}%）→ 单腿亏损 ${(retJun*mayEnd.w*100).toFixed(2)}%｜满仓 ${(retJun*100).toFixed(2)}%｜躲掉 ${(100-(retJun*mayEnd.w*100)/Math.abs(retJun*100)*100).toFixed(0)}%`);
  const sJun = simulate(recs, '2026-06-01', '2026-06-30');
  const sMayJun = simulate(recs, '2026-05-01', '2026-06-30');
  const sJunJul = simulate(recs, '2026-06-01', '2026-07-31');
  console.log(`  6月模拟（21日再平衡）: 净值 ${sJun.eq.toFixed(4)}（${((sJun.eq-1)*100).toFixed(2)}%）回撤 ${(sJun.mdd*100).toFixed(2)}%｜满仓 ${((junEnd.price/by('2026-05-29').price-1)*100).toFixed(2)}%`);

  // 前后：5-6月、6-7月
  const p0 = by('2026-05-29').price, pJul = by('2026-07-31').price;
  console.log(`\n=== 5月末→7月末（含7月反弹）：满仓 ${((pJul/p0-1)*100).toFixed(2)}% ===`);
  console.log(`  5-6月(两月) 策略 ${((sMayJun.eq-1)*100).toFixed(2)}% 回撤 ${(sMayJun.mdd*100).toFixed(2)}%｜6-7月 策略 ${((sJunJul.eq-1)*100).toFixed(2)}% 回撤 ${(sJunJul.mdd*100).toFixed(2)}%`);

  // 若按"6月初一次性把仓位降到X"看：6月末 w
  console.log(`\n  6月末仓位 ${(junEnd.w*100).toFixed(1)}%（12腿 ${(junEnd.w12*100).toFixed(1)}%）｜7月末仓位 ${(by('2026-07-31').w*100).toFixed(1)}%`);

  // 日频调仓（无缓冲、每日目标仓位）对照
  let eqD = 1, shD = by('2026-05-29').w * CAP / p0, cashD = CAP - shD * p0;
  for (const x of recs.filter((r) => r.d > '2026-05-29' && r.d <= '2026-06-30')) {
    const v = shD * x.price + cashD; shD = (x.w * v) / x.price; cashD = v - shD * x.price;
  }
  const eqDall = (shD * junEnd.price + cashD) / CAP;
  console.log(`  日频调仓(每日到目标仓) 6月净值 ${eqDall.toFixed(4)}（${((eqDall-1)*100).toFixed(2)}%）`);

  // 2025-06 / 2024-06 等其他6月对照（只给数字）
  console.log('\n=== 其他年份 6 月（单腿口径）===');
  for (const y of ['2023','2024','2025','2026']) {
    const a = recs.filter((x) => x.d <= `${y}-05-31`).at(-1); if (!a) continue;
    const b2 = recs.filter((x) => x.d <= `${y}-06-30`).at(-1)!;
    const r = b2.price / a.price - 1;
    console.log(`  ${y}-06: 涨跌 ${(r*100).toFixed(2).padStart(7)}%｜5月末仓 ${(a.w*100).toFixed(1).padStart(5)}%｜策略多月 ${(r*a.w*100).toFixed(2).padStart(6)}%｜6月末仓 ${(b2.w*100).toFixed(1)}%`);
  }

  console.log('\n=== 2026-01-02 → 2026-12-15 全程（21日再平衡+12%缓冲）===');
  const sAll = simulate(recs, '2026-01-02', '2026-12-15');
  const st = by('2026-01-02'), en = recs[recs.length - 1];
  console.log(`  策略净值 ${sAll.eq.toFixed(4)}（${((sAll.eq-1)*100).toFixed(1)}%） 回撤 ${(sAll.mdd*100).toFixed(1)}%｜满仓 ${(en.price/st.price).toFixed(4)}（${((en.price/st.price-1)*100).toFixed(1)}%）｜仓位区间 ${(sAll.minW*100).toFixed(1)}%~${(sAll.maxW*100).toFixed(1)}%`);

  console.log('\n=== 当前（12-15）===');
  const now = recs[recs.length - 1];
  console.log(`  ${now.d} 收 ${now.price.toFixed(2)} 标量 ${now.sc.toFixed(1)} (${now.s1.toFixed(1)}/${now.s2.toFixed(1)}/${now.s3.toFixed(1)}) 乘数 ${now.mult.toFixed(2)} 波动 ${(now.vol*100).toFixed(0)}% 单腿仓 ${(now.w*100).toFixed(1)}% 12腿仓 ${(now.w12*100).toFixed(1)}%`);
}

main().catch((e) => { console.error(e); process.exit(1); });
