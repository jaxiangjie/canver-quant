/**
 * 沪深300 · 卡弗目标仓位历史序列（找"仓位最低"的时点）
 * 用法：node_modules/.bin/tsx scripts/hs300_min_position.ts
 *
 * 目标市值占比 = 日现金波动 × 权重 × IDM × √250 / (年化波动 × 总资金) × 仓位乘数
 * 其中 乘数 = clamp((标量+20)/20, 0, 2)
 */
const CAP = 1_000_000, TARGET_VOL = 0.18, WEIGHT = 1 / 9, IDM = 1.8, RF = 0.023;
const emaArr = (x: number[], n: number) => {
  const k = 2 / (n + 1);
  const out = [x[0]];
  for (const v of x.slice(1)) out.push(v * k + out[out.length - 1] * (1 - k));
  return out;
};
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };

async function main() {
  const u = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh000300&scale=240&ma=no&datalen=4000';
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  const raw: any[] = (await r.json()) as any;
  const b = raw.map((x) => ({ d: x.day as string, c: +x.close, h: +x.high, l: +x.low }));
  console.log(`样本 ${b.length} 根：${b[0].d} ~ ${b[b.length - 1].d}`);

  const c = b.map((x) => x.c);
  const tr: number[] = [];
  for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - c[i - 1]), Math.abs(b[i].l - c[i - 1])));

  const e8 = emaArr(c, 8), e32 = emaArr(c, 32), e16 = emaArr(c, 16), e64 = emaArr(c, 64), e128 = emaArr(c, 128);
  const dailyTotalCashVol = (CAP * TARGET_VOL) / Math.sqrt(250);
  const recs: { d: string; price: number; scalar: number; mult: number; vol: number; w: number }[] = [];

  for (let i = 300; i < b.length; i++) {
    const atr = mean(tr.slice(i - 20, i));
    const s1 = Math.max(-20, Math.min(20, ((e8[i] - e32[i]) / atr) * 4.2));
    const s2 = Math.max(-20, Math.min(20, ((e16[i] - e64[i]) / atr) * 4.2));
    const s3 = Math.max(-20, Math.min(20, ((e128[i] ? (e32[i] - e128[i]) : 0) / atr) * 4.2));
    const sc = 0.4 * s1 + 0.35 * s2 + 0.25 * s3;
    const mult = Math.max(0, Math.min(2, (sc + 20) / 20));
    const rets = c.slice(i - 20, i + 1).map((v, k, arr) => (k ? Math.log(v / arr[k - 1]) : 0)).slice(1);
    const vol = Math.max(0.01, sd(rets) * Math.sqrt(250));
    const w = ((dailyTotalCashVol * WEIGHT * IDM * Math.sqrt(250)) / (vol * CAP)) * mult;
    recs.push({ d: b[i].d, price: c[i], scalar: sc, mult, vol, w });
  }

  const sorted = [...recs].sort((a, b2) => a.w - b2.w);
  console.log(`\n当前（${recs[recs.length - 1].d}）：标量 ${recs[recs.length - 1].scalar.toFixed(1)}｜乘数 ${recs[recs.length - 1].mult.toFixed(2)}｜波动 ${(recs[recs.length - 1].vol * 100).toFixed(1)}%｜目标占比 ${(recs[recs.length - 1].w * 100).toFixed(2)}%`);

  console.log('\n历史最低 15 个交易日：');
  console.log('  日期         价格      标量   乘数   年化波动   目标占比');
  for (const x of sorted.slice(0, 15)) {
    console.log(`  ${x.d}  ${x.price.toFixed(0).padStart(6)}  ${x.scalar.toFixed(1).padStart(6)}  ${x.mult.toFixed(2).padStart(5)}  ${(x.vol * 100).toFixed(1).padStart(6)}%  ${(x.w * 100).toFixed(2).padStart(6)}%`);
  }

  // 分位
  const ws = recs.map((x) => x.w).sort((a, b2) => a - b2);
  const q = (p: number) => ws[Math.floor(p * (ws.length - 1))];
  console.log(`\n目标占比分布：最低 ${(q(0) * 100).toFixed(2)}%｜5% 分位 ${(q(0.05) * 100).toFixed(2)}%｜25% ${(q(0.25) * 100).toFixed(2)}%｜中位 ${(q(0.5) * 100).toFixed(2)}%｜75% ${(q(0.75) * 100).toFixed(2)}%｜最高 ${(q(1) * 100).toFixed(2)}%`);

  // 每年最低
  console.log('\n每年最低一档（标量/乘数/波动/占比）：');
  const byYear = new Map<string, typeof recs[number]>();
  for (const x of recs) {
    const y = x.d.slice(0, 4);
    const cur = byYear.get(y);
    if (!cur || x.w < cur.w) byYear.set(y, x);
  }
  for (const [y, x] of [...byYear.entries()].sort()) {
    console.log(`  ${y}  ${x.d}  标量 ${x.scalar.toFixed(1).padStart(6)}  乘数 ${x.mult.toFixed(2)}  波动 ${(x.vol * 100).toFixed(0)}%  占比 ${(x.w * 100).toFixed(2)}%`);
  }

  // 标量打到 -20 的占比
  const clampHit = recs.filter((x) => x.scalar <= -19.99).length;
  console.log(`\n合成标量打到 −20 钳位的天数：${clampHit} / ${recs.length}（${((clampHit / recs.length) * 100).toFixed(1)}%）`);
  const zero = recs.filter((x) => x.w < 0.001).length;
  console.log(`目标仓位 < 0.1% 的天数：${zero}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
