import React, { useMemo, useState } from 'react';
import { X, CreditCard, Check, Search } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { AccessibleDialog } from '../common/AccessibleDialog';
import { AddressCardAssignmentPanel } from '../profiles/AddressCardAssignmentPanel';
import { planAddressCardAssignments } from '../../utils/addressCardAssignments';
import { profileSaveReasons, recheckCardAssignment } from '../../utils/profileWorkflow';
import type { Profile } from '../../types';
import type { CardReference } from '../../types';
import { CardPickerFilters } from './CardPickerFilters';
import { filterPickerCards, type CardPickerFilter } from '../../utils/cardPicker';

export const AssignCardModal: React.FC = () => {
  const open = useProfileStore(state => state.assignCardModalOpen);
  return open ? <AssignCardForm /> : null;
};

const cardLabel = (c: CardReference) => `${c.brand} •••• ${c.last4} · ${c.nickname}`;

/** Pick a card (or several to rotate), then choose exactly which profiles receive it. */
const AssignCardForm: React.FC = () => {
  const { setAssignCardModalOpen, assignCardPresetId, profiles, cards, groups, selectedProfileIds, assignCardToProfiles, assignCardsSequentially, savedAddresses, updateSavedAddress, bulkUpdateProfiles, showToast } = useProfileStore(useShallow(s => ({
    setAssignCardModalOpen: s.setAssignCardModalOpen,
    assignCardPresetId: s.assignCardPresetId,
    profiles: s.profiles,
    cards: s.cards,
    groups: s.groups,
    selectedProfileIds: s.selectedProfileIds,
    assignCardToProfiles: s.assignCardToProfiles,
    assignCardsSequentially: s.assignCardsSequentially,
    savedAddresses: s.savedAddresses,
    updateSavedAddress: s.updateSavedAddress,
    bulkUpdateProfiles: s.bulkUpdateProfiles,
    showToast: s.showToast
  })));

  const [mode, setMode] = useState<'single' | 'rotate' | 'address'>('single');
  const [cardId, setCardId] = useState(() => cards.find(c => c.id === assignCardPresetId)?.id || cards[0]?.id || '');
  const [rotateIds, setRotateIds] = useState<string[]>(() => cards.map(c => c.id));
  const [checked, setChecked] = useState<Set<string>>(() => new Set(selectedProfileIds));
  const [query, setQuery] = useState('');
  const [cardFilter, setCardFilter] = useState<CardPickerFilter>({ query: '', usage: 'all' });
  const [addressChoices, setAddressChoices] = useState(savedAddresses);
  const [review, setReview] = useState<{ rows: Profile[]; sources: Profile[]; vault: CardReference[] } | null>(null);
  const [error, setError] = useState('');
  const [groupId, setGroupId] = useState('all');
  const [status, setStatus] = useState<'all' | 'none' | 'assigned'>('all');
  const close = () => setAssignCardModalOpen(false);

  const cardById = useMemo(() => new Map(cards.map(c => [c.id, c])), [cards]);
  const shown = profiles.filter(p => {
    if (groupId !== 'all' && p.groupId !== groupId) return false;
    if (status === 'none' && p.cardId) return false;
    if (status === 'assigned' && !p.cardId) return false;
    const q = query.trim().toLowerCase();
    return !q || [p.profileName, p.shippingName, p.email].some(v => v?.toLowerCase().includes(q));
  });
  // Rotation follows the list order: the first checked profile gets the first card, and so on.
  const targets = profiles.filter(p => checked.has(p.id));
  const plannedAssignments = mode === 'address' ? planAddressCardAssignments(targets, addressChoices, cards, profiles) : [];
  const prospective = [...profiles.filter(p => !checked.has(p.id)), ...plannedAssignments];
  const addressProposals = plannedAssignments.map((p, i) => recheckCardAssignment(targets[i], p, cards, prospective));
  const selectedAddresses = addressChoices.filter(a => targets.some(p => p.sourceAddressId === a.id));
  const rotation = cards.filter(c => rotateIds.includes(c.id));
  const incoming = (profileId: string) => {
    if (mode === 'address') return cardById.get(addressProposals.find(p => p.id === profileId)?.cardId || '');
    if (mode === 'single') return cardById.get(cardId);
    const index = targets.findIndex(p => p.id === profileId);
    return index < 0 || !rotation.length ? undefined : rotation[index % rotation.length];
  };
  const unassignedCount = profiles.filter(p => !p.cardId).length;
  // Usage is reported for the group being assigned to: the checked profiles' group, else the open group.
  const targetGroups = new Set(targets.map(p => p.groupId));
  const focusGroupId = targetGroups.size === 1 ? [...targetGroups][0] : groupId !== 'all' ? groupId : useProfileStore.getState().filterGroupId;
  const focusGroup = groups.find(g => g.id === focusGroupId);
  const cardUses = useMemo(() => { const uses = new Map<string, { inGroup: number; total: number }>(); for (const p of profiles) if (p.cardId) { const value = uses.get(p.cardId) ?? { inGroup: 0, total: 0 }; value.total++; if (p.groupId === focusGroupId) value.inGroup++; uses.set(p.cardId, value); } return uses; }, [profiles, focusGroupId]);
  const usage = (id: string) => cardUses.get(id) ?? { inGroup: 0, total: 0 };
  const shownCards = filterPickerCards(cards, cardFilter, new Set([...cardUses].filter(([, value]) => value.inGroup > 0).map(([id]) => id)));
  const usageText = (id: string) => {
    const { inGroup, total } = usage(id);
    if (!total) return 'unused';
    return focusGroup ? `used ${inGroup}× in ${focusGroup.name}${total > inGroup ? ` · ${total} total` : ''}` : `used ${total}×`;
  };
  const allShownChecked = shown.length > 0 && shown.every(p => checked.has(p.id));
  const toggle = (id: string) => setChecked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const setShown = (on: boolean) => setChecked(prev => { const next = new Set(prev); for (const p of shown) { if (on) next.add(p.id); else next.delete(p.id); } return next; });
  const canApply = targets.length > 0 && (mode === 'address' || (mode === 'single' ? !!cardById.get(cardId) : rotation.length > 0));

  const apply = (incomplete = false) => {
    if (!canApply) return;
    if (mode === 'address') {
      setError('');
      if (!review) { setReview({ rows: addressProposals, sources: targets, vault: cards }); return; }
      if (JSON.stringify(targets) !== JSON.stringify(review.sources) || JSON.stringify(cards) !== JSON.stringify(review.vault)) { setError('Profiles or Card Vault changed after review. Go back and review the assignments again.'); return; }
      const candidates = new Map(review.rows.map(p => [p.id, { ...p, ...(incomplete ? { status: 'incomplete' as const } : {}) }]));
      const failure = bulkUpdateProfiles(targets.map(p => p.id), p => candidates.get(p.id)!);
      if (failure) { setError(`${failure} No profiles were changed. Save all as Incomplete to retain unfinished assignments.`); return; }
      showToast(`Saved reviewed address-card assignments for ${targets.length} profiles.`); close(); return;
    }
    const ids = targets.map(p => p.id);
    if (mode === 'single') assignCardToProfiles(cardId, ids);
    else assignCardsSequentially(rotation.map(c => c.id), ids);
    useProfileStore.getState().showToast(`Assigned ${mode === 'single' ? cardById.get(cardId)!.nickname : `${rotation.length} cards`} to ${ids.length} profile${ids.length === 1 ? '' : 's'}.`);
    close();
  };

  const field = 'rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500';
  const tab = (active: boolean) => `flex-1 py-1.5 font-medium rounded-lg transition-all ${active ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 font-semibold shadow-2xs' : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'}`;

  return (
    <AccessibleDialog label="Assign Card to Profiles" onClose={close} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-4 bg-slate-50/50 dark:bg-slate-800/50">
          <div className="flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="font-semibold text-sm">Assign Card to Profiles</h3>
          </div>
          <button type="button" aria-label="Close" onClick={close} className="rounded-lg p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 hover:text-slate-700 dark:hover:text-slate-300">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
            {!cards.length && <p>No cards saved yet. Address-specific assignments can be reviewed and saved as Incomplete.</p>}
            <fieldset disabled={!!review} className="space-y-4">
            {/* Step 1: card */}
            <div className="space-y-2">
              <div className="flex rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/70 p-1">
                <button type="button" className={tab(mode === 'single')} onClick={() => setMode('single')}>One Card</button>
                <button type="button" className={tab(mode === 'rotate')} onClick={() => setMode('rotate')}>Rotate Multiple Cards</button>
                <button type="button" className={tab(mode === 'address')} onClick={() => setMode('address')}>Address-Specific Assignment</button>
              </div>
              {mode !== 'address' && <CardPickerFilters value={cardFilter} onChange={setCardFilter} />}
              {mode === 'address' ? <div className="space-y-3">
                <p>Select an address to choose its cards. The counts show how many selected profiles will receive a card. Manual assignment exits address-specific mode.</p>
                <AddressCardAssignmentPanel addresses={selectedAddresses} cards={cards} profiles={profiles} targetIds={targets.map(p => p.id)} profileCount={id => targets.filter(p => p.sourceAddressId === id).length} onChange={(id, cardAssignment) => setAddressChoices(values => values.map(old => old.id === id ? { ...old, cardAssignment } : old))} />
                <button type="button" className={field} onClick={() => { useProfileStore.getState().withPersistenceTransaction(() => { for (const a of selectedAddresses) { const original = useProfileStore.getState().savedAddresses.find(old => old.id === a.id); if (original) updateSavedAddress(a.id, { ...original, cardAssignment: a.cardAssignment }); } }); showToast('Saved address-card defaults. Existing profiles were not changed.'); }}>Save these address-card defaults</button>
              </div> : mode === 'single' ? (
                <label className="block space-y-1 font-medium">1. Card
                  <select aria-label="Card to assign" value={cardId} onChange={e => setCardId(e.target.value)} className={`${field} w-full py-2 font-normal`}>
                    {cardById.has(cardId) && !shownCards.some(c => c.id === cardId) && <option value={cardId}>{cardLabel(cardById.get(cardId)!)} · Selected (outside filters)</option>}
                    {shownCards.map(c => <option key={c.id} value={c.id}>{cardLabel(c)} · {c.cardholderName || 'No cardholder'} · {usageText(c.id)}</option>)}
                  </select>
                  {cardById.get(cardId) && <span className="block font-normal text-slate-500 dark:text-slate-400">{cardById.get(cardId)!.billing ? 'Billing saved · ' : 'No billing saved · '}{usageText(cardId)}</span>}
                  {!shownCards.length && <span className="block font-normal text-slate-500">No cards match these filters. Your current selection is retained.</span>}
                </label>
              ) : (
                <div className="space-y-1">
                  <span className="font-medium">1. Cards to rotate · {rotation.length} cards selected · {shownCards.length} of {cards.length} shown</span>
                  <div className="max-h-32 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 p-1.5">
                    {shownCards.map(c => (
                      <label key={c.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <input type="checkbox" aria-label={`Rotate ${c.nickname}`} checked={rotateIds.includes(c.id)} onChange={() => setRotateIds(prev => prev.includes(c.id) ? prev.filter(x => x !== c.id) : [...prev, c.id])} />
                        <span className="flex-1">{cardLabel(c)}</span>
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${usage(c.id).inGroup ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{usageText(c.id)}</span>
                        {c.billing && <span className="text-emerald-600 dark:text-emerald-400">Billing saved</span>}
                      </label>
                    ))}
                    {!shownCards.length && <p className="p-2 text-slate-500">No cards match these filters.</p>}
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: profiles */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium">2. Profiles · {targets.length} selected</span>
                <span className="text-slate-500 dark:text-slate-400">{unassignedCount} of {profiles.length} have no card</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[10rem] flex-1">
                  <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input aria-label="Search profiles" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name or email" className={`${field} w-full pl-8`} />
                </div>
                {groups.length > 1 && (
                  <select aria-label="Group filter" value={groupId} onChange={e => setGroupId(e.target.value)} className={field}>
                    <option value="all">All groups</option>
                    {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                )}
                <select aria-label="Card status filter" value={status} onChange={e => setStatus(e.target.value as typeof status)} className={field}>
                  <option value="all">Any card status</option>
                  <option value="none">No card assigned</option>
                  <option value="assigned">Card assigned</option>
                </select>
                <button type="button" onClick={() => setShown(!allShownChecked)} disabled={!shown.length} className="font-medium text-indigo-600 dark:text-indigo-400 disabled:opacity-40">
                  {allShownChecked ? 'Clear shown' : `Select shown (${shown.length})`}
                </button>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                {shown.length === 0 ? (
                  <p className="p-4 text-center text-slate-400 dark:text-slate-500">{profiles.length ? 'No profiles match these filters.' : 'No profiles yet.'}</p>
                ) : shown.map(p => {
                  const current = p.cardId ? cardById.get(p.cardId) : undefined;
                  const next = checked.has(p.id) ? incoming(p.id) : undefined;
                  return (
                    <label key={p.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-100 dark:border-slate-800 px-3 py-2 last:border-b-0 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                      <input type="checkbox" aria-label={`Assign to ${p.profileName}`} checked={checked.has(p.id)} onChange={() => toggle(p.id)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{p.profileName}</span>
                        <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{p.shippingName}{groups.length > 1 ? ` · ${groups.find(g => g.id === p.groupId)?.name || ''}` : ''}</span>
                      </span>
                      <span className="shrink-0 text-right text-[11px]">
                        {current
                          ? <span className="text-emerald-600 dark:text-emerald-400">{cardLabel(current)}</span>
                          : p.cardNumberLast4
                            ? <span className="text-slate-500 dark:text-slate-400">Card •••• {p.cardNumberLast4} (not in vault)</span>
                            : <span className="text-amber-600 dark:text-amber-400">No card</span>}
                        {next && next.id !== current?.id && <span className="block font-medium text-indigo-600 dark:text-indigo-400">→ {cardLabel(next)}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            </fieldset>
            {review && <div className="space-y-2" aria-label="Address assignment review"><p className="font-semibold">Review address-card assignments</p><button type="button" className={field} onClick={() => { setReview(null); setError(''); }}>Back to assignment settings</button>{review.rows.map(p => <div key={p.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><p>{p.profileName}: {cards.find(c => c.id === p.cardId)?.nickname || 'No resolved card'} · {p.status === 'incomplete' ? 'Incomplete' : 'Complete'}</p>{profileSaveReasons(p, cards, targets.find(old => old.id === p.id)).map(reason => <p key={reason} className="text-amber-700 dark:text-amber-300">{reason}</p>)}</div>)}</div>}
            {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
          </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
          <button type="button" onClick={close} className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors">Cancel</button>
          {review && <button type="button" className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors" onClick={() => apply(true)}>Save all as Incomplete</button>}
          <button type="button" onClick={() => apply()} disabled={!canApply} className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors disabled:opacity-40">
            <Check className="h-3.5 w-3.5" />
            {mode === 'address' && targets.length ? review ? 'Save reviewed assignments' : 'Review address assignments' : targets.length ? `Assign to ${targets.length} Profile${targets.length === 1 ? '' : 's'}` : 'Select profiles'}
          </button>
        </div>
      </div>
    </AccessibleDialog>
  );
};
