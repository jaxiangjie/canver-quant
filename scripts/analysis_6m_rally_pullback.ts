/**
 * 持仓「半年连涨 → 最近一个月走弱」诊断（只读，不改引擎）
 * 1) 12 腿等权组合 + 红利低波 近 6 月 / 近 1 月表现
 * 2) 逐腿：1M / 6M / 距 250 日高点回撤 / MA20 / MA60 / RSI
 * 3) 历史条件概率：6 个月大涨后，未来 21 日收益分布（含「最近 1 个月转弱」条件）
 * 4) 连涨 N 个月后下月表现（月线口径）
 *
 * 用法：node_modules/.bin/tsx scripts/analysis_6m_rally_pullback.ts
 */
import { loadRealUniverse } from '../src/services/realData';

const LEGS: { id: string; name: string }[] = [
  { id: '002714', name: '牧原股份' },
  { id: '601919', name: '中远海控' },
  { id: '511260', name: '十年国债ETF' },
  { id: '513100', name: '纳指ETF' },
  { id: '600660', name: '福耀玻璃' },
  { id: '000333', name: '美的集团' },
  { id: '600886', name: '国投电力' },
  { id: '601088', name: '中国神华' },
  { id: '002223', name: '鱼跃医疗' },
  { id: '601288', name: '农业银行' },
  { id: '601899', name: '紫金矿业' },
  { id: '518880', name: '黄金ETF' },
];
const SAT = { id: '512890', name: '红利低波ETF' };
const ALL = [...LEGS, SAT];

type Bar = { date: string; close: number };

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function sinaDaily(code: string, len = 220): Promise<Bar[]> {
  const sym = (/^[65]/.test(code) ? 'sh' : 'sz') + code;
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${len}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
      const txt = await r.text();
      const arr = JSON.parse(txt);
      if (Array.isArray(arr) && arr.length) return arr.map((x: any) => ({ date: String(x.day).slice(0, 10), close: Number(x.close) }));
    } catch { /* retry */ }
    await sleep(800);
  }
  return [];
}

