import React from 'react';
import { InstrumentBundle } from '../types/ashare';

interface BundleSelectorProps {
  bundles: InstrumentBundle[];
  activeId: string;
  onSelect: (id: string) => void;
}

export const BundleSelector: React.FC<BundleSelectorProps> = ({ bundles, activeId, onSelect }) => {
  return (
    <label className="flex shrink-0 items-center gap-2 text-xs text-slate-400">
      {/* 2026-12-08：这 4 个汉字原本只有 47px 可用宽度（差 1-3px 装不下），中文可任意断行
          → 渲染成「测试 / 组合」两行。加 nowrap 锁住单行，shrink-0 防止被右侧描述挤压。 */}
      <span className="shrink-0 whitespace-nowrap font-semibold text-slate-300">测试组合</span>
      <select
        value={activeId}
        onChange={(e) => onSelect(e.target.value)}
        className="max-w-[300px] truncate bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
      >
        {bundles.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}（{b.items.length} 标的）
          </option>
        ))}
      </select>
    </label>
  );
};
