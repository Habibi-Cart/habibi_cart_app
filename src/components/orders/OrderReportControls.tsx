import React from 'react';
import type { OrderMoney } from '../../types/orders';
import { presetRange, validRange, type DatePreset, type ReportRange } from '../../utils/order-reporting';
export const reportButton = 'rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800';
export const reportInput = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900';
export const reportMoney = (value?: OrderMoney) => value?.currency ? new Intl.NumberFormat(undefined, { style: 'currency', currency: value.currency }).format(value.cents / 100) : 'Amount unavailable';
export const moneyList = (values: OrderMoney[]) => values.length ? values.map(reportMoney).join(' · ') : 'No known amounts';
export function DateFilters({ value, onChange, compact = false, icon, labels }: {
  value: ReportRange; onChange: (next: ReportRange) => void; compact?: boolean; icon?: React.ReactNode;
  labels?: { period: string; from: string; to: string };
}) {
  const field = compact ? 'ord-field' : reportInput;
  const showDates = compact ? value.preset === 'day' || value.preset === 'custom' : value.preset !== 'all';
  return <div className={compact ? 'ord-dates' : 'mb-4'}><div className="flex flex-wrap items-center gap-2"><label className={compact ? 'ord-date-select' : 'text-xs'}>{icon}{!compact && 'Dates '}<select aria-label={labels?.period ?? 'Report date range'} className={field} value={value.preset} onChange={e => {
    const preset = e.target.value as DatePreset;
    onChange(preset === 'custom' ? { ...value, preset } : preset === 'day' ? { ...value, preset, to: value.from } : presetRange(preset));
  }}>{[['all', 'All saved history'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['day', 'Choose a day'], ['last7', 'Last 7 days'], ['last14', 'Last 14 days'], ['last30', 'Last 30 days'], ['month', 'This month'], ['custom', 'Custom range']].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    {showDates && <><label className="text-xs">{value.preset === 'day' ? 'Day' : 'From'} <input type="date" aria-label={labels?.from ?? 'Report start date'} className={field} value={value.from} onChange={e => onChange({ preset: value.preset === 'day' ? 'day' : 'custom', from: e.target.value, to: value.preset === 'day' ? e.target.value : value.to })}/></label>{value.preset !== 'day' && <label className="text-xs">To <input type="date" aria-label={labels?.to ?? 'Report end date'} className={field} value={value.to} onChange={e => onChange({ ...value, preset: 'custom', to: e.target.value })}/></label>}</>}
    </div>{!compact && <p className="mt-2 text-xs text-slate-500">Dates use your local time ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>}{!validRange(value) && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">Choose valid dates with the start on or before the end.</p>}</div>;
}
