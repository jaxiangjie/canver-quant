/**
 * 反事实回放：把当前账户持仓结构（511010 38.2% / 511220 36.4% / 513100 25.3%）
 * 放回 2020 年债市大跌区间，算真实损益。
 * 数据源：腾讯 hfq（后复权，含分红再投资），与项目引擎同源。
 */
import { fetchTencentHfqDaily } from '../src/services/stagingData';

type Leg = { code: string; name: string; w: number };

const LEGS: Leg[] = [
  { code: '511010', name: '国债ETF(5年)', w: 0.382 },
  { code: '511220', name: '城投债ETF', w: 0.364 },
  { code: '513100', name: '纳指ETF', w: 0.253 },
];

const CAPITAL = 74073;

function pct(a: number, b: number) { return (b / a - 1) * 100; }

async function main() {
  const series: Record<string, Map<string, number>> = {};

  for (const leg of LEGS) {
    for (let k = 0; k < 3; k++) {
      try {
        const rows = await fetchTencentHfqDaily(leg.code, 3200);
        const m = new Map<string, number>();
        for (const r of rows) m.set(r.tradeDate, r.close);
        if (m.size > 500) { series[leg.code] = m; break; }
      } catch (e: any) {
        console.log(`  retry ${leg.code}: ${e?.message ?? e}`);
      }
      await new Promise((r) => setTimeout(r, 900));
    }
    const m = series[leg.code];
    if (!m) { console.log(`✗ ${leg.code} 取数失败`); continue; }
    const ds = [...m.keys()].sort();
    console.log(`${leg.code} ${leg.name}: ${ds[0]} → ${ds[ds.length - 1]} 共 ${ds.length} 根`);
  }

  // 区间定义（10Y 国债收益率拐点）
  const windows: { label: string; from: string; to: string }[] = [
    { label: '2020-04-08 → 2020-05-29（债市急跌段）', from: '2020-04-08', to: '2020-05-29' },
    { label: '2020-04-30 → 2020-06-30（完整调整）', from: '2020-04-30', to: '2020-06-30' },
    { label: '2020-04-08 → 2020-11-30（全程，债熊）', from: '2020-04-08', to: '2020-11-30' },
    { label: '2020-01-02 → 2020-12-31（全年）', from: '2020-01-02', to: '2020-12-31' },
  ];

  // 找最近可用交易日
  function nearest(m: Map<string, number>, d: string, dir: 'le' | 'ge'): string | null {
    const ds = [...m.keys()].sort();
    if (dir === 'le') { const c = ds.filter((x) => x <= d); return c.length ? c[c.length - 1] : null; }
    const c = ds.filter((x) => x >= d); return c.length ? c[0] : null;
  }

  for (const w of windows) {
    console.log(`\n===== ${w.label} =====`);
    let combo = 0;
    let ok = true;
    for (const leg of LEGS) {
      const m = series[leg.code];
      if (!m) { ok = false; continue; }
      const d0 = nearest(m, w.from, 'ge');
      const d1 = nearest(m, w.to, 'le');
      if (!d0 || !d1) { console.log(`  ${leg.name}: 区间无数据`); ok = false; continue; }
      const r = pct(m.get(d0)!, m.get(d1)!);
      combo += leg.w * r;
      console.log(`  ${leg.name.padEnd(14)} ${d0} → ${d1}  收益 ${r >= 0 ? '+' : ''}${r.toFixed(2)}%  贡献 ${(leg.w * r).toFixed(2)}pt`);
    }
    if (ok) {
      console.log(`  ─────────────────────────────────────────────`);
      console.log(`  组合加权收益 ${combo >= 0 ? '+' : ''}${combo.toFixed(2)}% ｜ 74,073 元 → ${(CAPITAL * (1 + combo / 100)).toFixed(0)} 元（${(CAPITAL * combo / 100 >= 0 ? '+' : '')}${(CAPITAL * combo / 100).toFixed(0)} 元）`);
    }
  }

  // 组合净值曲线 + 最大回撤
  const allDates = new Set<string>();
  for (const leg of LEGS) {
    const m = series[leg.code];
    if (!m) continue;
    for (const d of m.keys()) if (d >= '2020-01-01' && d <= '2020-12-31') allDates.add(d);
  }
  const dates = [...allDates].sort();

  // 以 2020-01-02 为基准点，权重固定（不再平衡）
  let nav = 1;
  const navSeries: { d: string; nav: number }[] = [];
  const base: Record<string, number> = {};
  for (const leg of LEGS) {
    const m = series[leg.code];
    const d0 = m ? nearest(m, '2020-01-02', 'ge') : null;
    if (m && d0) base[leg.code] = m.get(d0)!;
  }
  let peak = 1, mdd = 0, mddDate = '';
  let prev: Record<string, number> = { ...base };
  for (const d of dates) {
    if (d < '2020-01-02') continue;
    let r = 0;
    for (const leg of LEGS) {
      const m = series[leg.code];
      if (!m) continue;
      const p = m.get(d) ?? prev[leg.code];
      if (p == null || base[leg.code] == null) continue;
      const pPrev = prev[leg.code] ?? base[leg.code];
      if (pPrev > 0) r += leg.w * (p / pPrev - 1);
      prev[leg.code] = p;
    }
    nav *= 1 + r;
    navSeries.push({ d, nav });
    if (nav > peak) peak = nav;
    const dd = (nav / peak - 1) * 100;
    if (dd < mdd) { mdd = dd; mddDate = d; }
  }

  console.log(`\n===== 组合净值（2020 全年，权重漂移不再平衡）=====`);
  const picks = ['2020-01-02', '2020-03-09', '2020-04-08', '2020-05-29', '2020-06-30', '2020-07-31', '2020-09-30', '2020-11-30', '2020-12-31'];
  for (const p of picks) {
    const hit = navSeries.filter((x) => x.d <= p).pop();
    if (hit) console.log(`  ${hit.d}  净值 ${hit.nav.toFixed(4)}  (${((hit.nav - 1) * 100 >= 0 ? '+' : '')}${((hit.nav - 1) * 100).toFixed(2)}%)`);
  }
  console.log(`\n  2020 全年收益 ${((nav - 1) * 100).toFixed(2)}% ｜ 74,073 → ${(CAPITAL * nav).toFixed(0)} 元`);
  console.log(`  年内最大回撤 ${mdd.toFixed(2)}% (${mddDate}) ｜ 74,073 → ${(CAPITAL * (1 + mdd / 100)).toFixed(0)} 元`);

  // 恢复天数：从最大回撤点到重回前高
  const mddIdx = navSeries.findIndex((x) => x.d === mddDate);
  const recover = navSeries.slice(mddIdx).find((x) => x.nav >= peak);
  if (recover) {
    const days = Math.round((new Date(recover.d).getTime() - new Date(mddDate).getTime()) / 86400000);
    console.log(`  回到前高：${recover.d}（约 ${days} 个自然日 / ${Math.round(days * 0.68)} 个交易日）`);
  } else {
    console.log(`  ⚠ 2020 年内未回到前高（债熊延续到 2021 年）`);
  }

  // ===== 反例：2022 股债双杀 =====
  const w2022: { label: string; from: string; to: string }[] = [
    { label: '2022-01-04 → 2022-04-30（债跌+股跌第一波）', from: '2022-01-04', to: '2022-04-29' },
    { label: '2022 全年（股债双杀）', from: '2022-01-04', to: '2022-12-30' },
  ];
  for (const w of w2022) {
    console.log(`\n===== ${w.label} =====`);
    let combo = 0, ok = true;
    for (const leg of LEGS) {
      const m = series[leg.code];
      if (!m) { ok = false; continue; }
      const d0 = nearest(m, w.from, 'ge');
      const d1 = nearest(m, w.to, 'le');
      if (!d0 || !d1) { ok = false; continue; }
      const r = pct(m.get(d0)!, m.get(d1)!);
      combo += leg.w * r;
      console.log(`  ${leg.name.padEnd(14)} ${d0} → ${d1}  收益 ${r >= 0 ? '+' : ''}${r.toFixed(2)}%  贡献 ${(leg.w * r).toFixed(2)}pt`);
    }
    if (ok) console.log(`  ─────────────────────────────────────────────\n  组合加权 ${combo >= 0 ? '+' : ''}${combo.toFixed(2)}% ｜ 74,073 → ${(CAPITAL * (1 + combo / 100)).toFixed(0)} 元（${(CAPITAL * combo / 100).toFixed(0)} 元）`);
  }
}

main().catch((e) => console.error(e));
