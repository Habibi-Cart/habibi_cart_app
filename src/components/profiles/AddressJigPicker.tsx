import {AddressJigSettings as AddressPatternSettings} from './AddressJigSettings';
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { SavedAddress } from '../../types';
import { MAX_JIGS_PER_ADDRESS, savedAddressProblems, type AddressJigPlan, type AddressJigSettings } from '../../utils/addressJigBatch';
import { MAX_ADDRESS_JIG_PROFILES } from '../../utils/generationLimits';
import { formatPhoneInput } from '../../utils/phoneNumbers';

const field = 'rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';

/** First step of jigging saved addresses: which addresses, how many jigs each, and what each one can still give. */
export function AddressJigPicker({ savedAddresses, settings, plan, onChange }: { savedAddresses: SavedAddress[]; settings: AddressJigSettings; plan: AddressJigPlan; onChange: (next: AddressJigSettings) => void }) {
  const [query, setQuery] = useState('');
  const selected = new Set(settings.addresses.map(a => a.id));
  const problems = useMemo(() => new Map(savedAddresses.map(a => [a.id, savedAddressProblems(a)])), [savedAddresses]);
  const planned = new Map(plan.addresses.map(row => [row.address.id, row]));
  const q = query.trim().toLowerCase();
  const shown = savedAddresses.filter(a => !q || [a.label, a.address1, a.address2, a.city, a.state, a.zip, a.firstName, a.lastName].some(v => v?.toLowerCase().includes(q)));
  const usable = shown.filter(a => !problems.get(a.id)?.length);
  const allShown = usable.length > 0 && usable.every(a => selected.has(a.id));
  // Keep the Saved Library order so profiles come out in the same order as the list.
  const select = (ids: Set<string>) => onChange({ ...settings, addresses: savedAddresses.filter(a => ids.has(a.id)) });
  const toggle = (id: string) => { const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); select(next); };
  const toggleShown = () => { const next = new Set(selected); for (const a of usable) { if (allShown) next.delete(a.id); else next.add(a.id); } select(next); };
  const short = plan.addresses.filter(row => !row.problems.length && row.planned < settings.perAddress);
  const advanced = plan.addresses.reduce((n, row) => n + row.advanced, 0);
  const reusedAddresses = plan.addresses.filter(row => (row.reused ?? 0) > 0);
  const diagnostics = [...new Set(plan.addresses.flatMap(row => row.diagnostics || []))];
  const withoutPhone = settings.addresses.filter(a => !a.phone.trim()).length;

  if (!savedAddresses.length) return <p className="rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">No saved addresses yet. Add them in Saved Library (Add Address → Multiple addresses lets you paste many at once), then come back here.</p>;

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[200px] flex-1">
        <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input aria-label="Search saved addresses" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search label, street, city or name" className={`${field} w-full pl-8 text-xs`} />
      </div>
      <button type="button" disabled={!usable.length} onClick={toggleShown} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800">{allShown ? 'Clear shown' : `Select ${q ? 'shown' : 'all'} (${usable.length})`}</button>
      <span className="text-xs text-slate-500 dark:text-slate-400">{selected.size} of {savedAddresses.length} selected</span>
    </div>

    <div role="group" aria-label="Saved addresses to jig" className="max-h-72 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-700">
      {shown.length ? shown.map(a => {
        const issue = problems.get(a.id)?.[0];
        const row = planned.get(a.id);
        return <label key={a.id} className={`flex items-start gap-3 rounded-lg p-2 text-xs ${issue ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
          <input type="checkbox" className="mt-0.5" aria-label={`Jig ${a.label}`} disabled={!!issue} checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">{a.label}</span>
            <span className="block truncate text-slate-500 dark:text-slate-400">{[a.address1, a.address2].filter(Boolean).join(', ')}, {a.city}, {a.state} {a.zip}</span>
            {(a.firstName || a.lastName || a.phone) && <span className="block truncate text-slate-400 dark:text-slate-500">{[`${a.firstName || ''} ${a.lastName || ''}`.trim(), a.phone && formatPhoneInput(a.phone, a.country || 'US')].filter(Boolean).join(' · ')}</span>}
          </span>
          {issue ? <span className="max-w-[45%] shrink-0 text-right text-[11px] text-red-600 dark:text-red-400">Can't jig: {issue}</span>
            : row ? <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${row.planned < settings.perAddress || row.reused ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'}`}>
              {row.planned < settings.perAddress ? `Only ${row.planned} prepared` : `${row.planned} jig${row.planned === 1 ? '' : 's'}`}{row.reused ? ` · ${row.reused} reused` : ''}{row.advanced ? ` · ${row.advanced} advanced` : ''}
            </span> : null}
        </label>;
      }) : <p className="p-4 text-center text-xs text-slate-400">No saved addresses match.</p>}
    </div>

    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block space-y-1 text-xs font-medium">Jigs per address (1–{MAX_JIGS_PER_ADDRESS})
        <input aria-label="Jigs per address" className={`${field} w-full`} type="number" min="1" max={MAX_JIGS_PER_ADDRESS} value={Number.isNaN(settings.perAddress) ? '' : settings.perAddress} onChange={e => onChange({ ...settings, perAddress: e.target.value === '' ? NaN : Number(e.target.value) })} />
      </label>
      <div role="radiogroup" aria-label="Phone number on each profile" className="space-y-1.5 text-xs">
        <span className="font-medium">Phone number on each profile</span>
        <label className="flex items-center gap-2"><input type="radio" name="jig-phone" checked={settings.phone === 'keep'} onChange={() => onChange({ ...settings, phone: 'keep' })} />The address's saved phone</label>
        <label className="flex items-center gap-2"><input type="radio" name="jig-phone" checked={settings.phone === 'jig'} onChange={() => onChange({ ...settings, phone: 'jig' })} />Same area code, other 7 digits jigged</label>
        {withoutPhone > 0 && <p className="text-[11px] text-slate-500 dark:text-slate-400">{withoutPhone} selected address{withoutPhone === 1 ? ' has' : 'es have'} no phone; each gets a fictional number in its state's area code.</p>}
      </div>
    </div>

    <label className="flex items-start gap-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">
      <input type="checkbox" className="mt-0.5" checked={settings.allowAdvanced} onChange={e => onChange({ ...settings, allowAdvanced: e.target.checked })} />
      <span><span className="font-medium">Allow Advanced hypothetical house details.</span><span className="block text-slate-500 dark:text-slate-400">Adds unverified floor, level, building, suite and room details to houses without supplied secondary information. Apartments always retain their actual unit. Saved per-address restrictions remain in effect.</span></span>
    </label>

    {settings.allowAdvanced&&<AddressPatternSettings secondaryOnly value={settings.secondaryOptions??{}} onChange={secondaryOptions=>onChange({...settings,secondaryOptions})}/>}
    <div role="status" className={`rounded-xl p-3 text-xs ${plan.requested > MAX_ADDRESS_JIG_PROFILES ? 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300' : 'bg-indigo-50 text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200'}`}>
      <p className="text-sm font-semibold">{settings.addresses.length} address{settings.addresses.length === 1 ? '' : 'es'} × {Number.isNaN(settings.perAddress) ? '—' : settings.perAddress} jigs = {plan.requested} requested profile{plan.requested === 1 ? '' : 's'}</p>
      <dl aria-label="Saved address formatting capacity" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Requested',plan.requested],['Distinct representations',plan.distinct??0],['Can generate',plan.total],['Reused representations',plan.reused??0]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
      <p className="mt-2">Available formats are counted across all selected addresses. Each address must supply its own {Number.isNaN(settings.perAddress) ? 'requested' : settings.perAddress} profiles, so one address can need reuse while another still has extra formats.</p>
      {reusedAddresses.length > 0 && <p className="mt-1 font-medium">{plan.reused} profile slots reuse a format across {reusedAddresses.length} address{reusedAddresses.length === 1 ? '' : 'es'}. Check the per-address counts below.</p>}
      {!!plan.addresses.length && <details className="mt-2"><summary className="cursor-pointer font-medium">Per-address formatting counts</summary><div className="mt-2 overflow-x-auto"><table className="w-full text-left text-[11px]"><thead><tr><th className="py-1 pr-3">Address</th><th className="px-2">Available formats</th><th className="px-2">Prepared</th><th className="px-2">Reused</th></tr></thead><tbody>{plan.addresses.map(row => <tr key={row.address.id}><td className="py-1 pr-3">{row.address.label}</td><td className="px-2">{row.distinct ?? 0}</td><td className="px-2">{row.planned}/{settings.perAddress}</td><td className="px-2">{row.reused ?? 0}</td></tr>)}</tbody></table></div></details>}
      {short.length > 0 && <p className="mt-1">{short.length} address{short.length === 1 ? ' has' : 'es have'} unresolved generation problems; {plan.requested - plan.total} requested profiles could not be prepared{settings.allowAdvanced ? '' : '. Reduce the request or supply another actual address'}.</p>}
      {!!diagnostics.length && <details className="mt-2"><summary className="cursor-pointer">Generation details ({diagnostics.length})</summary>{diagnostics.map(message => <p key={message} className="mt-1">{message}</p>)}</details>}
      <p className="mt-2">Hypothetical house details are not confirmed delivery locations.</p>
      {advanced > 0 && <p className="mt-1">{advanced} advanced jig{advanced === 1 ? '' : 's'} included; they are marked Advanced · Unverified in review.</p>}
      {plan.requested > MAX_ADDRESS_JIG_PROFILES && <p className="mt-1 font-medium">Up to {MAX_ADDRESS_JIG_PROFILES} profiles can be created at a time.</p>}
    </div>
  </div>;
}
