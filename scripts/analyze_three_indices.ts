/**
 * 三指数 · 项目分析框架全套指标对照
 * 沪深300(000300) / 中证1000(000852) / 科创50(000688)
 * 用法：node_modules/.bin/tsx scripts/analyze_three_indices.ts
 *
 * 统一用指数日线（新浪，同一数据源，可比），指标口径对齐 carverEngine / assetAnalyticsEngine。
 */
const SYMS: [string, string, number, number][] = [
  // sym, name, PE(TTM), PB
  ['sh000300', '沪深300', 13.44, 1.38],
  ['sh000852', '中证1000', 36.77, 2.31],
  ['sh000688', '科创50', 102.79, 4.02],
];
const RF = 0.023; // CHINA_10Y_BOND_YIELD = 2.30
const TARGET_VOL = 0.18;
const MAX_IDM = 1.8;
const WEIGHT = 1 / 9;

async function kline(sym: string, n = 1600) {
  const u = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${n}`;
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  const arr: any[] = (await r.json()) as any;
  return arr.map((x) => ({ d: x.day as string, c: +x.close, h: +x.high, l: +x.low }));
}

const ema = (x: number[], n: number) => {
  const k = 2 / (n + 1);
  let e = x[0];
  for (const v of x.slice(1)) e = v * k + e * (1 - k);
  return e;
};
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};

function pct(v: number) { return (v * 100).toFixed(1) + '%'; }

async function main() {
  const rows: any[] = [];
  for (const [sym, name, pe, pb] of SYMS) {
    const b = await kline(sym);
    const c = b.map((x) => x.c);
    const last = c[c.length - 1];
    const tr: number[] = [];
    for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - c[i - 1]), Math.abs(b[i].l - c[i - 1])));
    const atr20 = mean(tr.slice(-20));

    // 标量（引擎口径）
    const w = c.slice(-300);
    const sc = (f: number, s: number) => Math.max(-20, Math.min(20, ((ema(w, f) - ema(w, s)) / atr20) * 4.2));
    const s8 = sc(8, 32), s16 = sc(16, 64), s32 = sc(32, 128);
    const comp = 0.4 * s8 + 0.35 * s16 + 0.25 * s32;

    // 波动
    const rets = c.slice(1).map((v, i) => Math.log(v / c[i]));
    const v20 = sd(rets.slice(-20)) * Math.sqrt(250);
    const v60 = sd(rets.slice(-60)) * Math.sqrt(250);
    const v250 = sd(rets.slice(-250)) * Math.sqrt(250);

    // 价格分位
    const q = (n: number) => {
      const seg = c.slice(-n);
      const hi = Math.max(...seg), lo = Math.min(...seg);
      return (last - lo) / (hi - lo);
    };
    const ma = (n: number) => mean(c.slice(-n));

    // 回撤 / 风险调整收益（近250日）
    const seg = c.slice(-251);
    let peak = seg[0], mdd = 0;
    const eqRets: number[] = [];
    for (let i = 1; i < seg.length; i++) {
      peak = Math.max(peak, seg[i]);
      mdd = Math.min(mdd, seg[i] / peak - 1);
      eqRets.push(seg[i] / seg[i - 1] - 1);
    }
    const cagr250 = Math.pow(seg[seg.length - 1] / seg[0], 250 / (seg.length - 1)) - 1;
    const sharpe = (cagr250 - RF) / v250;
    const down = eqRets.filter((r) => r < 0);
    const sortino = (cagr250 - RF) / (sd(down) * Math.sqrt(250));
    const calmar = cagr250 / Math.abs(mdd);

    // 全样本最大回撤
    let p2 = c[0], mddAll = 0;
    for (const v of c) { p2 = Math.max(p2, v); mddAll = Math.min(mddAll, v / p2 - 1); }

    // ERP
    const erp = (1 / pe) * 100 - RF * 100;

    // 卡弗目标市值（1/9 权重，IDM 1.8，18% 目标波动，100 万本金）
    const dailyTotalCashVol = (1_000_000 * TARGET_VOL) / Math.sqrt(250);
    const instDailyVol = last * (v20 / Math.sqrt(250));
    const baseVal = (dailyTotalCashVol * WEIGHT * MAX_IDM) / (instDailyVol / 1) * last / last; // 份额→市值
    const baseShares = (dailyTotalCashVol * WEIGHT * MAX_IDM) / instDailyVol;
    const targetValue = baseShares * last;
    const targetWeight = targetValue / 1_000_000;

    rows.push({
      name, last, pe, pb, erp,
      s8, s16, s32, comp,
      mult: Math.max(0, Math.min(2, (comp + 20) / 20)),
      v20, v60, v250,
      q250: q(250), q500: q(500), qAll: q(c.length),
      dMA20: last / ma(20) - 1, dMA60: last / ma(60) - 1, dMA250: last / ma(250) - 1,
      cagr250, mdd, mddAll, sharpe, sortino, calmar,
      targetWeight, bars: c.length, from: b[0].d, to: b[b.length - 1].d,
    });
    await new Promise((r) => setTimeout(r, 1200));
  }

  console.log(`样本：${rows[0].from} ~ ${rows[0].to}（${rows[0].bars} 根）\n`);
  const H = (t: string) => console.log(`\n### ${t}`);
  const line = (label: string, f: (r: any) => string) =>
    console.log(`  ${label.padEnd(16)}` + rows.map((r) => f(r).padStart(12)).join(''));

  console.log('  ' + '指标'.padEnd(14) + rows.map((r) => r.name.padStart(12)).join(''));
  H('一、估值（引擎估值模块）');
  line('PE(TTM)', (r) => r.pe.toFixed(2));
  line('PB', (r) => r.pb.toFixed(2));
  line('ERP(1/PE−2.3%)', (r) => r.erp.toFixed(2) + '%');
  H('二、EWMAC 多周期标量（引擎口径）');
  line('8/32', (r) => r.s8.toFixed(1));
  line('16/64', (r) => r.s16.toFixed(1));
  line('32/128', (r) => r.s32.toFixed(1));
  line('合成标量', (r) => r.comp.toFixed(1));
  line('仓位乘数', (r) => r.mult.toFixed(2));
  H('三、波动率与位置');
  line('年化波动20d', (r) => pct(r.v20));
  line('年化波动60d', (r) => pct(r.v60));
  line('年化波动250d', (r) => pct(r.v250));
  line('250日分位', (r) => pct(r.q250));
  line('500日分位', (r) => pct(r.q500));
  line('全样本分位', (r) => pct(r.qAll));
  line('距MA20', (r) => pct(r.dMA20));
  line('距MA60', (r) => pct(r.dMA60));
  line('距MA250', (r) => pct(r.dMA250));
  H('四、风险调整收益（近250日）');
  line('年化收益', (r) => pct(r.cagr250));
  line('最大回撤', (r) => pct(r.mdd));
  line('全样本回撤', (r) => pct(r.mddAll));
  line('夏普', (r) => r.sharpe.toFixed(2));
  line('索提诺', (r) => r.sortino.toFixed(2));
  line('Calmar', (r) => r.calmar.toFixed(2));
  H('五、卡弗目标仓位（1/9 权重 · IDM 1.8 · 18% 目标波动 · 100 万）');
  line('目标市值占比', (r) => pct(r.targetWeight));
}

main().catch((e) => { console.error(e); process.exit(1); });
