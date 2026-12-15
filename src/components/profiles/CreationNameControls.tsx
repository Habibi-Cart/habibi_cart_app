import { useMemo } from 'react';
import type { SavedAddress, SavedList } from '../../types';
import { firstNameCandidates, surnameCandidates } from '../../data/nameVariations';
import { emptyNameControls, type NameComponentControl } from '../../utils/nameControls';
import {
  componentNameOptions,
  componentNameSummary,
  effectiveNameControl,
  nameKeys,
  nameMethod,
  namePartLabel,
  nameReference,
  savedAddressNameLabel,
  updateAddressNameOverride,
  type CreationNamePlan,
  type CreationNameSettings,
  type NameKey
} from '../../utils/creationNameSettings';

const field = 'w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs';
const button = 'rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700';

type QuickChoice = 'inherit' | 'keep' | 'smart' | 'random' | 'set' | 'list';

function quickChoiceOf(c: NameComponentControl, method: 'smart' | 'random', inherited: boolean): QuickChoice {
  if (inherited) return 'inherit';
  if (c.mode === 'generate') return method === 'smart' ? 'smart' : 'random';
  return c.mode;
}

export function CreationNameControls({
  names,
  onChange,
  addresses,
  lists,
  quantity,
  plan,
  scope,
  onScope,
  addressId,
  onAddress
}: {
  names: CreationNameSettings;
  onChange: (names: CreationNameSettings) => void;
  addresses?: readonly SavedAddress[];
  lists: readonly SavedList[];
  quantity: number;
  plan: CreationNamePlan | undefined;
  scope: 'all' | 'address';
  onScope: (scope: 'all' | 'address') => void;
  addressId: string;
  onAddress: (id: string) => void;
}) {
  const current = addresses?.find(a => a.id === addressId) ?? addresses?.[0];
  const local = !!addresses && scope === 'address' && !!current;
  const override = local ? names.addressOverrides?.[current.id] : undefined;
  const overrideCount = addresses?.filter(a => Object.keys(names.addressOverrides?.[a.id] ?? {}).length).length ?? 0;

  const patch = (key: NameKey, next: NameComponentControl | undefined) => {
    if (local) onChange(updateAddressNameOverride(names, current.id, key, next));
    else if (next)
      onChange({
        ...names,
        components: { ...(names.components ?? emptyNameControls()), [key]: next },
        ...(next.reference !== undefined ? { [key]: next.reference } : {}),
        ...(key === 'firstName'
          ? {
              ...(next.gender ? { gender: next.gender } : {}),
              ...(next.sameInitial !== undefined ? { sameInitial: next.sameInitial } : {})
            }
          : {})
      });
  };

  const labels = useMemo(() => {
    const items = addresses?.map(a => ({ id: a.id, text: savedAddressNameLabel(a), custom: !!Object.keys(names.addressOverrides?.[a.id] ?? {}).length })) ?? [];
    const counts = new Map<string, number>();
    for (const a of items) counts.set(a.text, (counts.get(a.text) || 0) + 1);
    return items.map(a => ({ ...a, text: a.text + ((counts.get(a.text) || 0) > 1 ? ` (${a.id.slice(-6)})` : '') }));
  }, [addresses, names.addressOverrides]);

  const shortAddresses = plan?.addresses.filter(a => a.available < a.requested) ?? [];

  return (
    <section aria-label="Shipping name settings" className="space-y-4">
      {addresses && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="Name editing mode" className="inline-flex rounded-xl border border-slate-200 bg-slate-100/70 p-1 dark:border-slate-700 dark:bg-slate-800/70">
            {([
              ['all', 'All Profiles'],
              ['address', 'By Address']
            ] as const).map(([value, label]) => (
              <button
                type="button"
                key={value}
                aria-pressed={scope === value}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${scope === value ? 'bg-white text-indigo-600 shadow-2xs dark:bg-slate-900 dark:text-indigo-400' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}
                onClick={() => onScope(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {!local && overrideCount > 0 && <span className="text-[11px] text-slate-500">{overrideCount} address{overrideCount === 1 ? '' : 'es'} customized</span>}
        </div>
      )}

      {local && (
        <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <label className="block space-y-1 text-xs font-medium">
            Saved address
            <select aria-label="Name settings address" className={field} value={current.id} onChange={e => onAddress(e.target.value)}>
              {labels.map(a => (
                <option key={a.id} value={a.id}>
                  {a.text} · {a.custom ? 'Custom' : 'Uses All Profiles'}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              Saved resident name: <strong>{[current.firstName, current.lastName].filter(Boolean).join(' ') || 'Missing name'}</strong>
            </span>
            {override && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  const addressOverrides = { ...names.addressOverrides };
                  delete addressOverrides[current.id];
                  onChange({ ...names, addressOverrides });
                }}
              >
                Reset to All Profiles
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {nameKeys.map(key => {
          const c = effectiveNameControl(names, key, local ? current.id : undefined);
          const part = namePartLabel(key);
          const inherited = local && !override?.[key];
          const method = nameMethod(names, c);
          const quick = quickChoiceOf(c, method, inherited);
          const options = componentNameOptions(names, key, local ? current : addresses?.[0]);
          const source = local ? nameReference(names, key, current) : addresses?.[0] ? nameReference(names, key, addresses[0]) : names[key];
          const pool = key === 'firstName' ? firstNameCandidates(options) : surnameCandidates(options);
          const change = (values: Partial<NameComponentControl>) => patch(key, { ...c, ...values });

          const pickQuick = (choice: QuickChoice) => {
            if (choice === 'inherit') {
              patch(key, undefined);
              return;
            }
            if (choice === 'smart') {
              patch(key, { ...c, ...(inherited ? { reference: '' } : {}), mode: 'generate', generationMethod: 'smart', ...(key === 'firstName' ? { sameInitial: true } : {}) });
              return;
            }
            if (choice === 'random') {
              patch(key, { ...c, ...(inherited ? { reference: '' } : {}), mode: 'generate', generationMethod: 'random' });
              return;
            }
            patch(key, { ...c, ...(inherited ? { reference: '' } : {}), mode: choice });
          };

          return (
            <fieldset key={key} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
              <legend className="px-1 text-xs font-semibold">{key === 'firstName' ? 'First Name' : 'Last Name'}</legend>
              <label className="block space-y-1 text-xs font-medium">
                How to fill {part} name
                <select aria-label={`Shipping ${part} name action`} className={field} value={quick} onChange={e => pickQuick(e.target.value as QuickChoice)}>
                  {local && <option value="inherit">Use All Profiles setting ({componentNameSummary(names, key)})</option>}
                  <option value="keep">Keep saved {part} name</option>
                  <option value="smart">Smart Name Variation</option>
                  <option value="random">Random</option>
                  <option value="set">Set one fixed {part} name</option>
                  <option value="list">Use a custom list</option>
                </select>
              </label>

              {inherited ? (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Using <strong>{componentNameSummary(names, key, current.id)}</strong> from All Profiles.
                </p>
              ) : (
                <>
                  {c.mode === 'keep' && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {addresses
                        ? `Keeps each address’s saved ${part} name${local && current[key] ? ` ("${current[key]}")` : ''}.`
                        : `Keeps ${names[key].trim() ? `"${names[key].trim()}"` : 'the entered name (currently blank)'}.`}
                    </p>
                  )}

                  {c.mode === 'set' && (
                    <label className="block space-y-1 text-xs">
                      Fixed {part} name
                      <input aria-label={`Shipping ${part} name value`} className={field} value={c.value} placeholder={key === 'firstName' ? 'e.g. Daniel' : 'e.g. Hatab'} onChange={e => change({ value: e.target.value })} />
                    </label>
                  )}

                  {c.mode === 'list' && (
                    <div className="space-y-2">
                      {lists.some(l => l.type === 'name') && (
                        <label className="block space-y-1 text-xs">
                          Load saved name list
                          <select
                            aria-label={`Load shipping ${part} name list`}
                            className={field}
                            value=""
                            onChange={e => {
                              const list = lists.find(l => l.id === e.target.value);
                              if (list) change({ list: list.items.join('\n') });
                            }}
                          >
                            <option value="">Choose a saved list…</option>
                            {lists.filter(l => l.type === 'name').map(l => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="block space-y-1 text-xs">
                        One {part} name per line
                        <textarea aria-label={`Shipping ${part} name list`} rows={4} className={field} value={c.list} onChange={e => change({ list: e.target.value })} />
                      </label>
                    </div>
                  )}

                  {c.mode === 'generate' && method === 'random' && (
                    <div className="space-y-2">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Picks randomly from the full A–Z {part}-name pool ({pool.length}+ choices).</p>
                      {key === 'firstName' && (
                        <label className="block space-y-1 text-xs">
                          Gender pool
                          <select aria-label="Gender preference" className={field} value={c.gender ?? names.gender} onChange={e => change({ gender: e.target.value as typeof names.gender })}>
                            <option value="mixed">Mixed (All)</option>
                            <option value="masculine">Male</option>
                            <option value="feminine">Female</option>
                          </select>
                        </label>
                      )}
                    </div>
                  )}

                  {c.mode === 'generate' && method === 'smart' && (
                    <section aria-label={`${key === 'firstName' ? 'First' : 'Last'} name generation controls`} className="space-y-2.5">
                      <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                        {key === 'firstName'
                          ? 'Automatically mixes familiar nicknames and same-first-letter names from a large pool (e.g. Daniel → Dan, Danny, David, Drake; Sohil → Sal, Santi, Sam).'
                          : 'Automatically picks same-first-letter last names from a large pool (e.g. Hatab → Harold, Harrison, Hayes).'}
                      </p>
                      {(!addresses || local) && (
                        <label className="block space-y-1 text-xs">
                          {addresses ? `Override reference ${part} name (optional)` : `Base ${part} name`}
                          <input
                            aria-label={`Reference ${part} name`}
                            className={field}
                            value={local ? override?.[key]?.reference ?? '' : c.reference ?? names[key]}
                            placeholder={local ? source || 'Enter a base name' : addresses ? 'Uses each address’s saved name' : key === 'firstName' ? 'e.g. Daniel' : 'e.g. Hatab'}
                            onChange={e => change({ reference: e.target.value })}
                          />
                        </label>
                      )}
                      {source && pool.length > 0 && (
                        <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                          <strong>{pool.length}</strong> choices for <strong>{source}</strong>: {pool.slice(0, 7).join(', ')}
                          {pool.length > 7 ? '…' : ''}
                        </p>
                      )}
                      <details className="text-[11px] text-slate-500 dark:text-slate-400">
                        <summary className="cursor-pointer font-medium">Optional fine-tuning</summary>
                        <div className="mt-2 space-y-2">
                          {addresses && !local && (
                            <label className="block space-y-1 text-xs">
                              Global reference {part} name override (leave blank to use each address’s saved name)
                              <input aria-label={`Reference ${part} name`} className={field} value={c.reference ?? names[key]} placeholder="Uses each address’s saved name" onChange={e => change({ reference: e.target.value })} />
                            </label>
                          )}
                          {key === 'firstName' && (
                            <>
                              <label className="flex items-center gap-2 text-xs">
                                <input
                                  type="checkbox"
                                  aria-label="Allow additional names with the same first initial"
                                  checked={c.sameInitial ?? true}
                                  onChange={e => change({ sameInitial: e.target.checked })}
                                />
                                <span>Include same-first-letter names alongside nicknames (recommended)</span>
                              </label>
                              <label className="block space-y-1 text-xs">
                                Gender preference
                                <select aria-label="Gender preference" className={field} value={c.gender ?? names.gender} onChange={e => change({ gender: e.target.value as typeof names.gender })}>
                                  <option value="mixed">Auto-match name / Mixed</option>
                                  <option value="masculine">Male only</option>
                                  <option value="feminine">Female only</option>
                                </select>
                              </label>
                            </>
                          )}
                        </div>
                      </details>
                    </section>
                  )}
                </>
              )}
            </fieldset>
          );
        })}
      </div>

      {plan && (
        <div
          aria-label="Name capacity"
          className={`space-y-2 rounded-xl p-3.5 text-xs ${
            plan.errors.length
              ? 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-200'
              : plan.rows.length < plan.requested
                ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                : 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
          }`}
        >
          <p className="font-semibold">
            {plan.rows.length === plan.requested
              ? `${plan.rows.length} of ${plan.requested} profiles have ready name choices`
              : `${plan.rows.length} of ${plan.requested} planned profiles have available name choices (${plan.requested - plan.rows.length} need attention)`}
          </p>
          {plan.errors.map(e => (
            <p key={e} className="text-red-600 dark:text-red-400">
              {e}
            </p>
          ))}
          {shortAddresses.length > 0 && (
            <div className="space-y-1.5">
              <p className="font-medium">Addresses needing attention:</p>
              <ul className="space-y-1">
                {shortAddresses.map(a => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/70 px-2.5 py-1.5 dark:bg-slate-900/60">
                    <span>
                      <strong>{a.label}</strong>: {a.available} of {a.requested} name choices ready
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        className={button}
                        onClick={() => {
                          onScope('address');
                          onAddress(a.id);
                        }}
                      >
                        Edit this address
                      </button>
                      <button
                        type="button"
                        className={button}
                        onClick={() => {
                          let next = updateAddressNameOverride(names, a.id, 'firstName', { mode: 'generate', generationMethod: 'random', value: '', list: '' });
                          if (effectiveNameControl(names, 'lastName', a.id).mode === 'generate') {
                            next = updateAddressNameOverride(next, a.id, 'lastName', { mode: 'generate', generationMethod: 'random', value: '', list: '' });
                          }
                          onChange(next);
                        }}
                      >
                        Use Random for {a.label}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {plan.limitations.length > 0 && (
            <details className="text-[11px] opacity-85">
              <summary className="cursor-pointer font-medium">Details ({plan.limitations.length})</summary>
              <div className="mt-1 space-y-0.5">
                {plan.limitations.map(e => (
                  <p key={e}>{e}</p>
                ))}
              </div>
            </details>
          )}
          {plan.warnings.map(e => (
            <p key={e} className="text-amber-700 dark:text-amber-300">
              {e}
            </p>
          ))}
          {plan.rows.length < plan.requested && plan.rows.length > 0 && !plan.errors.length && (
            <label className="flex items-start gap-2 pt-1">
              <input type="checkbox" aria-label="Review available name choices only" checked={!!names.allowPartial} onChange={e => onChange({ ...names, allowPartial: e.target.checked })} />
              <span>Continue with only the {plan.rows.length} ready profiles (omits the {plan.requested - plan.rows.length} short slots).</span>
            </label>
          )}
        </div>
      )}

      {!addresses &&
        quantity > 0 &&
        nameKeys
          .filter(k => effectiveNameControl(names, k).mode === 'keep' && !names[k].trim())
          .map(k => (
            <p key={k} className="text-xs text-amber-700 dark:text-amber-300">
              No original {namePartLabel(k)} name is entered yet — choose Smart Name Variation, Random, or Set one fixed {namePartLabel(k)} name.
            </p>
          ))}
    </section>
  );
}
