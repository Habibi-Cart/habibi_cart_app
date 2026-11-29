import React, { useState } from 'react';
import { pageWindow } from '../../utils/pagination';

export function useCollectionPage(total: number, resetKey: unknown) {
  const [position, setPosition] = useState({ key: resetKey, page: 0 });
  const window = pageWindow(total, position.key === resetKey ? position.page : 0);
  return { ...window, setPage: (page: number) => setPosition({ key: resetKey, page: pageWindow(total, page).page }) };
}

export const CollectionPagination: React.FC<ReturnType<typeof useCollectionPage> & { label: string }> = ({ page, pages, start, end, total, setPage, label }) => pages < 2 ? null : (
  <nav aria-label={`${label} pages`} className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
    <span>{start + 1}–{end} of {total} {label}. All records remain available.</span>
    <div className="flex items-center gap-2">
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)} className="rounded border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700">Previous {label}</button>
      <label>Page <select aria-label={`${label} page`} className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900" value={page} onChange={e => setPage(Number(e.target.value))}>{Array.from({ length: pages }, (_, index) => <option key={index} value={index}>{index + 1} of {pages}</option>)}</select></label>
      <button type="button" disabled={page === pages - 1} onClick={() => setPage(page + 1)} className="rounded border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700">Next {label}</button>
    </div>
  </nav>
);
