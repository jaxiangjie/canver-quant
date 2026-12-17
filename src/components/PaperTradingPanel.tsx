/**
 * 模拟观察仓面板（2026-12-17 阶段 2）。
 * 展示：
 *   - 观察仓现金/持仓初始态 + 显式锁定无杠杆（maxLeverage=0）徽标
 *   - QDII 折溢价率：自动快照值（腾讯 IOPV）展示 + 手动录入覆盖框（缺失时 N/A 警告）
 *   - 首期试算信号表（现价 / 滚动波动率 / forecast / 纯多头倍数 / 目标股数 / 目标市值 /
 *     QDII 溢价状态 / 最终建议 / 按动态缩放系数（实盘参考总资金/总资金）缩放参考股数）+ 资金闭环核对
 */
import React, { useEffect, useMemo, useState } from 'react';
import type { AShareInstrument, CustomPortfolio, PaperTradingState } from '../types/ashare';
import { AShareDataService } from '../services/apiClient';
import { portfolioToBundle } from '../services/customPortfolioStore';
import { resolveUniverseDetailed } from '../services/bundles';
import { computeUniverseCorrelationMatrix } from '../services/correlationEngine';
import { IDM_CORRELATION_WINDOW, type PortfolioCorrelationOverride } from '../services/carverEngine';
import {
  buildPaperSignalTable,
  commitPaperExecution,
  QDII_PREMIUM_BUY_LIMIT_PCT,
} from '../services/paperTrading';

interface Props {
  portfolio: CustomPortfolio;
  universe: AShareInstrument[];
  onUpdatePaper?: (portfolioId: string, patch: Partial<PaperTradingState>) => void;
}

const fmtMoney = (v: number) => `¥${Math.round(v).toLocaleString('zh-CN')}`;
const bareOf = (code: string) => String(code || '').split('.')[0];

