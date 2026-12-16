/**
 * 12 腿组合 · 按 2026-12-14 盘中市价计算目标股数，并与实际持仓对比
 * 用法：node_modules/.bin/tsx scripts/rebalance_1214.ts
 * 注意：bars 是 hfq 后复权价（只能用于标量/ATR 比值），currentPrice 必须用市价
 */
import { loadRealUniverse } from '../src/services/realData';
import { DEFAULT_CARVER_SETTINGS, calculateInstrumentPosition, calculatePortfolio } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const TOTAL = 212_755;

/** 2026-12-15 14:12 市价（新浪实时核对） */
const PRICE: Record<string, number> = {
  '601919': 17.43,
  '511260': 136.997,
  '600886': 16.00,
  '000333': 95.01,
  '601288': 7.36,
  '601088': 50.03,
  '002223': 30.82,
  '513100': 2.302,
  '002714': 43.90,
  '600660': 57.44,
  '518880': 7.557,
  '601899': 24.67,
};

/** 实际持仓股数（12-14 截图） */
const HOLD: Record<string, number> = {
  '601919': 900,
  '511260': 400,
  '600886': 800,
  '000333': 0,
  '601288': 800,
  '601088': 0,
  '002223': 0,
  '513100': 7100,
  '002714': 200,
  '600660': 0,
  '518880': 200,
  '601899': 500,
};

const NAME: Record<string, string> = {};

async function main() {
  const univ = await loadRealUniverse();
  const byId = new Map(univ.map((i) => [i.id, i]));

  const live: AShareInstrument[] = [];
  for (const id of Object.keys(PRICE)) {
    const inst: any = byId.get(id);
    if (!inst) { console.log('缺数据', id); continue; }
    NAME[id] = inst.name;
    const bars = inst.bars ?? [];
    const last = bars[bars.length - 1];
    const mp = PRICE[id];
    // ATR 是 hfq 口径，按 市价/hfq末收 换算成市价口径（项目 atrScale 同法）
    const atr = ((last.atr20 ?? last.close * 0.02) / last.close) * mp;
    live.push({
      ...inst,
      currentPrice: mp,
      dailyATR: atr,
      riskBudgetWeight: 1 / 12,
      currentShares: HOLD[id] ?? 0,
      bars,
    } as AShareInstrument);
  }

  const pf: any = calculatePortfolio(live, { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL } as any);
  const idm = Number(pf?.summary?.carverIDM ?? 1.8);
  console.log(`IDM = ${idm.toFixed(2)}（${live.length} 腿）  总资金 ¥${TOTAL.toLocaleString()}`);
  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL };

  const rows: any[] = [];
  let rawSum = 0;
  for (const inst of live) {
    const p: any = calculateInstrumentPosition(inst, live, settings, idm);
    rawSum += p.targetCapital ?? 0;
    rows.push({ id: inst.id, name: inst.name, px: inst.currentPrice, scalar: p.forecastScalar, mult: p.scalarMultiplier, tgt: p.targetCapital ?? 0, base: p.basePositionShares, hold: inst.currentShares, vol: inst.annualizedVol });
  }
  const cap = rawSum > TOTAL ? TOTAL / rawSum : 1;
  console.log(`原始目标合计 ¥${Math.round(rawSum).toLocaleString()}（${((rawSum / TOTAL) * 100).toFixed(1)}%）→ 0杠杆压缩系数 ${cap.toFixed(3)}\n`);

  console.log(`${'腿'.padEnd(10)}${'现价'.padStart(9)}${'标量'.padStart(7)}${'乘数'.padStart(6)}${'目标市值'.padStart(11)}${'占比'.padStart(7)}${'目标股'.padStart(8)}${'现有'.padStart(7)}${'差额'.padStart(8)}`);
  let sum = 0;
  const out: any[] = [];
  for (const r of rows.sort((a, b) => (b.tgt * cap) - (a.tgt * cap))) {
    const t = r.tgt * cap;
    sum += t;
    const shares = Math.floor(t / r.px / 100) * 100;
    out.push({ ...r, t, shares });
    console.log(
      `${String(r.name).slice(0, 9).padEnd(10)}${r.px.toFixed(3).padStart(9)}${Number(r.scalar ?? 0).toFixed(1).padStart(7)}${Number(r.mult ?? 1).toFixed(2).padStart(6)}` +
      `${Math.round(t).toLocaleString().padStart(11)}${((t / TOTAL) * 100).toFixed(1).padStart(7)}${String(shares).padStart(8)}${String(r.hold).padStart(7)}${String(shares - r.hold).padStart(8)}`,
    );
  }
  console.log(`\n合计 ¥${Math.round(sum).toLocaleString()} = ${((sum / TOTAL) * 100).toFixed(1)}%  剩余现金 ¥${Math.round(TOTAL - sum).toLocaleString()} (${(((TOTAL - sum) / TOTAL) * 100).toFixed(1)}%)`);
  console.log(`实际持仓市值 ¥${Math.round(rows.reduce((a, r) => a + r.hold * r.px, 0)).toLocaleString()}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
