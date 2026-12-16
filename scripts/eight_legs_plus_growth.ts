/**
 * 「当前 8 腿 + 成长标的」可行性回测
 * 用户实际持仓（2026-12-09，归一化后不含现金 12.2%）：
 *   300ETF 4.33% / 债(城投+国债合并→511260) 47.19% / 红利低波 22.60% / 纳指 8.20% / 黄金 1.05% / 海控 16.63%
 * 测试：从债腿挪 5% / 10% 给成长腿（科创50 / 恒生科技 / 机器人），同窗口配对比较。
 * 用法：node_modules/.bin/tsx scripts/eight_legs_plus_growth.ts
 */
import { loadRealUniverse } from '../src/services/realData';
import { runRealBacktest } from '../src/services/backtestEngine';
import { DEFAULT_CARVER_SETTINGS } from '../src/services/carverEngine';
import type { AShareInstrument } from '../src/types/ashare';

const BASE: [string, number][] = [
  ['510300', 0.0433],
  ['511260', 0.4719], // 城投 15.2% + 十年国债 25.1% 合并（两债腿波动同量级）
  ['512890', 0.2260],
  ['513100', 0.0820],
  ['518880', 0.0105],
  ['601919', 0.1663],
];
const GROWTH: [string, string][] = [
  ['588000', '科创50'],
  ['513180', '恒生科技'],
  ['562500', '机器人'],
];

const trim = (i: AShareInstrument, cut: string): AShareInstrument | null => {
  const bars = (i as any).bars.filter((b: any) => b.tradeDate >= cut);
  if (bars.length < 260) return null;
  const last = bars[bars.length - 1];
  return { ...i, bars, currentPrice: last.close, preClose: last.preClose, changePct: last.changePct,
    dailyATR: last.atr20 ?? last.close * 0.02, barsCount: bars.length, lastBarDate: last.tradeDate } as AShareInstrument;
};

function line(tag: string, m: any) {
  const s = m.carver;
  console.log(`  ${tag.padEnd(26)} 年化 ${s.cagrPct.toFixed(2).padStart(6)}%  波动 ${s.annVolPct.toFixed(2).padStart(5)}%  夏普 ${s.sharpe.toFixed(2).padStart(5)}  索提诺 ${s.sortino.toFixed(2).padStart(5)}  回撤 ${s.maxDrawdownPct.toFixed(2).padStart(7)}%  Calmar ${s.calmar.toFixed(2).padStart(5)}  [${m.startDate}~${m.endDate}]`);
}

async function main() {
  const pool = await loadRealUniverse();
  const byId = new Map(pool.filter((i) => !i.syntheticBars).map((i) => [i.id, i]));
  for (const [id] of BASE) if (!byId.get(id)) return console.error(`基准腿缺失 ${id}`);
  const settings = { ...DEFAULT_CARVER_SETTINGS, totalCapital: 1_000_000 };

  for (const [gid, gname] of GROWTH) {
    const g = byId.get(gid);
    if (!g) { console.log(`\n✗ ${gname}(${gid}) 不在池内，跳过`); continue; }
    const gBars = (g as any).bars;
    const cut = gBars[0].tradeDate;
    const legs = BASE.map(([id, w]) => ({ inst: trim(byId.get(id)!, cut), w })).filter((x) => x.inst) as { inst: AShareInstrument; w: number }[];
    const gT = trim(g, cut)!;
    if (!gT || legs.length < BASE.length) { console.log(`\n✗ ${gname} 同窗口腿不全`); continue; }

    console.log(`\n===== 对照：${gname} ${gid}（窗口起点 ${cut}，${gT.barsCount} 根）=====`);
    // A 基准
    line('A 基准 8 腿（无成长）', runRealBacktest(legs.map(({ inst, w }) => ({ ...inst, riskBudgetWeight: w })), settings).metrics);

    for (const shift of [0.05, 0.10]) {
      const w = legs.map(({ inst, w: ww }) => ({ ...inst, riskBudgetWeight: inst.id === '511260' ? ww - shift : ww }));
      w.push({ ...gT, riskBudgetWeight: shift });
      const m = runRealBacktest(w, settings).metrics;
      line(`A + ${gname} ${(shift * 100).toFixed(0)}%（从债挪）`, m);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
