/**
 * 12 腿组合 · 100 万口径 · 0 杠杆 —— 每腿目标股数明细
 * 用法：node_modules/.bin/tsx scripts/target_shares_12legs.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio, calculateInstrumentPosition } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const LEGS = [
  '002714', '601919', '511260', '513100', '600660', '000333',
  '600886', '601088', '002223', '601288', '601899', '518880',
];

/** 新浪日线 = 不复权市价（loadRealUniverse 的 bars 是 hfq，绝不能当市价） */
async function sinaLastCloses(codes: string[]): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  for (const c of codes) {
    const sym = c.startsWith('6') ? 'sh' + c : 'sz' + c;
    const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=3`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
    const arr: any[] = await r.json();
    if (Array.isArray(arr) && arr.length) m.set(c, Number(arr[arr.length - 1].close));
  }
  return m;
}

/** 从东财取市价（bars 是 hfq 后复权价，绝不能直接当市价用） */
async function fetchMarketPrices(codes: string[]): Promise<Map<string, number>> {
  const secids = codes.map((c) => (c.startsWith('6') ? '1.' : '0.') + c).join(',');
  const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?secids=${secids}&fields=f12,f2,f14`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j: any = await r.json();
  const m = new Map<string, number>();
  for (const x of j?.data?.diff ?? []) {
    const raw = Number(x.f2);
    const isEtf = /^(51|58|56|15)/.test(String(x.f12));
    m.set(String(x.f12), raw / (isEtf ? 1000 : 100));
  }
  return m;
}

async function main() {
  const pool = await loadRealUniverse();
  const clean = pool.filter((i) => !i.syntheticBars);
  const byId = new Map(clean.map((i) => [i.id, i]));

  // 0 杠杆：maxLeverage = 0（总市值 ≤ 100% 资金）
  const settings: any = {
    ...DEFAULT_CARVER_SETTINGS,
    totalCapital: 1_000_000,
    maxLeverage: 0,
    enforceTargetVol: true,
    useIDM: true,
    maxIDM: 1.8,
  };

  const px = await fetchMarketPrices(LEGS);
  // 东财 f2 对 ETF 返回 0，用 12-11 收盘价硬编码（已核对新浪）
  px.set('511260', 136.781);
  px.set('513100', 2.055);
  px.set('518880', 7.473);
  console.log('市价源：东财 f2（ETF 用 12-11 收盘硬编码）');
  console.log('市价校验：' + LEGS.map((id) => `${id}=${(px.get(id) ?? 0).toFixed(3)}`).join('  '));

  const live = LEGS.map((id) => {
    const inst: any = byId.get(id);
    const bars = inst.bars;
    const last = bars[bars.length - 1];
    const mp = px.get(id) ?? last.close;
    // bars/atr20 是 hfq 口径（用于标量比值，无量纲），currentPrice 必须用市价
    return {
      ...inst,
      currentPrice: mp,
      dailyATR: ((last.atr20 ?? last.close * 0.02) / last.close) * mp,
      riskBudgetWeight: 1 / 12,
      currentShares: 0,
    } as AShareInstrument;
  });

  const res: any = calculatePortfolio(live, settings);
  const idm = Number(res?.summary?.carverIDM ?? 1.8);
  console.log(`IDM = ${idm.toFixed(2)}  总资金 1,000,000  0 杠杆（上限 100%）`);
  console.log(
    `组合层：目标市值 ¥${Math.round(res?.summary?.totalTargetCapital ?? 0).toLocaleString()}  ` +
      `有效波动 ${(res?.summary?.effectiveVolPct ?? 0).toFixed(1)}%  杠杆帽 ${res?.summary?.maxLeverageLimitPct ?? 0}%`,
  );

  // 先算一遍求和，判断是否超 100%（0 杠杆）
  let rawSum = 0;
  for (const inst of live as any[]) {
    const p: any = calculateInstrumentPosition(inst, live, settings, idm);
    rawSum += p.targetCapital ?? 0;
  }
  const cap = rawSum > 1_000_000 ? 1_000_000 / rawSum : 1;
  console.log(`\n卡弗原始目标合计 ¥${Math.round(rawSum).toLocaleString()}（${((rawSum / 1_000_000) * 100).toFixed(1)}%）→ 0 杠杆压缩系数 ${cap.toFixed(3)}`);

  let sum = 0;
  console.log(`\n${'标的'.padEnd(14)}${'现价'.padStart(9)}${'标量'.padStart(7)}${'乘数'.padStart(6)}${'波动'.padStart(6)}${'基准股'.padStart(9)}${'目标股'.padStart(9)}${'目标市值'.padStart(11)}${'占比'.padStart(7)}`);
  for (const inst of live as any[]) {
    const p: any = calculateInstrumentPosition(inst, live, settings, idm);
    sum += (p.targetCapital ?? 0) * cap;
    console.log(
      `${String(inst.name).slice(0, 12).padEnd(14)}${inst.currentPrice.toFixed(3).padStart(9)}` +
        `${Number(p.forecastScalar ?? 0).toFixed(1).padStart(7)}${Number(p.scalarMultiplier ?? 0).toFixed(2).padStart(6)}` +
        `${((inst.annualizedVol ?? 0) * 100).toFixed(0).padStart(6)}${String(p.basePositionShares ?? 0).padStart(9)}` +
        `${String(p.targetShares ?? 0).padStart(9)}${Math.round((p.targetCapital ?? 0) * cap).toLocaleString().padStart(11)}` +
        `${((((p.targetCapital ?? 0) * cap) / 1_000_000) * 100).toFixed(1).padStart(7)}%`,
    );
  }
  console.log(`\n合计目标市值 ¥${Math.round(sum).toLocaleString()} = ${((sum / 1_000_000) * 100).toFixed(1)}% 资金`);
  console.log(`剩余现金 ¥${Math.round(1_000_000 - sum).toLocaleString()} = ${(((1_000_000 - sum) / 1_000_000) * 100).toFixed(1)}%`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
