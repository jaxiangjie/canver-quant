/**
 * 12 腿组合 · 2026-12-16 收盘口径目标股数（parquet hfq + 新浪 12-11~12-16 续接）
 * 用法：node_modules/.bin/tsx scripts/target_1216.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { evaluateAShareStrategies } from '../src/services/ashareStrategies';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio, calculateInstrumentPosition } from '../src/services/carverEngine';

const LEGS = ['002714', '601919', '511260', '513100', '600660', '000333', '600886', '601088', '002223', '601288', '601899', '518880'];
const NAMES: Record<string, string> = {
  '002714': '牧原股份', '601919': '中远海控', '511260': '十年国债ETF', '513100': '纳指ETF', '600660': '福耀玻璃', '000333': '美的集团',
  '600886': '国投电力', '601088': '中国神华', '002223': '鱼跃医疗', '601288': '农业银行', '601899': '紫金矿业', '518880': '黄金ETF',
};
const HOLD: Record<string, number> = {
  '601919': 900, '511260': 500, '600886': 800, '000333': 0, '601288': 800, '601088': 0,
  '002223': 0, '513100': 7700, '002714': 100, '600660': 0, '518880': 200, '601899': 500,
};
const TOTAL = 212_755;

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
async function sina(code: string, len = 40) {
  const sym = (/^[65]/.test(code) ? 'sh' : 'sz') + code;
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${len}`;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
      const arr = JSON.parse(await r.text());
      if (Array.isArray(arr) && arr.length) return arr as any[];
    } catch { /* retry */ }
    await sleep(700);
  }
  return [];
}
function atr20s(bars: any[]): number[] {
  const tr = bars.map((b, i) => {
    const pc = i > 0 ? bars[i - 1].close : b.close;
    return Math.max((b.high ?? b.close) - (b.low ?? b.close), Math.abs((b.high ?? b.close) - pc), Math.abs((b.low ?? b.close) - pc));
  });
  return bars.map((_, i) => (i < 20 ? 0 : tr.slice(i - 19, i + 1).reduce((a, c) => a + c, 0) / 20));
}

async function main() {
  const univ = await loadRealUniverse();
  const byId = new Map(univ.map((i) => [i.id, i as any]));
  const live: any[] = [];
  for (const id of LEGS) {
    const inst: any = byId.get(id);
    if (!inst) { console.log('缺', id); continue; }
    const bars0: any[] = inst.bars.map((b: any) => ({ ...b }));
    const last0 = bars0[bars0.length - 1];
    const sn = await sina(id);
    await sleep(200);
    const s0 = sn.find((x) => String(x.day).slice(0, 10) === String(last0.tradeDate).slice(0, 10));
    const factor = s0 ? last0.close / Number(s0.close) : 1;
    const newer = sn.filter((x) => String(x.day).slice(0, 10) > String(last0.tradeDate).slice(0, 10));
    const ext = [...bars0];
    const hfqScale = newer.length ? factor : 1;
    for (const x of newer) {
      ext.push({
        tradeDate: String(x.day).slice(0, 10), open: Number(x.open) * factor, high: Number(x.high) * factor,
        low: Number(x.low) * factor, close: Number(x.close) * factor, preClose: ext[ext.length - 1].close, volume: Number(x.volume),
      });
    }
    const atr = atr20s(ext);
    for (let i = 0; i < ext.length; i++) ext[i].atr20 = atr[i] || undefined;
    const bars = ext.slice(-300);
    const lastBar = bars[bars.length - 1];
    const marketPx = Number(sn[sn.length - 1].close);
    const li: any = {
      ...inst, bars, currentPrice: marketPx, riskBudgetWeight: 1 / 12,
      dailyATR: ((lastBar.atr20 ?? lastBar.close * 0.02) / lastBar.close) * marketPx,
      syntheticBars: false,
    };
    delete li.signals;
    live.push(li);
  }

  // 服务端标量（evaluate 取 signs）
  for (const li of live) {
    const sig: any = evaluateAShareStrategies(li, live);
    li.signals = sig;
  }

  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL };
  const pf: any = calculatePortfolio(live, settings);
  const idm = Number(pf?.summary?.carverIDM ?? 1.8);
  let rawSum = 0;
  const rows: any[] = [];
  for (const li of live) {
    const p: any = calculateInstrumentPosition(li, live, settings, idm);
    rawSum += p.targetCapital ?? 0;
    rows.push({ id: li.id, name: NAMES[li.id], px: li.currentPrice, scalar: p.forecastScalar ?? li.signals?.finalForecastScalar, mult: p.scalarMultiplier, vol: li.annualizedVol, tgt: p.targetCapital ?? 0, base: p.basePositionShares, sig: li.signals });
  }
  const cap = rawSum > TOTAL ? TOTAL / rawSum : 1;
  console.log(`IDM=${idm.toFixed(2)}  rawSum ¥${Math.round(rawSum).toLocaleString()}  0杠杆压缩 ${cap.toFixed(3)}  总资金 ${TOTAL.toLocaleString()}\n`);
  console.log(`${'名称'.padEnd(12)}${'现价'.padStart(9)}${'标量'.padStart(7)}${'乘数'.padStart(6)}${'波动'.padStart(6)}${'目标市值'.padStart(10)}${'占比'.padStart(7)}${'目标股'.padStart(7)}${'持有'.padStart(6)}${'差额'.padStart(7)}`);
  let sum = 0;
  for (const r of rows.sort((a, b) => b.tgt - a.tgt)) {
    const t = r.tgt * cap; sum += t;
    const shares = Math.floor(t / r.px / 100) * 100;
    console.log(`${r.name.padEnd(12)}${r.px.toFixed(3).padStart(9)}${Number(r.scalar ?? 0).toFixed(1).padStart(7)}${Number(r.mult ?? 1).toFixed(2).padStart(6)}${((r.vol ?? 0) * 100).toFixed(0).padStart(5)}%${Math.round(t).toLocaleString().padStart(10)}${((t / TOTAL) * 100).toFixed(1).padStart(6)}%${String(shares).padStart(7)}${String(HOLD[r.id]).padStart(6)}${String(shares - HOLD[r.id]).padStart(7)}`);
  }
  console.log(`\n合计 ¥${Math.round(sum).toLocaleString()} = ${((sum / TOTAL) * 100).toFixed(1)}%  现金 ¥${Math.round(TOTAL - sum).toLocaleString()}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