function std(a: number[]): number {
  if (a.length < 2) return 0;
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
function mean(a: number[]): number { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function median(a: number[]): number { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; }
function pct(a: number[], p: number): number { const s = [...a].sort((x, y) => x - y); if (!s.length) return 0; const idx = (s.length - 1) * p; const lo = Math.floor(idx); const hi = Math.ceil(idx); return s[lo] + (s[hi] - s[lo]) * (idx - lo); }
function fmt(x: number, d = 2): string { return x.toFixed(d); }
function pctS(x: number, d = 2): string { return (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%'; }

async function main() {
  const univ = await loadRealUniverse();
  const byId = new Map(univ.map((i) => [i.id, i as any]));

  // 1) 每腿：parquet hfq 序列 + 新浪最新几日拼接
  const adjClose = new Map<string, Map<string, number>>();
  const allDates = new Set<string>();
  const latestSina: Record<string, Bar[]> = {};
  for (const { id } of ALL) {
    const inst = byId.get(id);
    if (!inst) { console.log('缺 parquet', id); continue; }
    const hfq: Bar[] = (inst.bars as any[]).map((b) => ({ date: String(b.tradeDate).slice(0, 10), close: Number(b.close) }));
    const lastHfq = hfq[hfq.length - 1];
    const sina = await sinaDaily(id);
    await sleep(250);
    latestSina[id] = sina;
    const m = new Map<string, number>();
    // 只保留近 400 根 hfq 足够算 250 日线 / RSI
    for (let i = Math.max(0, hfq.length - 400); i < hfq.length; i++) { m.set(hfq[i].date, hfq[i].close); allDates.add(hfq[i].date); }
    // 拼接 parquet 之后的新浪交易日（按收益率滚动 hfq 价）
    let lastSinaClose = sina.find((b) => b.date === lastHfq.date)?.close;
    if (lastSinaClose == null) lastSinaClose = sina[sina.length - 1]?.close; // fallback
    let lvl = lastHfq.close;
    let prevSina = lastSinaClose;
    for (const b of sina) {
      if (b.date <= lastHfq.date) continue;
      const r = prevSina ? b.close / prevSina - 1 : 0;
      lvl = lvl * (1 + r);
      m.set(b.date, lvl);
      allDates.add(b.date);
      prevSina = b.close;
    }
    adjClose.set(id, m);
  }

  const dates = [...allDates].sort().filter((d) => d >= '2025-01-01');
  const latestDate = dates[dates.length - 1];

  // 日收益矩阵（等权组合 = 各腿日收益均值）
  const retByDate = (id: string): Map<string, number> => {
    const m = adjClose.get(id)!;
    const out = new Map<string, number>();
    const ds = [...m.keys()].sort();
    for (let i = 1; i < ds.length; i++) out.set(ds[i], m.get(ds[i])! / m.get(ds[i - 1])! - 1);
    return out;
  };
  const rets = new Map<string, Map<string, number>>();
  for (const { id } of LEGS) rets.set(id, retByDate(id));

  // 用所有腿都有收益的日期构造 EW 序列
  const portDates: string[] = [];
  const portRet: number[] = [];
  for (const d of dates) {
    if (d < '2025-02-01') continue;
    const rs = LEGS.map((l) => rets.get(l.id)!.get(d));
    if (rs.some((x) => x == null || !isFinite(x as number))) continue;
    portDates.push(d);
    portRet.push(mean(rs as number[]));
  }
  // 组合净值
  const nav: number[] = [1];
  for (let i = 0; i < portRet.length; i++) nav.push(nav[nav.length - 1] * (1 + portRet[i]));
  // nav[j] = portDates[j-1] 收盘后的净值；定义 portDates[i] 对应 nav[i+1]
  const dateToIdx = new Map<string, number>();
  portDates.forEach((d, i) => dateToIdx.set(d, i)); // 该日收益在 portRet[i]，净值在 nav[i+1]

  const idxOf = (date: string): number => {
    // 最后一个 <= date 的 portDates 索引（收益索引）；返回对应收盘净值下标 i+1
    let lo = 0, hi = portDates.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (portDates[mid] <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans; // -1 means before start
  };
  const navAt = (date: string): number => { const i = idxOf(date); return i < 0 ? 1 : nav[i + 1]; };

  console.log(`\n===== 12 腿等权组合（日再平衡近似，hfq 总收益口径，截至 ${latestDate}）=====`);
  const base = '2026-05-29';
  const nowNav = navAt(latestDate);
  const baseNav = navAt(base);
  console.log(`2026-05-29 → ${latestDate}：${pctS(nowNav / baseNav - 1)}`);
  const ytdBase = navAt('2025-12-31');
  console.log(`2026 年初至今：${pctS(nowNav / ytdBase - 1)}（2025-12-31 起）`);

  // 月度收益（2026-01 .. 当前）
  console.log('\n月度收益（组合等权）：');
  const months = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const monthEnd = (ym: string) => { let last = ''; for (const d of portDates) if (d.startsWith(ym)) last = d; return last; };
  let prevEndNav = navAt('2025-12-31');
  for (const ym of months) {
    const last = monthEnd(ym);
    if (!last) continue;
    const cur = navAt(last);
    const r = cur / prevEndNav - 1;
    console.log(`  ${ym}  ${pctS(r)}   月末净值 ${cur.toFixed(4)}`);
    prevEndNav = cur;
  }

  // 回撤 / 波动
  const wStart = idxOf('2026-06-01');
  let peak = 0, peakDate = '', peakIdx = 0;
  const ddBuckets: { date: string; dd: number; nav: number; peakDate: string }[] = [];
  for (let i = Math.max(wStart, 0); i < portDates.length; i++) {
    const v = nav[i + 1];
    if (v > peak) { peak = v; peakDate = portDates[i]; peakIdx = i; }
    ddBuckets.push({ date: portDates[i], dd: v / peak - 1, nav: v, peakDate });
  }
  const maxDD = Math.min(...ddBuckets.map((x) => x.dd));
  const maxDDrec = ddBuckets.find((x) => x.dd === maxDD)!;
  console.log(`\n2026-06 以来最大回撤：${(maxDD * 100).toFixed(2)}%（谷底 ${maxDDrec.date}）`);
  console.log(`当前距高点（${peakDate}）：${((nowNav / peak - 1) * 100).toFixed(2)}%`);
  console.log(`距 6 月以来高点回撤清单（最近 30 个交易日）：`);
  for (const x of ddBuckets.slice(-30).filter((_, i) => i % 5 === 0 || i === ddBuckets.length - 1)) {
    console.log(`  ${x.date}  nav ${x.nav.toFixed(4)}  dd ${(x.dd * 100).toFixed(2)}%`);
  }

  // 区间收益
  const retBetween = (a: string, b: string) => navAt(b) / navAt(a) - 1;
  const lastIdx = portDates.length - 1;
  const retN = (n: number) => nav[lastIdx + 1] / nav[lastIdx + 1 - n] - 1;
  console.log(`\n近 5 日：${pctS(retN(5))} ｜ 近 10 日：${pctS(retN(10))} ｜ 近 20 日：${pctS(retN(20))} ｜ 近 60 日：${pctS(retN(60))}`);
  const volLast = (n: number) => std(portRet.slice(-n)) * Math.sqrt(250);
  console.log(`20 日年化波动：${(volLast(20) * 100).toFixed(1)}% ｜ 60 日：${(volLast(60) * 100).toFixed(1)}% ｜ 250 日：${(std(portRet.slice(-250)) * Math.sqrt(250) * 100).toFixed(1)}%`);
  // 近 20 日波动 vs 之前 20 日
  console.log(`前 20 日（约 11 月中）年化波动：${(std(portRet.slice(-40, -20)) * Math.sqrt(250) * 100).toFixed(1)}%`);

  // 逐腿表
  console.log(`\n===== 逐腿（截至 ${latestDate}）=====`);
  console.log(`${'名称'.padEnd(12)}${'近1月'.padStart(9)}${'近6月'.padStart(9)}${'距250高'.padStart(9)}${'MA20'.padStart(7)}${'MA60'.padStart(7)}${'20日波'.padStart(8)}${'RSI14'.padStart(7)}`);
  const legStats: any[] = [];
  for (const { id, name } of ALL) {
    const m = adjClose.get(id)!;
    const ds = [...m.keys()].filter((d) => d <= latestDate).sort();
    if (!ds.length) continue;
    const cl = ds.map((d) => m.get(d)!);
    const last = cl[cl.length - 1];
    const r1m = retBetweenFor(m, 21);
    const r6m = m.get(latestDate)! / (m.get('2026-05-29') ?? m.get(cl[Math.max(0, cl.length - 121)])!) - 1;
    const high250 = Math.max(...cl.slice(-250));
    const ma = (n: number) => mean(cl.slice(-n));
    const ma20 = ma(20), ma60 = ma(60);
    // RSI14
    let gain = 0, loss = 0;
    for (let i = cl.length - 14; i < cl.length; i++) {
      const ch = cl[i] - cl[i - 1];
      if (ch > 0) gain += ch; else loss -= ch;
    }
    const rsi = loss === 0 ? 100 : 100 - 100 / (1 + (gain / 14) / (loss / 14));
    const v20 = std(cl.slice(-21).map((x, i, a) => (i ? x / a[i - 1] - 1 : 0)).slice(1)) * Math.sqrt(250);
    legStats.push({ id, name, r1m, r6m, dd250: last / high250 - 1, pctMA20: last / ma20 - 1, pctMA60: last / ma60 - 1, v20, rsi, last });
    console.log(
      `${name.padEnd(12)}${pctS(r1m).padStart(9)}${pctS(r6m).padStart(9)}${((last / high250 - 1) * 100).toFixed(1).padStart(8)}%` +
      `${((last / ma20 - 1) * 100).toFixed(1).padStart(6)}%${((last / ma60 - 1) * 100).toFixed(1).padStart(6)}%` +
      `${(v20 * 100).toFixed(0).padStart(7)}%${rsi.toFixed(0).padStart(7)}`,
    );
  }
  const nBelow20 = legStats.filter((x) => x.pctMA20 < 0).length;
  const nBelow60 = legStats.filter((x) => x.pctMA60 < 0).length;
  const nNeg1m = legStats.filter((x) => x.r1m < 0).length;
  console.log(`\n广度：跌破 MA20 ${nBelow20}/${ALL.length} ｜ 跌破 MA60 ${nBelow60}/${ALL.length} ｜ 近 1 月下跌 ${nNeg1m}/${ALL.length}`);
  // 红利低波的 6m/1m 已在逐腿表（第 13 行）

  // 过去 20 天内 12 腿各自表现（最近一个月内前 10 日 vs 后 10 日）——看趋势是否在减弱
  console.log('\n近 20 日两段拆分（前 10 日 / 后 10 日）：');
  const segA = nav[lastIdx - 9] / nav[lastIdx - 19] - 1; // 约 10 日前段
  const segB = nav[lastIdx + 1] / nav[lastIdx - 9] - 1;
  console.log(`  前 10 日 ${pctS(segA)} ｜ 后 10 日 ${pctS(segB)}`);

  // ===== 历史条件概率 =====
  // 用完整 12 腿等权序列（拼 hfq 全历史）
  console.log(`\n===== 历史条件概率（12 腿等权日再平衡；2017→${latestDate}）=====`);
  // 构建全历史日收益：需要每腿完整历史（从最晚起始日开始）
  const fullDatesMap = new Map<string, Map<string, number>>();
  for (const { id } of LEGS) {
    const inst = byId.get(id);
    const hfq: Bar[] = (inst as any).bars.map((b: any) => ({ date: String(b.tradeDate).slice(0, 10), close: Number(b.close) }));
    const m = new Map<string, number>();
    for (const b of hfq) m.set(b.date, b.close);
    // 拼接新浪（最新几日）
    const lastHfq = hfq[hfq.length - 1];
    const sina = latestSina[id] ?? [];
    let prevSina = sina.find((b) => b.date === lastHfq.date)?.close ?? sina[sina.length - 1]?.close ?? 0;
    let lvl = lastHfq.close;
    for (const b of sina) {
      if (b.date <= lastHfq.date) continue;
      lvl = lvl * (1 + (prevSina ? b.close / prevSina - 1 : 0));
      m.set(b.date, lvl); prevSina = b.close;
    }
    // 转收益
    const rr = new Map<string, number>();
    const ds = [...m.keys()].sort();
    for (let i = 1; i < ds.length; i++) rr.set(ds[i], m.get(ds[i])! / m.get(ds[i - 1])! - 1);
    fullDatesMap.set(id, rr);
  }
  // 找共同交易日（从最早可行日）
  const allD: string[] = [];
  const refDs = [...fullDatesMap.get(LEGS[0].id)!.keys()].sort();
  for (const d of refDs) {
    const ok = LEGS.every((l) => fullDatesMap.get(l.id)!.has(d));
    if (ok) allD.push(d);
  }
  // 最早共同日开始（要求 ≥ 某个日期，取 2017-01-01 后；样本期按全部可用报告）
  const firstCommon = allD[0];
  console.log(`  数据起点（12 腿共同）: ${firstCommon}  共 ${allD.length} 个交易日`);
  const ewRet: number[] = allD.map((d) => mean(LEGS.map((l) => fullDatesMap.get(l.id)!.get(d)!)));
  const cum: number[] = [1];
  for (const r of ewRet) cum.push(cum[cum.length - 1] * (1 + r));

  // 滚动条件：r126, r21, fwd21 + 未来 21 日内最大不利（相对起点）
  const rows: { date: string; r126: number; r21: number; fwd21: number; fwdMaxDD: number; belowMA20: boolean }[] = [];
  for (let i = 126; i + 21 < allD.length; i++) {
    const r126 = cum[i + 1] / cum[i + 1 - 126] - 1;
    const r21 = cum[i + 1] / cum[i - 21 + 1] - 1; // 最近 21 日
    const fwd21 = cum[i + 22] / cum[i + 1] - 1;
    let minv = cum[i + 1];
    for (let j = i + 1; j <= i + 21; j++) minv = Math.min(minv, cum[j + 1]);
    const fwdMaxDD = minv / cum[i + 1] - 1;
    const ma20 = mean(cum.slice(i + 1 - 19, i + 2)); // approx price MA on cum (ok roughly)
    rows.push({ date: allD[i], r126, r21, fwd21, fwdMaxDD, belowMA20: cum[i + 1] < ma20 });
  }
  // 当前读数
  const curI = allD.length - 1;
  const curR126 = cum[curI + 1] / cum[curI + 1 - 126] - 1;
  const curR21 = cum[curI + 1] / cum[curI + 1 - 21] - 1;
  console.log(`\n当前读数（${latestDate}）：近 126 日 ${pctS(curR126)} ｜ 近 21 日 ${pctS(curR21)} ｜ 近 63 日 ${pctS(cum[curI + 1] / cum[curI + 1 - 63] - 1)}`);
  // 阈值：用当前 r126 的近似分位
  const r126s = rows.map((r) => r.r126).sort((a, b) => a - b);
  const curPctile = r126s.filter((x) => x <= curR126).length / r126s.length;
  console.log(`当前近 126 日涨幅在历史分位：${(curPctile * 100).toFixed(0)}%`);

  const stat = (label: string, arr: typeof rows) => {
    if (!arr.length) { console.log(`  ${label.padEnd(44)} N=0`); return; }
    const f = arr.map((x) => x.fwd21);
    const dd = arr.map((x) => x.fwdMaxDD);
    console.log(
      `  ${label.padEnd(44)} N=${String(arr.length).padStart(4)}  均值 ${pctS(mean(f)).padStart(7)}  中位 ${pctS(median(f)).padStart(7)}  ` +
      `胜率 ${((f.filter((x) => x > 0).length / f.length) * 100).toFixed(0).padStart(2)}%  p10 ${pctS(pct(f, 0.1)).padStart(7)}  最差 ${pctS(Math.min(...f)).padStart(7)}  平均未来最大回撤 ${pctS(mean(dd)).padStart(7)}`,
    );
  };
  console.log('\n未来 21 个交易日收益（条件 → 结果）：');
  stat('无条件（基线）', rows);
  const ths = [0.08, 0.12, 0.15, 0.20];
  for (const th of ths) {
    stat(`近 126 日涨幅 ≥ ${(th * 100).toFixed(0)}%`, rows.filter((r) => r.r126 >= th));
  }
  stat('近 126 日 ≥ 15% 且 近 21 日 < 0（转弱）', rows.filter((r) => r.r126 >= 0.15 && r.r21 < 0));
  stat('近 126 日 ≥ 15% 且 近 21 日 ≤ -2%', rows.filter((r) => r.r126 >= 0.15 && r.r21 <= -0.02));
  stat('近 126 日 ≥ 15% 且 跌破 MA20', rows.filter((r) => r.r126 >= 0.15 && r.belowMA20));
  stat('近 126 日 ≥ 15% 且 近 21 日 < 0 且破 MA20', rows.filter((r) => r.r126 >= 0.15 && r.r21 < 0 && r.belowMA20));
  stat('近 126 日 ≥ 15% 但 近 21 日 ≥ 0（仍强）', rows.filter((r) => r.r126 >= 0.15 && r.r21 >= 0));
  stat('近 126 日 ≥ 15% 且 近 21 日 < -3%', rows.filter((r) => r.r126 >= 0.15 && r.r21 < -0.03));

  // 月度连涨口径
  console.log('\n===== 月线口径：连涨 N 个月后，下一个月收益 =====');
  const allM: { ym: string; ret: number }[] = [];
  const byYm = new Map<string, number>();
  for (let i = 0; i < allD.length; i++) {
    const ym = allD[i].slice(0, 7);
    byYm.set(ym, (byYm.get(ym) ?? 1) * (1 + ewRet[i]));
  }
  let prevM = 1;
  for (const [ym, v] of [...byYm.entries()].sort()) { allM.push({ ym, ret: v / prevM - 1 }); prevM = v; }
  // 当前连涨月数
  let streak = 0;
  for (let i = allM.length - 1; i >= 0; i--) { if (allM[i].ret > 0) streak++; else break; }
  console.log(`当前连续上涨月数：${streak}（从 ${allM[allM.length - streak]?.ym} 起）— 注意最后一个月为未完成月`);
  for (const N of [3, 4, 5, 6]) {
    const nxt: number[] = [];
    let run = 0;
    for (let i = 0; i < allM.length - 1; i++) {
      if (allM[i].ret > 0) run++; else run = 0;
      if (run >= N) nxt.push(allM[i + 1].ret);
    }
    if (!nxt.length) { console.log(`  连涨≥${N}个月后：样本不足`); continue; }
    console.log(`  连涨≥${N}个月后 下月：N=${String(nxt.length).padStart(3)}  均值 ${pctS(mean(nxt)).padStart(7)}  中位 ${pctS(median(nxt)).padStart(7)}  胜率 ${((nxt.filter((x) => x > 0).length / nxt.length) * 100).toFixed(0)}%  最差 ${pctS(Math.min(...nxt))}`);
  }

  // 同条件（近 6 月涨幅大）下：各腿 1 个月内 跌幅 top
  console.log('\n===== 最近 1 个月跌幅前 5（12 腿 + 红利）=====');
  for (const x of [...legStats].sort((a, b) => a.r1m - b.r1m).slice(0, 6)) {
    console.log(`  ${x.name.padEnd(12)} ${pctS(x.r1m)}  6M ${pctS(x.r6m)}  距250日高 ${((x.dd250) * 100).toFixed(1)}%`);
  }
}

function retBetweenFor(m: Map<string, number>, n: number): number {
  const ds = [...m.keys()].sort();
  const last = ds[ds.length - 1];
  const prev = ds[Math.max(0, ds.length - 1 - n)];
  return m.get(last)! / m.get(prev)! - 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
