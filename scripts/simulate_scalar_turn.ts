/**
 * 模拟标量掉头所需天数：给定当前真实 K 线，叠加不同的未来价格路径，
 * 逐日重算与生产同口径的 EWMAC composite scalar，找出首次 >0 / >+2 / >+5 的天数。
 *
 * 口径与 ashareStrategies.ts 完全一致：
 *   ewmac_i = clamp((EMA_fast - EMA_slow) / ATR * 4.2, ±20)
 *   composite = 0.4*ewmac8_32 + 0.35*ewmac16_64 + 0.25*ewmac32_128
 *   ATR 用真实波幅 mean(max(H-L,|H-昨收|,|L-昨收|), 20) —— 与 realData.ts 一致
 *
 * 用途：回答"标量掉头需要几天"，不是投资建议。
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';

const alpha = (span: number) => 2 / (span + 1);
function emaLast(values: number[], span: number): number {
  const a = alpha(span);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = a * values[i] + (1 - a) * e;
  return e;
}
function atr20(closes: number[], highs: number[], lows: number[]): number {
  const tr: number[] = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    const pc = closes[i - 1];
    tr.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - pc), Math.abs(lows[i] - pc)));
  }
  const win = tr.slice(-20);
  return win.reduce((a, b) => a + b, 0) / win.length;
}
function scalar(closes: number[], highs: number[], lows: number[]): number {
  const atr = atr20(closes, highs, lows);
  if (!(atr > 0)) return 0;
  const f = (fast: number, slow: number) => {
    const d = emaLast(closes, fast) - emaLast(closes, slow);
    return Math.max(-20, Math.min(20, Number(((d / atr) * 4.2).toFixed(1))));
  };
  return Number((f(8, 32) * 0.4 + f(16, 64) * 0.35 + f(32, 128) * 0.25).toFixed(1));
}

type Path = { label: string; daily: number; jumpFirst?: number };
const PATHS: Path[] = [
  { label: '横盘不动（0%/天）', daily: 0 },
  { label: '阴跌不止（-1%/天）', daily: -0.01 },
  { label: '今天+5%后横盘', daily: 0, jumpFirst: 0.05 },
  { label: '今天+5%后+1%/天', daily: 0.01, jumpFirst: 0.05 },
  { label: '今天+10%后横盘', daily: 0, jumpFirst: 0.10 },
  { label: '连续+1%/天', daily: 0.01 },
  { label: '连续+2%/天', daily: 0.02 },
  { label: '连续+3%/天', daily: 0.03 },
  { label: '连续+5%/天', daily: 0.05 },
];

const TARGETS = [
  { code: '588000', name: '科创50ETF' },
  { code: '512480', name: '半导体ETF' },
  { code: '512760', name: '芯片ETF' },
  { code: '518880', name: '黄金ETF(你的持仓)' },
  { code: '513180', name: '恒科ETF(你的持仓)' },
  { code: '562500', name: '机器人ETF(旧持仓)' },
];

async function main() {
  for (const t of TARGETS) {
    let rows: any[] = [];
    for (let k = 0; k < 3; k++) {
      try {
        rows = await fetchTencentHfqDaily(t.code, 400);
        if (rows.length > 200) break;
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 800));
    }
    if (rows.length < 200) { console.log(`${t.name} 数据不足(${rows.length})，跳过`); continue; }

    const closes = rows.map((r) => r.close);
    const highs = rows.map((r) => r.high);
    const lows = rows.map((r) => r.low);
    const base = scalar(closes, highs, lows);
    const lastClose = closes[closes.length - 1];
    // 历史日内振幅中位数：模拟未来 high/low 用同比例，保证 ATR 与价格同尺度
    const ranges = rows.slice(-60).map((r) => (r.high - r.low) / r.close);
    ranges.sort((a, b) => a - b);
    const medRange = ranges[Math.floor(ranges.length / 2)];

    console.log(`\n========== ${t.name} ${t.code} ==========`);
    console.log(`真实末根 ${rows[rows.length - 1].tradeDate} 收 ${lastClose.toFixed(3)} | 当前标量 ${base > 0 ? '+' : ''}${base} | 60日中位振幅 ${(medRange * 100).toFixed(2)}%`);
    console.log('路径\t\t\t到0\t到+2\t到+5\t20日后标量');

    for (const p of PATHS) {
      const c = closes.slice(); const h = highs.slice(); const l = lows.slice();
      let d0 = -1, d2 = -1, d5 = -1, last = base;
      for (let day = 1; day <= 20; day++) {
        const prev = c[c.length - 1];
        const ret = day === 1 && p.jumpFirst != null ? p.jumpFirst : p.daily;
        const px = prev * (1 + ret);
        c.push(px);
        h.push(px * (1 + medRange / 2));
        l.push(px * (1 - medRange / 2));
        const s = scalar(c, h, l);
        last = s;
        if (d0 < 0 && s > 0) d0 = day;
        if (d2 < 0 && s >= 2) d2 = day;
        if (d5 < 0 && s >= 5) d5 = day;
      }
      const f = (d: number) => d > 0 ? `${d}天` : '>20天';
      console.log(`${p.label.padEnd(20)}\t${f(d0)}\t${f(d2)}\t${f(d5)}\t${last > 0 ? '+' : ''}${last}`);
    }
  }
}

main();
