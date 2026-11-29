import React from 'react';
import type { SavedList } from '../../types';
import { emptyNameControls, nameControlErrors, type NameControls } from '../../utils/nameControls';

const field = 'w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs';
export const ShippingNameControls: React.FC<{ value?: NameControls; onChange: (value: NameControls) => void; lists: readonly SavedList[]; quantity: number; creation?: boolean }> = ({ value, onChange, lists, quantity, creation }) => {
  const controls = value ?? emptyNameControls();
  return <div className="space-y-3">
    <p className="text-xs text-slate-500">{creation ? 'Keep preserves the original component from each saved address or reference name. Without an original, it stays unfinished. Generate applies only to the component you select.' : 'Keep preserves each selected profile’s existing component.'} Lists assign one line per profile in {creation ? 'Preview row' : 'current library row'} order. Only the first {quantity} entries are used. Lists never wrap; blank lines keep their position. Review and correct individual names before saving.</p>
    <div className="grid gap-3 sm:grid-cols-2">{(['firstName', 'lastName'] as const).map(key => {
      const c = controls[key], label = `Shipping ${key === 'firstName' ? 'first' : 'last'} name`;
      const patch = (change: Partial<typeof c>) => onChange({ ...controls, [key]: { ...c, ...change } });
      return <div key={key} className="space-y-2">
        <label className="block space-y-1 text-xs">{creation ? (key === 'firstName' ? 'First name' : 'Last name') : label}<select aria-label={`${label} action`} className={field} value={c.mode} onChange={e => patch({ mode: e.target.value as typeof c.mode })}><option value="keep">{creation ? 'Keep existing' : 'Keep existing value'}</option>{creation && <option value="generate">Generate</option>}<option value="set">Set specific value</option><option value="list">{creation ? 'Use my list' : 'Use supplied list'}</option></select></label>
        {c.mode === 'set' && <input aria-label={`${label} value`} className={field} value={c.value} onChange={e => patch({ value: e.target.value })} />}
        {c.mode === 'list' && <>
          <select aria-label={`Load ${label.toLowerCase()} list`} className={field} value="" onChange={e => { const list = lists.find(l => l.id === e.target.value); if (list) patch({ list: list.items.join('\n') }); }}><option value="">Load a saved name list</option>{lists.filter(l => l.type === 'name').map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <textarea aria-label={`${label} list`} rows={4} className={field} value={c.list} onChange={e => patch({ list: e.target.value })} />
          <p className="text-[11px] text-slate-500">Each line is this component; full names are not split.</p>
        </>}
      </div>;
    })}</div>
    {nameControlErrors(controls, quantity).map(message => <p key={message} className="text-xs text-red-600 dark:text-red-400">{message} {message.includes('never repeated') ? 'Add enough entries before review.' : 'Correct it here or in review; unfinished values require Incomplete.'}</p>)}
  </div>;
};