export const PaperTradingPanel: React.FC<Props> = ({ portfolio, universe, onUpdatePaper }) => {
  const paper = portfolio.paper;
  const enabled = !!paper?.enabled;

  const bundleRes = useMemo(
    () => (enabled ? portfolioToBundle(portfolio, universe) : null),
    [enabled, portfolio, universe],
  );
  const resolvedBase = useMemo(() => {
    if (!bundleRes?.ok || !bundleRes.bundle) return [];
    return resolveUniverseDetailed(universe, bundleRes.bundle).universe;
  }, [bundleRes, universe]);
  // 当前持仓股数来自 paper.holdings（初始空 = 0 持仓）
  const resolved = useMemo(
    () =>
      resolvedBase.map((i) => ({
        ...i,
        currentShares: Number(paper?.holdings?.[bareOf(i.id)] ?? 0),
      })),
    [resolvedBase, paper?.holdings],
  );

  // 真实 K 线算相关性（浏览器 universe bars 是服务端瘦身后的合成序列，直接用会让 IDM 退化为 1.0）
  const [corr, setCorr] = useState<{
    override: PortfolioCorrelationOverride | null;
    status: 'loading' | 'ready' | 'fallback';
  }>({ override: null, status: 'loading' });
  const corrKey = resolvedBase.map((i) => `${i.id}:${i.lastBarDate ?? ''}`).join(',');
  useEffect(() => {
    let cancelled = false;
    if (resolvedBase.length < 2) {
      setCorr({ override: null, status: 'ready' });
      return;
    }
    setCorr((c) => ({ override: c.override, status: 'loading' }));
    AShareDataService.ensureRealBars(resolvedBase, { limit: 90 })
      .then((withBars) => {
        if (cancelled) return;
        const usable = withBars.filter((i) => !i.syntheticBars);
        if (usable.length < 2) {
          setCorr({ override: null, status: 'fallback' });
          return;
        }
        const r = computeUniverseCorrelationMatrix(usable, IDM_CORRELATION_WINDOW);
        setCorr({
          override: {
            idm: r.carverIDM,
            avgCorrelation: r.averageUniverseCorrelation,
            legCount: usable.length,
            codes: usable.map((i) => i.id).sort(),
          },
          status: 'ready',
        });
      })
      .catch(() => {
        if (!cancelled) setCorr({ override: null, status: 'fallback' });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corrKey]);

  const table = useMemo(() => {
    if (!enabled || !resolved.length) return null;
    if (corr.status === 'loading') return null;
    return buildPaperSignalTable({
      resolvedUniverse: resolved,
      portfolio,
      corrOverride: corr.override,
    });
  }, [enabled, resolved, portfolio, corr]);

  // QDII 折溢价率手动录入（本地草稿；失焦/回车/按钮提交到 paper.qdiiPremiumOverrides）
  const overrides = paper?.qdiiPremiumOverrides ?? {};
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const overridesKey = JSON.stringify(overrides);
  useEffect(() => {
    const next: Record<string, string> = {};
    Object.entries(overrides).forEach(([k, v]) => {
      if (typeof v === 'number' && Number.isFinite(v)) next[k] = String(v);
    });
    setDrafts(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overridesKey]);

  // 实盘参考总资金（动态缩放系数 realTotalCapital / totalCapital；不再硬编码 0.211586）
  const realCap = typeof paper?.realTotalCapital === 'number' && paper.realTotalCapital > 0 ? paper.realTotalCapital : null;
  const [realCapDraft, setRealCapDraft] = useState<string>(realCap !== null ? String(realCap) : '');
  useEffect(() => {
    setRealCapDraft(realCap !== null ? String(realCap) : '');
  }, [realCap]);
  const commitRealTotalCapital = (raw: string) => {
    const t = raw.trim();
    if (t === '') {
      onUpdatePaper?.(portfolio.id, { realTotalCapital: null });
      return;
    }
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return;
    onUpdatePaper?.(portfolio.id, { realTotalCapital: n });
  };

  // 确认模拟成交（二次确认）
  const [confirming, setConfirming] = useState(false);
  const [commitMsg, setCommitMsg] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const doCommitPaper = () => {
    if (!table) return;
    const meta: Record<string, { isETF: boolean; stampDutyExempt: boolean }> = {};
    for (const i of resolved) {
      const bare = bareOf(i.id);
      meta[bare] = { isETF: !!i.isETF, stampDutyExempt: i.stampDutyExempt ?? !!i.isETF };
    }
    const res = commitPaperExecution({ portfolio, rows: table.rows, instrumentMeta: meta, note: '信号表确认成交' });
    setConfirming(false);
    if (!res.ok || !res.paper || !res.record) {
      setCommitMsg({ type: 'error', text: res.error || '模拟成交被拒绝' });
      return;
    }
    onUpdatePaper?.(portfolio.id, {
      holdings: res.paper.holdings,
      cash: res.paper.cash,
      asOf: res.paper.asOf,
      history: res.paper.history,
    });
    setCommitMsg({
      type: 'ok',
      text: `已写入 ${res.executedCount} 笔模拟成交，费用合计 ¥${res.record.totalFee.toFixed(2)}，剩余现金 ¥${res.record.cashAfter.toFixed(2)}，净值 ¥${res.record.navAfter.toFixed(2)}${
        res.skippedBlockedCodes.length ? `；跳过溢价禁买腿：${res.skippedBlockedCodes.join('、')}` : ''
      }`,
    });
  };

  const commitOverride = (bare: string, raw: string) => {
    const next: Record<string, number> = { ...(paper?.qdiiPremiumOverrides ?? {}) };
    const trimmed = raw.trim();
    if (trimmed === '') {
      delete next[bare];
    } else {
      const n = Number(trimmed);
      if (!Number.isFinite(n)) return; // 非法输入不写入
      next[bare] = n;
    }
    onUpdatePaper?.(portfolio.id, { qdiiPremiumOverrides: next });
  };

  if (!enabled || !paper) return null;

  const autoRateOf = (bare: string): number | null => {
    const inst = universe.find((u) => bareOf(u.id) === bare || bareOf(u.code) === bare);
    const v = inst?.premiumDiscountRate;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };

  const qdiiLegs = resolved.filter((i) => i.category === 'qdii_etf');
  const holdingCount = Object.values(paper.holdings ?? {}).filter((n) => Number(n) > 0).length;

  return (
    <div className="p-5 rounded-xl bg-slate-900/90 border border-amber-800/50 flex flex-col gap-4">
      {/* 标题与状态 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold text-white">🧪 模拟观察仓 · 首期试算信号</span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
            {portfolio.name}
          </span>
          {paper.maxLeverage === 0 && (
            <span
              className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-800/80"
              title="paper.maxLeverage = 0 显式绑定（不依赖全局默认 0.20）：纯多头，总仓位上限 100%"
            >
              🔒 已锁定无杠杆 · maxLeverage=0
            </span>
          )}
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
            初始现金 {fmtMoney(paper.initialCash)} · 当前现金 {fmtMoney(paper.cash)} · 持仓 {holdingCount} 只（
            {(paper.holdings && Object.keys(paper.holdings).length) || 0} 条记录）
          </span>
        </div>
        <div className="text-[10px] font-mono text-slate-500">基准日 {paper.asOf}</div>
      </div>

      {/* 实盘参考总资金 → 动态缩放系数（不再硬编码 0.211586） */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-300">
        <span className="text-slate-400">实盘参考总资金（元）</span>
        <input
          type="number"
          step="100"
          min="0"
          value={realCapDraft}
          placeholder="如 211586（留空=不显示参考列）"
          onChange={(e) => setRealCapDraft(e.target.value)}
          onBlur={(e) => commitRealTotalCapital(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRealTotalCapital((e.target as HTMLInputElement).value);
          }}
          className="w-44 px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-[11px] outline-none focus:border-emerald-500"
          title="实盘实际投入资金；参考股数缩放系数 = 实盘参考总资金 / 观察仓总资金"
        />
        <span className="text-slate-500">
          缩放系数 ={' '}
          {table?.scaleFactor != null
            ? `${table.scaleFactor.toFixed(6)}（${(table.scaleFactor * 100).toFixed(2)}%）`
            : '—（未配置实盘参考资金，参考股数列不展示）'}
        </span>
      </div>

      {/* QDII 折溢价率输入 */}
      {qdiiLegs.length > 0 && (
        <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 flex flex-col gap-2">
          <div className="text-[11px] text-slate-300 font-semibold">
            QDII 折溢价率闸门（溢价 &gt; {QDII_PREMIUM_BUY_LIMIT_PCT}% 禁止买入/加仓；卖出不受影响；缺失需人工核对 IOPV）
          </div>
          <div className="flex flex-wrap gap-3">
            {qdiiLegs.map((inst) => {
              const bare = bareOf(inst.id);
              const auto = autoRateOf(bare);
              const manual = typeof overrides[bare] === 'number' ? overrides[bare] : undefined;
              const draft = drafts[bare] ?? '';
              const eff = manual ?? auto;
              const blocked = typeof eff === 'number' && eff > QDII_PREMIUM_BUY_LIMIT_PCT;
              const missing = eff === null || eff === undefined;
              return (
                <div
                  key={bare}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono ${
                    blocked
                      ? 'bg-rose-950/40 border-rose-800/70'
                      : missing
                        ? 'bg-amber-950/40 border-amber-800/70'
                        : 'bg-slate-900 border-slate-700'
                  }`}
                >
                  <span className="text-slate-200 font-semibold">
                    {inst.name}（{bare}）
                  </span>
                  <span className="text-slate-400">
                    自动：
                    {auto !== null ? `${auto >= 0 ? '+' : ''}${auto.toFixed(2)}%` : 'N/A'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    value={draft}
                    placeholder={auto !== null ? `覆盖(自动 ${auto.toFixed(2)})` : '手动录入 %'}
                    onChange={(e) => setDrafts((d) => ({ ...d, [bare]: e.target.value }))}
                    onBlur={(e) => commitOverride(bare, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitOverride(bare, (e.target as HTMLInputElement).value);
                    }}
                    className="w-28 px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-[11px] outline-none focus:border-emerald-500"
                    title="手动录入折溢价率（%，正=溢价、负=折价）；优先于自动快照值；清空则回退自动值"
                  />
                  {manual !== undefined && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrafts((d) => {
                          const n = { ...d };
                          delete n[bare];
                          return n;
                        });
                        commitOverride(bare, '');
                      }}
                      className="text-slate-400 hover:text-white underline"
                      title="清除手动覆盖，回退自动快照值"
                    >
                      清除覆盖
                    </button>
                  )}
                  <span
                    className={`px-1.5 py-0.5 rounded font-bold ${
                      blocked
                        ? 'bg-rose-900 text-rose-200'
                        : missing
                          ? 'bg-amber-900 text-amber-200'
                          : 'bg-emerald-950 text-emerald-300'
                    }`}
                  >
                    {eff === null || eff === undefined
                      ? 'N/A（缺失）'
                      : blocked
                        ? `+${eff.toFixed(2)}% 溢价超限禁买`
                        : `${eff >= 0 ? '+' : ''}${eff.toFixed(2)}% ${eff > 0 ? '溢价' : eff < 0 ? '折价' : '平价'}`}
                  </span>
                  {manual !== undefined && <span className="text-[10px] text-indigo-300">手动值生效</span>}
                </div>
              );
            })}
          </div>
          <div className="text-[10px] text-slate-500">
            自动值来自腾讯快照 IOPV（无有效 IOPV 时显式 N/A，绝不当 0%）；上方输入框可手动覆盖并随组合持久化（qdiiPremiumOverrides）。
          </div>
        </div>
      )}

      {/* 信号表 */}
      {corr.status === 'loading' && (
        <div className="text-[11px] text-slate-400 font-mono">正在用真实 K 线计算 60 日相关性与 IDM…</div>
      )}
      {corr.status === 'fallback' && (
        <div className="text-[11px] text-amber-300 font-mono">
          ⚠️ 真实 K 线相关性不可用，IDM 退化为 1.00（目标股数可能系统性偏小，请勿据此下单）
        </div>
      )}
      {table && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono border-collapse">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="text-left py-1.5 pr-2">代码</th>
                  <th className="text-left py-1.5 pr-2">名称</th>
                  <th className="text-right py-1.5 pr-2">现价</th>
                  <th className="text-right py-1.5 pr-2">滚动波动率</th>
                  <th className="text-right py-1.5 pr-2">forecast</th>
                  <th className="text-right py-1.5 pr-2">纯多头倍数</th>
                  <th className="text-right py-1.5 pr-2">目标股数</th>
                  <th className="text-right py-1.5 pr-2">目标市值</th>
                  <th className="text-left py-1.5 pr-2">QDII 溢价状态/警告</th>
                  <th className="text-left py-1.5 pr-2">建议</th>
                  <th className="text-right py-1.5">
                    参考股数{table?.scaleFactor != null ? ` ×${table.scaleFactor.toFixed(6)}` : '（未设实盘资金）'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r) => {
                  const warning = r.gate.warning;
                  return (
                    <tr key={r.id} className="border-b border-slate-800/60 align-top">
                      <td className="py-1.5 pr-2 text-slate-300">{bareOf(r.code)}</td>
                      <td className="py-1.5 pr-2 text-slate-100">
                        {r.name}
                        {r.category === 'qdii_etf' && (
                          <span className="ml-1 text-[9px] px-1 py-0.2 rounded bg-indigo-950 text-indigo-300">QDII</span>
                        )}
                      </td>
                      <td className="text-right py-1.5 pr-2 text-slate-200">{r.price.toFixed(3)}</td>
                      <td className="text-right py-1.5 pr-2 text-slate-200">{(r.annualizedVol * 100).toFixed(1)}%</td>
                      <td
                        className={`text-right py-1.5 pr-2 font-bold ${
                          r.forecast > 0 ? 'text-rose-400' : r.forecast < 0 ? 'text-emerald-400' : 'text-slate-300'
                        }`}
                      >
                        {r.forecast > 0 ? '+' : ''}
                        {r.forecast.toFixed(1)}
                      </td>
                      <td className="text-right py-1.5 pr-2 text-slate-200">{r.longOnlyMultiplier.toFixed(2)}x</td>
                      <td className="text-right py-1.5 pr-2 text-slate-200">{r.targetShares.toLocaleString('zh-CN')}</td>
                      <td className="text-right py-1.5 pr-2 text-slate-200">{fmtMoney(r.targetCapital)}</td>
                      <td className="py-1.5 pr-2">
                        {!r.gate.applicable ? (
                          <span className="text-slate-600">—</span>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <span
                              className={
                                r.gate.level === 'blocked'
                                  ? 'text-rose-300 font-bold'
                                  : r.gate.level === 'warn_missing'
                                    ? 'text-amber-300 font-bold'
                                    : 'text-emerald-300'
                              }
                            >
                              {r.gate.label}
                              {r.gate.source === 'manual' && ' · 手动'}
                            </span>
                            {warning && (
                              <span
                                className={`text-[10px] ${
                                  r.gate.level === 'blocked' ? 'text-rose-300' : 'text-amber-300'
                                }`}
                              >
                                ⚠️ {warning}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={
                              r.action === 'BUY'
                                ? 'text-rose-300 font-bold'
                                : r.action === 'SELL'
                                  ? 'text-emerald-300 font-bold'
                                  : 'text-slate-300'
                            }
                          >
                            {r.blockedByPremium ? 'HOLD（溢价超限禁买）' : r.action}
                            {r.recommendedShares > 0 && ` ${r.recommendedShares.toLocaleString('zh-CN')}股`}
                          </span>
                          {r.notes.map((n, i) => (
                            <span key={i} className="text-[10px] text-slate-500">
                              {n}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="text-right py-1.5 text-slate-300">
                        {r.blockedByPremium ? (
                          <span
                            className="text-rose-300 font-bold"
                            title="该腿溢价超限禁买：执行口径参考股数 = 0，禁止据此下单；括号内为模型缩放值，仅作对照"
                          >
                            0
                            <span className="ml-1 text-[10px] font-normal text-rose-300/70">
                              （模型{' '}
                              {r.modelScaledRefShares !== null
                                ? r.modelScaledRefShares.toLocaleString('zh-CN')
                                : '—'}
                              ）
                            </span>
                          </span>
                        ) : r.scaledRefShares === null ? (
                          <span className="text-slate-600">—</span>
                        ) : (
                          r.scaledRefShares.toLocaleString('zh-CN')
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 资金闭环核对 */}
          <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 text-[11px] font-mono flex flex-wrap gap-x-5 gap-y-1.5 text-slate-300">
            <span>总资金 <b className="text-white">{fmtMoney(table.totalCapital)}</b></span>
            <span>
              模型目标市值合计 <b className="text-slate-100">{fmtMoney(table.modelTargetValue)}</b>
            </span>
            {table.blockedTargetValue > 0 && (
              <span className="text-rose-300">
                溢价超限禁买冻结 <b>{fmtMoney(table.blockedTargetValue)}</b>
              </span>
            )}
            <span>
              执行口径目标市值 <b className="text-slate-100">{fmtMoney(table.effectiveTargetValue)}</b>
            </span>
            <span>
              预计剩余现金（费前） <b className="text-indigo-300">{fmtMoney(table.remainingCash)}</b>
            </span>
            <span className="text-slate-400">
              预估手续费合计（不含禁买腿）<b className="text-slate-200">{fmtMoney(table.totalEstimatedFee)}</b>
            </span>
            <span
              className={Math.abs(table.closureDiff) < 0.01 ? 'text-emerald-300' : 'text-rose-300'}
            >
              资金闭环（费前）：{fmtMoney(table.effectiveTargetValue)} + {fmtMoney(table.remainingCash)} ={' '}
              {fmtMoney(table.effectiveTargetValue + table.remainingCash)}（差额 {table.closureDiff.toFixed(2)}）
              {Math.abs(table.closureDiff) < 0.01 ? ' ✅' : ' ❌'}
            </span>
            <span className="text-slate-500">
              IDM {table.idm.toFixed(2)} · 平均ρ {table.usedCorrOverride ? table.avgCorrelation.toFixed(3) : 'N/A'} ·
              maxLeverage={table.maxLeverage} · 目标仓位 {((table.modelTargetValue / table.totalCapital) * 100).toFixed(1)}%
              {table.cashFeasibilityAdjusted && ' · 已触发引擎现金可行性约束'}
            </span>
          </div>
          {/* 最小记账闭环：确认模拟成交（二次确认） */}
          <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 flex flex-col gap-2">
            {!confirming ? (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setConfirming(true);
                    setCommitMsg(null);
                  }}
                  disabled={(() => {
                    const n = table.rows.filter(
                      (r) => !r.blockedByPremium && (r.action === 'BUY' || r.action === 'SELL') && r.recommendedShares > 0,
                    ).length;
                    return n === 0;
                  })()}
                  className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold"
                  title="按当前信号表建议（自动跳过溢价禁买腿）与真实费率写入模拟仓 holdings/cash，并追加一条 history；不写实盘台账"
                >
                  确认模拟成交
                </button>
                <span className="text-[10px] text-slate-500">
                  将执行{' '}
                  {table.rows.filter(
                    (r) => !r.blockedByPremium && (r.action === 'BUY' || r.action === 'SELL') && r.recommendedShares > 0,
                  ).length}{' '}
                  笔（跳过禁买{' '}
                  {table.rows.filter((r) => r.blockedByPremium).length} 只）· 按现价与真实费率记账
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
                <span className="text-amber-300">
                  二次确认：将按当前现价执行{' '}
                  {table.rows.filter(
                    (r) => !r.blockedByPremium && (r.action === 'BUY' || r.action === 'SELL') && r.recommendedShares > 0,
                  ).length}{' '}
                  笔（跳过溢价禁买 {table.rows.filter((r) => r.blockedByPremium).length} 只），写入 holdings / cash / history？
                </span>
                <button
                  type="button"
                  onClick={doCommitPaper}
                  className="px-3 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold"
                >
                  确认成交
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="px-3 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300"
                >
                  取消
                </button>
              </div>
            )}
            {commitMsg && (
              <div
                className={`text-[11px] font-mono ${
                  commitMsg.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {commitMsg.type === 'ok' ? '✅ ' : '❌ '}
                {commitMsg.text}
              </div>
            )}
            {(paper.history ?? []).length > 0 && (
              <div className="flex flex-col gap-1 pt-1 border-t border-slate-800">
                <div className="text-[11px] text-slate-300 font-semibold">
                  最近成交历史（最近 5 条，共 {(paper.history ?? []).length} 条）
                </div>
                {(paper.history ?? [])
                  .slice(-5)
                  .reverse()
                  .map((h, idx) => (
                    <div
                      key={`${h.date}-${(paper.history ?? []).length - idx}`}
                      className="text-[10px] font-mono text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5"
                    >
                      <span className="text-slate-300">{h.date}</span>
                      <span>{h.trades.length} 笔</span>
                      <span>费用 ¥{h.totalFee.toFixed(2)}</span>
                      <span>现金后 ¥{h.cashAfter.toFixed(2)}</span>
                      <span>净值后 ¥{h.navAfter.toFixed(2)}</span>
                      {h.note && <span className="text-slate-500">{h.note}</span>}
                      <span className="text-slate-500">
                        {h.trades
                          .map((t) => `${t.action} ${t.code} ${t.shares}股@${t.price}`)
                          .join(' / ')}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div className="text-[10px] text-slate-500 leading-relaxed">
            参考股数 = 目标股数 × 动态缩放系数（实盘参考总资金 / 观察仓总资金）后 100 股向下取整（仅作展示，不影响 100 万模拟仓执行）；
            被溢价闸门禁买的腿显示「0（模型 …）」，执行参考以 0 为准，括号内模型值仅供对照。
            闭环条为「费前」口径（未扣预估手续费，费用另列）。实盘费率：ETF 万0.5（单笔最低 0.30 元）、
            股票 万0.691（单笔最低 5 元）+ 卖出印花税 0.05%（ETF 免征）。
            参数：DEFAULT_CARVER_SETTINGS（targetAnnualVol 18%、单腿上限 25%、债券上限 20%、maxIDM 1.80、缓冲带 12%）+
            组合显式 maxLeverage={table.maxLeverage}（无杠杆）。本表为观察仓试算，不写实盘台账。
          </div>
        </>
      )}
    </div>
  );
};
