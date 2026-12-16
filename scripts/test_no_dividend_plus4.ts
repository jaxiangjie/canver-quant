/**
 * 回归单测：删除「高股息 sector_etf 且 |scalar|<5 强制 +4」硬编码规则（2026-12-16 阶段1）
 *
 * 旧规则（src/services/ashareStrategies.ts 第 415–417 行，已删）：
 *   if (category==='sector_etf' && dividendYield>4.0 && |finalScalar|<5) finalScalar += 4;
 * 依赖 mockData 写死的 512890（category='sector_etf'、dividendYield=4.85）→ 把 4.2 抬到 8.2（乘数 1.41）。
 * 本单测断言：同样温和趋势（composite 落在 (0,5)）下，sector_etf + 高 dividendYield 的最终标量 == composite 本身，
 * 与是否带 dividendYield 字段 / 其他类别完全一致。
 *
 * 用法: npx tsx scripts/test_no_dividend_plus4.ts
 */
import { evaluateAShareStrategies } from '../src/services/ashareStrategies';
import type { AShareInstrument, AShareBar } from '../src/types/ashare';

function makeBars(n = 300): AShareBar[] {
  const bars: AShareBar[] = [];
  let close = 1.0;
  const start = Date.UTC(2024, 0, 1);
  for (let i = 0; i < n; i++) {
    const d = new Date(start + i * 86400000).toISOString().slice(0, 10);
    const prev = close;
    // 温和上行 + 低幅噪声：EWMAC 复合标量落在 (0, 5) 区间（对照 512890 审计时 composite=4.2）
    const ret = 0.000218 + 0.0016 * Math.sin(i * 0.19) + 0.0008 * Math.cos(i * 0.07);
    close = Number((close * (1 + ret)).toFixed(4));
    bars.push({
      tradeDate: d, open: prev, high: Number((Math.max(prev, close) * 1.003).toFixed(4)),
      low: Number((Math.min(prev, close) * 0.997).toFixed(4)), close, preClose: prev,
      volume: 1_000_000, amount: Number((1_000_000 * close).toFixed(0)), turnover: 100,
      changePct: Number((((close - prev) / prev) * 100).toFixed(2)),
    } as AShareBar);
  }
  // 末根 ATR20（hfq 同源口径，与 closes 同尺度）
  const tr: number[] = [0];
  for (let i = 1; i < bars.length; i++) {
    const pc = bars[i - 1].close;
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
  }
  let sum = 0;
  for (let i = 1; i <= 20; i++) sum += tr[bars.length - i];
  (bars[bars.length - 1] as any).atr20 = Number((sum / 20).toFixed(5));
  return bars;
}

function makeInst(category: string, dividendYield?: number): AShareInstrument {
  const bars = makeBars();
  const last = bars[bars.length - 1];
  return {
    id: 'TESTDIV', code: '512890.SH', name: '红利低波ETF(测试)', category, isETF: true, isT0: false,
    stampDutyExempt: true, currentPrice: last.close, preClose: last.preClose ?? last.close, changePct: 0,
    annualizedVol: 0.12, dailyATR: (last as any).atr20, riskBudgetWeight: 0.15, currentShares: 0,
    syntheticBars: false, dataSource: 'parquet', bars,
    ...(dividendYield !== undefined ? { dividendYield } : {}),
  } as unknown as AShareInstrument;
}

function main() {
  const hiDiv = evaluateAShareStrategies(makeInst('sector_etf', 4.85));
  const noDiv = evaluateAShareStrategies(makeInst('sector_etf', undefined));
  const veryHiDiv = evaluateAShareStrategies(makeInst('sector_etf', 6.5));
  const broad = evaluateAShareStrategies(makeInst('broad_etf', 4.85));

  const comp = hiDiv.ewmacFastSlow.compositeScalar;
  console.log('ewmac composite =', comp, ' finalScalar(sector+div4.85) =', hiDiv.finalForecastScalar, ' momentumPass =', hiDiv.absoluteMomentumPass);
  console.log('finalScalar(sector 无dividendYield) =', noDiv.finalForecastScalar, ' finalScalar(sector+div6.5) =', veryHiDiv.finalForecastScalar, ' finalScalar(broad+div4.85) =', broad.finalForecastScalar);

  const assertions: [string, boolean][] = [
    ['测试行情 composite 落在 (0,5) 区间（旧 +4 规则的触发区）', comp > 0 && comp < 5],
    ['sector_etf + dividendYield 4.85：finalScalar == composite（无 +4）', hiDiv.finalForecastScalar === comp],
    ['高股息字段不影响标量（dividendYield=6.5 与无该字段一致）', veryHiDiv.finalForecastScalar === noDiv.finalForecastScalar && noDiv.finalForecastScalar === comp],
    ['类别不影响标量（broad_etf 同 composite）', broad.finalForecastScalar === comp],
    ['确实没有落在旧规则的 composite+4 == 8.2 上', hiDiv.finalForecastScalar !== Number((comp + 4).toFixed(1))],
  ];
  let ok = true;
  for (const [name, pass] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}`);
    if (!pass) ok = false;
  }
  if (!ok) process.exit(1);
  console.log('ALL PASS');
}

main();
