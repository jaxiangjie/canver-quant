/**
 * 九腿组合在 2020 年与 2022 年的表现 + 持仓变化回放
 * 九腿：512890 红利 / 511260 十年国债 / 000333 美的 / 601919 中远 / 601088 神华
 *       / 513100 纳指 / 518880 黄金 / 002714 牧原 / 002223 鱼跃   （等权 1/9）
 * 用法：node_modules/.bin/tsx scripts/backtest_ninelegs_2020_2022.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { calculatePortfolio, DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import { runRealBacktest } from '../src/services/backtestEngine';
import { fetchTencentHfqDaily } from '../src/services/stagingData';
import type { AShareInstrument } from '../src/types/ashare';

const LEGS = ['512890', '511260', '000333', '601919', '601088', '513100', '518880', '002714', '002223'];
const W = 1 / LEGS.length;

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const DAYS = 250;

/** 把 instrument 截断到 asOf（含），并重算所有"当期"字段 */
function trimTo(inst: AShareInstrument, asOf: string): AShareInstrument | null {
  const all = (inst as any).bars as any[];
  const bars = all.filter((b) => b.tradeDate <= asOf);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  // 年化波动（近 20 日对数收益）
  const rets: number[] = [];
  for (let i = Math.max(1, bars.length - 20); i < bars.length; i++) rets.push(Math.log(bars[i].close / bars[i - 1].close));
  const mu = mean(rets);
  const vol = Math.sqrt(mean(rets.map((r) => (r - mu) ** 2)) * DAYS);
  return {
    ...inst,
    bars,
    currentPrice: last.close,
    preClose: prev.close,
    changePct: prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0,
    dailyATR: last.atr20 ?? last.close * 0.02,
    annualizedVol: Math.max(0.02, vol),
    barsCount: bars.length,
    lastBarDate: last.tradeDate,
    currentShares: 0,
    riskBudgetWeight: W,
  } as AShareInstrument;
}

async function snapshot(src: AShareInstrument[], asOf: string) {
  const uni: AShareInstrument[] = [];
  const missing: string[] = [];
  for (const c of LEGS) {
    const inst = src.find((i) => i.code.startsWith(c));
    if (!inst) { missing.push(`${c}(不在池)`); continue; }
    const t = trimTo(inst, asOf);
    if (!t) { missing.push(`${c}(历史不足)`); continue; }
    uni.push(t);
  }
  if (!uni.length) return null;
  const { positions, summary } = calculatePortfolio(uni as any, { ...DEFAULT_CARVER_SETTINGS, targetAnnualVol: 0.18 } as any);
  const rows = positions.map((p: any) => ({
    code: p.instrument.code.slice(0, 6),
    name: p.instrument.name,
    scalar: p.forecastScalar ?? 0,
    mult: p.scalarMultiplier ?? 0,
    w: p.targetWeight ?? 0,
    act: p.action ?? '',
  }));
  return { rows, summary, missing, n: uni.length, asOf };
}


