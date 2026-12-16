/**
 * 中远海控 601919 当前状态：把新浪 12-11~12-16 续接到 parquet hfq 序列，算标量/均线/位置/目标股数
 * 用法：node_modules/.bin/tsx scripts/check_601919_now.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { evaluateAShareStrategies } from '../src/services/ashareStrategies';
import { DEFAULT_CARVER_SETTINGS, calculatePortfolio, calculateInstrumentPosition } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const CODE = '601919';
const TOTAL = 212_755;

async function sina(code: string, len = 260) {
  const sym = 'sh' + code;
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${len}`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn' } });
  return JSON.parse(await r.text()) as any[];
}

function atr20s(bars: any[]): number[] {
  const tr: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const pc = i > 0 ? bars[i - 1].close : b.close;
    tr.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
  }
  const out: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < 20) out.push(0);
    else out.push(tr.slice(i - 19, i + 1).reduce((a, c) => a + c, 0) / 20);
  }
  return out;
}

async function main() {
  const univ = await loadRealUniverse();
  const inst: any = univ.find((i) => i.id === CODE)!;
  const bars0: any[] = inst.bars.map((b: any) => ({ ...b }));
  const last0 = bars0[bars0.length - 1];
  const sn = await sina(CODE);
  const sinaLast0 = sn.find((x) => String(x.day).slice(0, 10) === String(last0.tradeDate).slice(0, 10));
  if (!sinaLast0) throw new Error('新浪没有交易日 ' + last0.tradeDate);
  const factor = last0.close / Number(sinaLast0.close);
  console.log(`因子 = ${factor.toFixed(2)}（hfq末收 ${last0.close} / 新浪 ${sinaLast0.close} @ ${last0.tradeDate}）`);
  const newRows = sn.filter((x) => String(x.day).slice(0, 10) > String(last0.tradeDate).slice(0, 10));
  const ext: any[] = [...bars0];
  for (const x of newRows) {
    ext.push({
      tradeDate: String(x.day).slice(0, 10),
      open: Number(x.open) * factor, high: Number(x.high) * factor, low: Number(x.low) * factor, close: Number(x.close) * factor,
      preClose: ext[ext.length - 1].close, volume: Number(x.volume),
    });
  }
  const atr = atr20s(ext);
  for (let i = 0; i < ext.length; i++) ext[i].atr20 = atr[i] || undefined;
  // 仅保留近 300 根给标量（老数据足够）
  const bars = ext.slice(-300);
  const last = bars[bars.length - 1];
  const marketPx = Number(newRows[newRows.length - 1].close); // 最近收盘 = 市价
  console.log(`最新交易日 ${last?.tradeDate} 市价 ${marketPx}  ｜ hfq 序列共 ${ext.length} 根`);

  const live: any = { ...inst, bars, currentPrice: marketPx, dailyATR: (bars[bars.length - 1].atr20 ?? 0) / (last.close) * marketPx, syntheticBars: false, signals: undefined };
  delete live.signals;
  const sig: any = evaluateAShareStrategies(live, univ);
  console.log(`标量：ewmac8/32 ${sig?.ewmacFastSlow?.ewmac8_32}  16/64 ${sig?.ewmacFastSlow?.ewmac16_64}  32/128 ${sig?.ewmacFastSlow?.ewmac32_128}  合成 ${sig?.ewmacFastSlow?.compositeScalar}  最终 ${sig?.finalForecastScalar}`);
  console.log(`MA250/绝对动量：${sig?.absoluteMomentumPass}`);

  const closes = bars.map((b) => b.close);
  const ma = (n: number) => closes.slice(-n).reduce((a, c) => a + c, 0) / n;
  for (const n of [5, 10, 20, 60, 120, 250]) {
    const v = ma(n); console.log(`MA${n} = ${(v * marketPx / last.close).toFixed(3)}（市价口径） 现价偏离 ${((marketPx / (v * marketPx / last.close) - 1) * 100).toFixed(2)}%`);
  }
  // 高低点（近 250 交易日的 hfq → 市价口径）
  const recent = bars.slice(-250);
  const hi = Math.max(...recent.map((b) => b.high)), lo = Math.min(...recent.map((b) => b.low));
  const hiDate = recent.find((b) => b.high === hi)?.tradeDate;
  const loDate = recent.find((b) => b.low === lo)?.tradeDate;
  console.log(`250日高 ${ (hi * marketPx / last.close).toFixed(2)} (${hiDate}) 距 ${((marketPx / (hi * marketPx / last.close) - 1) * 100).toFixed(2)}%  ｜ 250日低 ${(lo * marketPx / last.close).toFixed(2)} (${loDate})`);
  // 近 15 日行情
  console.log('\n近 12 日（市价）：');
  const tail = sn.slice(-12);
  for (const x of tail) {
    const prev = tail[tail.indexOf(x) - 1];
    const ch = prev ? (Number(x.close) / Number(prev.close) - 1) * 100 : 0;
    console.log(`  ${String(x.day).slice(0, 10)}  close ${Number(x.close).toFixed(2)}  ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%  vol ${(Number(x.volume) / 1e4).toFixed(1)}万手  high ${x.high} low ${x.low}`);
  }
  // 目标股数（12 腿等权 1/12，IDM=1.80，总资金 TOTAL，0 杠杆）
  const settings: any = { ...DEFAULT_CARVER_SETTINGS, totalCapital: TOTAL };
  const liveLegs: any[] = [live];
  const res: any = calculatePortfolio(liveLegs, settings);
  const idm = Number(res?.summary?.carverIDM ?? 1.8);
  // 为了让目标股数口径与 12 腿一致，用 1.8 作为 IDM，权重 1/12
  live.riskBudgetWeight = 1 / 12;
  const p: any = calculateInstrumentPosition(live, liveLegs, settings, 1.8);
  console.log(`\n目标（IDM 1.8，权重 1/12，总资金 ${TOTAL.toLocaleString()}）：标量 ${p?.forecastScalar?.toFixed?.(1)} 乘数 ${p?.scalarMultiplier?.toFixed?.(2)} 基准股数 ${p?.basePositionShares} 目标股数 ${p?.targetShares} 目标市值 ¥${Math.round(p?.targetCapital ?? 0).toLocaleString()}`);
  console.log(`当前持有 900 股 = ¥${(900 * marketPx).toFixed(0).toLocaleString()} → 差额 ${(Number(p?.targetShares ?? 0) - 900)} 股`);
}
main().catch((e) => { console.error(e); process.exit(1); });
