/**
 * 按用户当前估算持仓（12-16）回看近 6 月 / 近 1 月路径与集中度
 * 用法：node_modules/.bin/tsx scripts/analysis_actual_portfolio.ts
 */
import { loadRealUniverse } from '../src/services/realData';

const HOLD_SHARES: Record<string, number> = {
  '511260': 500,   // 十年国债ETF
  '513100': 7700,  // 纳指ETF
  '601899': 500,   // 紫金矿业
  '601919': 900,   // 中远海控
  '600886': 800,   // 国投电力
  '601288': 800,   // 农业银行
  '002714': 100,   // 牧原股份
  '518880': 200,   // 黄金ETF
};
const HONG_LI_VALUE = 25400; // 红利低波 512890 估算市值
const CASH = 42000;
const NAME: Record<string, string> = {
  '511260': '十年国债ETF', '513100': '纳指ETF', '601899': '紫金矿业', '601919': '中远海控',
  '600886': '国投电力', '601288': '农业银行', '002714': '牧原股份', '518880': '黄金ETF', '512890': '红利低波ETF', __cash: '现金',
};

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
async function sinaDaily(code: string, len = 200): Promise<{ date: string; close: number }[]> {
  const sym = (/^[65]/.test(code) ? 'sh' : 'sz') + code;
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${len}`;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
      const arr = JSON.parse(await r.text());
      if (Array.isArray(arr) && arr.length) return arr.map((x: any) => ({ date: String(x.day).slice(0, 10), close: Number(x.close) }));
    } catch { /* retry */ }
    await sleep(700);
  }
  return [];
}

async function main() {
  const univ = await loadRealUniverse();
  const byId = new Map(univ.map((i) => [i.id, i as any]));
  const codes = [...Object.keys(HOLD_SHARES), '512890'];
  const series = new Map<string, Map<string, number>>();
  const lastPx = new Map<string, number>();
  for (const id of codes) {
    const inst = byId.get(id)!;
    const hfq = (inst.bars as any[]).map((b) => ({ date: String(b.tradeDate).slice(0, 10), close: Number(b.close) }));
    const m = new Map<string, number>();
    for (let i = Math.max(0, hfq.length - 400); i < hfq.length; i++) m.set(hfq[i].date, hfq[i].close);
    const sina = await sinaDaily(id);
    await sleep(200);
    if (sina.length) lastPx.set(id, sina[sina.length - 1].close);
    const lastHfq = hfq[hfq.length - 1];
    let prevSina = sina.find((b) => b.date === lastHfq.date)?.close ?? sina[sina.length - 1]?.close ?? 0;
    let lvl = lastHfq.close;
    for (const b of sina) {
      if (b.date <= lastHfq.date) continue;
      lvl = lvl * (1 + (prevSina ? b.close / prevSina - 1 : 0));
      m.set(b.date, lvl); prevSina = b.close;
    }
    series.set(id, m);
  }

  // 权重（按 12-16 价）
  const p = (id: string) => lastPx.get(id) ?? 0;
  const holdings: { id: string; shares: number; price: number; value: number }[] = [];
  for (const [id, sh] of Object.entries(HOLD_SHARES)) {
    holdings.push({ id, shares: sh, price: p(id), value: sh * p(id) });
  }
  const hlShares = HONG_LI_VALUE / p('512890');
  holdings.push({ id: '512890', shares: hlShares, price: p('512890'), value: HONG_LI_VALUE });
  const invested = holdings.reduce((a, h) => a + h.value, 0);
  const total = invested + CASH;
  console.log(`\n===== 当前估算持仓（12-16 收盘价）总资产 ¥${Math.round(total).toLocaleString()} =====`);
  console.log(`${'标的'.padEnd(12)}${'股数'.padStart(9)}${'现价'.padStart(9)}${'市值'.padStart(11)}${'占比'.padStart(8)}`);
  for (const h of [...holdings].sort((a, b) => b.value - a.value)) {
    console.log(`${NAME[h.id].padEnd(12)}${String(Math.round(h.shares)).padStart(9)}${h.price.toFixed(3).padStart(9)}${Math.round(h.value).toLocaleString().padStart(11)}${((h.value / total) * 100).toFixed(1).padStart(7)}%`);
  }
  console.log(`${'现金'.padEnd(12)}${''.padStart(9)}${''.padStart(9)}${CASH.toLocaleString().padStart(11)}${((CASH / total) * 100).toFixed(1).padStart(7)}%`);
  const eqValue = holdings.filter((h) => h.id !== '511260').reduce((a, h) => a + h.value, 0);
  console.log(`\n权益+黄金+红利 暴露：¥${Math.round(eqValue).toLocaleString()} = ${((eqValue / total) * 100).toFixed(1)}% ｜ 国债 ${((holdings.find(h => h.id === '511260')!.value / total) * 100).toFixed(1)}% ｜ 现金 ${((CASH / total) * 100).toFixed(1)}%`);

  // 组合日收益（持股数固定），从 2025-06 起
  const allDates = [...new Set([...series.get('601919')!.keys()])].sort().filter((d) => d >= '2025-01-01');
  const portR: { date: string; r: number }[] = [];
  const legsR: Record<string, Map<string, number>> = {};
  for (const id of codes) {
    const m = series.get(id)!;
    const ds = [...m.keys()].sort();
    const mp = new Map<string, number>();
    for (let i = 1; i < ds.length; i++) mp.set(ds[i], m.get(ds[i])! / m.get(ds[i - 1])! - 1);
    legsR[id] = mp;
  }
  const weights: Record<string, number> = {};
  for (const h of holdings) weights[h.id] = h.value / total;
  let prev = '2025-01-01';
  for (const d of allDates) {
    let r = 0, ok = true;
    for (const id of codes) { const x = legsR[id].get(d); if (x == null) { ok = false; break; } r += weights[id] * x; }
    if (ok) portR.push({ date: d, r });
  }
  const lastDate = portR[portR.length - 1].date;
  let nav = 1; const navs: { date: string; nav: number }[] = [];
  for (const x of portR) { nav *= 1 + x.r; navs.push({ date: x.date, nav }); }
  const navAt = (date: string) => { let v = 1; for (const n of navs) { if (n.date <= date) v = n.nav; else break; } return v; };
  console.log(`\n===== 实际持仓组合（持有股数固定，现金收益 0）截至 ${lastDate} =====`);
  const b = '2026-05-29';
  console.log(`2026-05-29 → ${lastDate}：${((navAt(lastDate) / navAt(b) - 1) * 100).toFixed(2)}%`);
  console.log(`2026 年初 → ${lastDate}：${((navAt(lastDate) / navAt('2025-12-31') - 1) * 100).toFixed(2)}%`);
  const n = portR.length;
  const sumR = (a: number, b: number) => portR.slice(a, b).reduce((s, x) => s + x.r, 0);
  const retN = (k: number) => navAt(lastDate) / navAt(portR[n - 1 - k].date) - 1;
  console.log(`近 5 日 ${(retN(5) * 100).toFixed(2)}% ｜ 近 10 日 ${(retN(10) * 100).toFixed(2)}% ｜ 近 21 日 ${(retN(21) * 100).toFixed(2)}% ｜ 近 63 日 ${(retN(63) * 100).toFixed(2)}%`);
  const sd = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  console.log(`20 日年化波动 ${(sd(portR.slice(-20).map(x => x.r)) * Math.sqrt(250) * 100).toFixed(1)}% ｜ 60 日 ${(sd(portR.slice(-60).map(x => x.r)) * Math.sqrt(250) * 100).toFixed(1)}%`);
  // 6 月以来最大回撤与当前回撤
  let peak = 0, peakD = '', mdd = 0, mddD = '';
  for (const x of navs.filter(z => z.date >= '2026-06-01')) {
    if (x.nav > peak) { peak = x.nav; peakD = x.date; }
    const dd = x.nav / peak - 1; if (dd < mdd) { mdd = dd; mddD = x.date; }
  }
  console.log(`6 月以来最大回撤 ${(mdd * 100).toFixed(2)}%（${mddD}）｜ 当前距高点（${peakD}）${((navAt(lastDate) / peak - 1) * 100).toFixed(2)}%`);
  // 逐腿近 21 日贡献
  console.log('\n近 21 日各腿贡献（权重 × 收益，按贡献排序）：');
  const contrib = codes.map((id) => {
    const m = series.get(id)!; const ds = [...m.keys()].sort();
    const r21 = m.get(ds[ds.length - 1])! / m.get(ds[ds.length - 22])! - 1;
    return { id, name: NAME[id], w: weights[id], r21, c: weights[id] * r21 };
  }).sort((a, b) => a.c - b.c);
  for (const x of contrib) {
    console.log(`  ${x.name.padEnd(12)} 权重 ${(x.w * 100).toFixed(1).padStart(4)}%  近1月 ${(x.r21 * 100).toFixed(2).padStart(7)}%  贡献 ${(x.c * 100).toFixed(2).padStart(6)}pt`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