/** 用腾讯 hfq 补齐池内 bars 前缀（2021-01 之前），并按重叠区间做基准对齐 */
async function patchPrefix(inst: AShareInstrument, code: string): Promise<AShareInstrument> {
  const poolBars = ((inst as any).bars as any[]).slice();
  const poolStart = poolBars[0]?.tradeDate;
  if (!poolStart) return inst;
  let rows: any[] = [];
  for (let k = 0; k < 3; k++) {
    try { rows = await fetchTencentHfqDaily(code, 3200); if (rows.length) break; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!rows.length) { console.log(`  ⚠ ${code} 腾讯补数失败`); return inst; }
  if (rows[0].tradeDate >= poolStart) { console.log(`  ${code} 腾讯起点 ${rows[0].tradeDate} 不早于池内 ${poolStart}，无需补`); return inst; }

  // 重叠区间：用首根重叠日算缩放因子
  const txMap = new Map(rows.map((r) => [r.tradeDate, r]));
  const firstOverlap = poolBars.find((b) => txMap.has(b.tradeDate));
  if (!firstOverlap) { console.log(`  ⚠ ${code} 无重叠日，放弃拼接`); return inst; }
  const txRow = txMap.get(firstOverlap.tradeDate)!;
  const factor = firstOverlap.close / txRow.close;

  // 验证：重叠 30 个交易日的收益率一致性
  const overlapPool = poolBars.filter((b) => txMap.has(b.tradeDate)).slice(0, 30);
  let maxDiff = 0;
  for (let i = 1; i < overlapPool.length; i++) {
    const a = poolBars.find((b) => b.tradeDate === overlapPool[i - 1].tradeDate)!;
    const b = overlapPool[i];
    const rp = b.close / a.close - 1;
    const ta = txMap.get(a.tradeDate)!, tb = txMap.get(b.tradeDate)!;
    const rt = tb.close / ta.close - 1;
    maxDiff = Math.max(maxDiff, Math.abs(rp - rt));
  }
  if (maxDiff > 0.02) { console.log(`  ⚠ ${code} 重叠段收益率分歧 ${(maxDiff * 100).toFixed(2)}%，放弃拼接`); return inst; }

  // 拼接前缀
  const prefix = rows.filter((r) => r.tradeDate < poolStart);
  const patched = prefix.map((r, i) => {
    const pc = i > 0 ? prefix[i - 1].close : r.close;
    return {
      tradeDate: r.tradeDate,
      open: r.open * factor, high: r.high * factor, low: r.low * factor, close: r.close * factor,
      preClose: pc * factor, volume: r.volume, amount: r.amount, turnover: 0,
      changePct: pc > 0 ? Number(((r.close / pc - 1) * 100).toFixed(2)) : 0,
      ma250: undefined, atr20: undefined,
    } as any;
  });
  // 前缀段重算 atr20 / ma250
  for (let i = 0; i < patched.length; i++) {
    if (i >= 19) {
      const win = patched.slice(i - 19, i + 1);
      const tr = win.map((b: any, j: number) => {
        const p = j > 0 ? win[j - 1].close : b.preClose;
        return Math.max(b.high - b.low, Math.abs(b.high - p), Math.abs(b.low - p));
      });
      patched[i].atr20 = Number(mean(tr).toFixed(3));
    }
    if (i >= 249) patched[i].ma250 = Number(mean(patched.slice(i - 249, i + 1).map((b: any) => b.close)).toFixed(3));
  }
  console.log(`  ✓ ${code} 补前缀 ${patched.length} 根（${patched[0].tradeDate} → ${patched[patched.length - 1].tradeDate}），factor ${factor.toFixed(6)}，重叠段最大收益差 ${(maxDiff * 100).toFixed(3)}%`);
  return { ...inst, bars: [...patched, ...poolBars] } as AShareInstrument;
}

async function main() {
  const pool = await loadRealUniverse();
  let uni = LEGS.map((c) => pool.find((i) => i.code.startsWith(c))).filter(Boolean) as AShareInstrument[];
  console.log('\n=== 数据补齐 ===');
  uni = await Promise.all(uni.map(async (i) => (i.code.startsWith('512890') ? patchPrefix(i, '512890') : i)));
  console.log(`池内命中 ${uni.length}/9 腿：${uni.map((i) => i.name).join('、')}`);
  for (const c of LEGS) if (!pool.find((i) => i.code.startsWith(c))) console.log(`  ✗ ${c} 不在池内`);

  const withW = uni.map((i) => ({ ...i, riskBudgetWeight: W, currentShares: 0 })) as AShareInstrument[];

  // ===== 1. 回测分年表现（2019 起，保证 2020 各腿都满 252 根） =====
  const CUT = '2019-01-01';
  const trimmed = withW
    .map((i) => {
      const bars = (i as any).bars.filter((b: any) => b.tradeDate >= CUT);
      if (bars.length < 252) { console.log(`  ⚠ ${i.name} 从 ${CUT} 起仅 ${bars.length} 根，入池会延后`); }
      const last = bars[bars.length - 1];
      return { ...i, bars, currentPrice: last.close, dailyATR: last.atr20 ?? last.close * 0.02, barsCount: bars.length, lastBarDate: last.tradeDate } as AShareInstrument;
    })
    .filter((i) => (i as any).bars.length >= 252);

  const bt = await runRealBacktest(trimmed, { ...DEFAULT_CARVER_SETTINGS, targetAnnualVol: 0.18 } as any, { minHistoryBars: 252 });
  const series = bt.series as any[];

  function slice(from: string, to: string) {
    const pts = series.filter((p) => p.date >= from && p.date <= to);
    if (pts.length < 2) return null;
    const key = 'carverStrategyEquity';
    const eq: number[] = pts.map((p) => p[key]);
    const ew: number[] = pts.map((p) => p.equalWeightEquity);
    const csi: number[] = pts.map((p) => p.csi300Equity);
    const stat = (arr: number[]) => {
      const ret = (arr[arr.length - 1] / arr[0] - 1) * 100;
      let peak = arr[0], mdd = 0;
      for (const v of arr) { if (v > peak) peak = v; const dd = (v / peak - 1) * 100; if (dd < mdd) mdd = dd; }
      const daily: number[] = [];
      for (let i = 1; i < arr.length; i++) daily.push(arr[i] / arr[i - 1] - 1);
      const mu = mean(daily);
      const sd = Math.sqrt(mean(daily.map((x) => (x - mu) ** 2)));
      return { ret, mdd, sharpe: sd > 0 ? (mu / sd) * Math.sqrt(DAYS) : 0, vol: sd * Math.sqrt(DAYS) * 100 };
    };
    return { carver: stat(eq), ew: stat(ew), csi: stat(csi), start: pts[0].date, end: pts[pts.length - 1].date, n: pts.length };
  }

  console.log('\n========== 分年表现（九腿等权，目标波动 18%）==========');
  console.log('区间\t\t\t策略收益\t最大回撤\t夏普\t波动\t等权收益\t沪深300');
  for (const [label, f, t] of [
    ['2020 全年', '2020-01-01', '2020-12-31'],
    ['2022 全年', '2022-01-01', '2022-12-31'],
    ['2020+2022 合计', '2020-01-01', '2022-12-31'],
    ['全样本 2019-2026', '2019-01-01', '2026-12-31'],
  ] as [string, string, string][]) {
    const s = slice(f, t);
    if (!s) { console.log(`${label}: 无数据`); continue; }
    console.log(
      `${label.padEnd(18)} ${s.carver.ret >= 0 ? '+' : ''}${s.carver.ret.toFixed(2)}%\t${s.carver.mdd.toFixed(2)}%\t\t${s.carver.sharpe.toFixed(2)}\t${s.carver.vol.toFixed(1)}%\t${s.ew.ret >= 0 ? '+' : ''}${s.ew.ret.toFixed(2)}%\t\t${s.csi.ret >= 0 ? '+' : ''}${s.csi.ret.toFixed(2)}%`
    );
  }

  // ===== 2. 持仓变化快照 =====
  const checkpoints = [
    '2020-01-02', '2020-04-01', '2020-07-01', '2020-10-09', '2020-12-31',
    '2022-01-04', '2022-04-01', '2022-07-01', '2022-10-10', '2022-12-30',
  ];
  for (const cp of checkpoints) {
    const snap = await snapshot(uni, cp);
    if (!snap) { console.log(`\n--- ${cp} 快照失败`); continue; }
    console.log(`\n--- ${cp}（${snap.n} 腿可用${snap.missing.length ? '，缺：' + snap.missing.join(' ') : ''}）---`);
    const sorted = snap.rows.slice().sort((a, b) => b.w - a.w);
    for (const r of sorted) {
      console.log(`  ${r.code} ${r.name.padEnd(12)} 标量 ${String(r.scalar).padStart(6)}  乘数 ${r.mult.toFixed(2)}x  权重 ${(r.w * 100).toFixed(1)}%`);
    }
    const s: any = snap.summary;
    console.log(`  组合有效波动 ${s.effectiveAnnualVol}% ｜ 总敞口 ${(s.targetEquityValue / s.totalCapital * 100).toFixed(1)}% ｜ IDM ${s.carverIDM?.toFixed(2)}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
