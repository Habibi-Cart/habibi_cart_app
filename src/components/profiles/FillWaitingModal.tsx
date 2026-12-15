import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { fillWaitingProfiles, waitingNeeds } from '../../utils/profileWorkflow';
import { emailListErrors, parseAccounts } from '../../utils/quickGeneration';
import { emailLists, unusedSavedAccounts } from '../../utils/savedLibrary';
import { useDialogAccessibility } from './useDialogAccessibility';
import { CardPickerFilters } from '../cards/CardPickerFilters';
import { filterPickerCards, type CardPickerFilter } from '../../utils/cardPicker';

const field = 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';
const segment = (active: boolean) => `rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${active ? 'bg-white text-indigo-600 shadow-2xs dark:bg-slate-900 dark:text-indigo-400' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'}`;

/** Profiles that were jigged without enough emails or cards get them here, once more are available. */
export function FillWaitingModal({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const { profiles, cards, savedLists, groups, showToast } = useProfileStore(useShallow(s => ({
    profiles: s.profiles,
    cards: s.cards,
    savedLists: s.savedLists,
    groups: s.groups,
    showToast: s.showToast
  })));
  const dialog = useDialogAccessibility(onClose);
  const groupName = groups.find(g => g.id === groupId)?.name || 'this group';
  const waiting = profiles.filter(p => p.groupId === groupId && p.status === 'incomplete' && (waitingNeeds(p).email || waitingNeeds(p).card));
  const needEmail = waiting.filter(p => waitingNeeds(p).email).length;
  const needCard = waiting.filter(p => waitingNeeds(p).card).length;
  const lists = emailLists(savedLists);
  const [source, setSource] = useState<'saved' | 'paste'>(lists.length ? 'saved' : 'paste');
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const [pasted, setPasted] = useState('');
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [cardFilter, setCardFilter] = useState<CardPickerFilter>({ query: '', usage: 'all' });
  // Cards saved without billing can only be used with the profile's own address as billing, when asked for.
  const [shippingBilling, setShippingBilling] = useState(false);
  const usable = (c: { billing?: unknown }) => !!c.billing || shippingBilling;
  const list = lists.find(l => l.id === listId);
  // Accounts may carry a password (email:password); it fills the profile's account password.
  const pool = source === 'saved' ? (list ? unusedSavedAccounts(list, groupId, profiles) : []) : parseAccounts(pasted);
  const pasteErrors = source === 'paste' ? emailListErrors(pool.map(a => a.email)) : [];
  // Pasted emails already used in this group are allowed, as elsewhere, but worth knowing about.
  const groupEmails = new Set(profiles.filter(p => p.groupId === groupId).map(p => p.email.trim().toLowerCase()));
  const repeats = source === 'paste' ? pool.filter(a => groupEmails.has(a.email.toLowerCase())).length : 0;
  const emails = needEmail && !pasteErrors.length ? pool.slice(0, needEmail) : [];
  // Cards in Card Vault order; at most one per waiting profile.
  const chosenCards = cards.filter(c => cardIds.includes(c.id) && usable(c)).slice(0, needCard);
  const result = useMemo(() => fillWaitingProfiles(profiles, groupId, emails, chosenCards, { shippingBilling }), [profiles, groupId, emails.map(a => a.email).join('\n'), chosenCards.map(c => c.id).join(), shippingBilling]);
  const usableCards = cards.filter(usable);
  const cardUses = useMemo(() => { const uses = new Map<string, number>(); for (const p of profiles) if (p.groupId === groupId && p.cardId) uses.set(p.cardId, (uses.get(p.cardId) || 0) + 1); return uses; }, [profiles, groupId]);
  const shownCards = filterPickerCards(cards, cardFilter, new Set(cardUses.keys()));
  const shownUsable = shownCards.filter(usable);
  const allShownChosen = shownUsable.length > 0 && shownUsable.every(c => cardIds.includes(c.id));
  const selectShown = () => setCardIds(previous => allShownChosen ? previous.filter(id => !shownUsable.some(c => c.id === id)) : [...new Set([...previous, ...shownUsable.map(c => c.id)])]);
  const toggleCard = (id: string) => setCardIds(previous => previous.includes(id) ? previous.filter(x => x !== id) : [...previous, id]);

  const apply = () => {
    const done = useProfileStore.getState().fillWaitingProfiles(groupId, emails, chosenCards.map(c => c.id), { shippingBilling });
    showToast(`Filled ${done.emailsUsed} email${done.emailsUsed === 1 ? '' : 's'} and ${done.cardsUsed} card${done.cardsUsed === 1 ? '' : 's'}: ${done.completed} profile${done.completed === 1 ? ' is' : 's are'} now ready${done.stillWaiting ? `, ${done.stillWaiting} still waiting` : ''}.`);
    onClose();
  };

  return <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="fill-waiting-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
    <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-slate-800">
        <div>
          <h2 id="fill-waiting-title" tabIndex={-1} data-dialog-focus className="text-base font-bold outline-none">Fill waiting profiles</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{waiting.length} profile{waiting.length === 1 ? '' : 's'} in {groupName} waiting: {needEmail} need an email, {needCard} need a card.</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-xl border border-slate-200 p-2 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
      </header>
      <div className="min-h-0 space-y-5 overflow-y-auto p-6 text-xs">
        {needEmail > 0 && <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Emails</h3>
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-slate-700 dark:bg-slate-800/80">
              <button type="button" aria-pressed={source === 'saved'} onClick={() => setSource('saved')} className={segment(source === 'saved')}>Saved Emails</button>
              <button type="button" aria-pressed={source === 'paste'} onClick={() => setSource('paste')} className={segment(source === 'paste')}>Paste</button>
            </div>
          </div>
          {source === 'saved' ? (lists.length
            ? <label className="block space-y-1">Saved email list<select aria-label="Saved email list" className={field} value={listId} onChange={e => setListId(e.target.value)}>{lists.map(l => <option key={l.id} value={l.id}>{l.name} ({l.items.length})</option>)}</select></label>
            : <p className="rounded-xl border border-dashed border-slate-300 p-3 text-slate-500 dark:border-slate-700 dark:text-slate-400">No saved emails yet. Add a list in Saved Library → Saved Emails, or paste them here.</p>)
            : <label className="block space-y-1">Emails, one per line (email or email:password)<textarea aria-label="Emails to fill" rows={5} className={`${field} font-mono text-xs`} value={pasted} onChange={e => setPasted(e.target.value)} /></label>}
          {pasteErrors.slice(0, 4).map(message => <p key={message} className="text-red-600 dark:text-red-400">{message}</p>)}
          {repeats > 0 && <p className="text-amber-700 dark:text-amber-400">{repeats} of these email{repeats === 1 ? ' is' : 's are'} already used in {groupName}. You can still use {repeats === 1 ? 'it' : 'them'}.</p>}
          <p className="text-slate-500 dark:text-slate-400">{source === 'saved' && list ? `${pool.length} of ${list.items.length} emails in this list are not used in ${groupName} yet. ` : ''}{emails.length} of {needEmail} needed will be filled.</p>
        </section>}

        {needCard > 0 && <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Cards</h3>
            {shownUsable.length > 0 && <button type="button" className="font-medium text-indigo-600 dark:text-indigo-400" onClick={selectShown}>{allShownChosen ? 'Clear shown' : 'Select shown'}</button>}
          </div>
          {cards.length ? <><CardPickerFilters value={cardFilter} onChange={setCardFilter} />
          <p className="text-slate-500 dark:text-slate-400">{cardIds.filter(id => usableCards.some(c => c.id === id)).length} cards selected · {shownCards.length} of {cards.length} shown. Filtering keeps your selections.</p>
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-700">{shownCards.map(c => {
            const used = cardUses.get(c.id) || 0;
            return <label key={c.id} className={`flex items-center gap-3 rounded-lg p-2 ${usable(c) ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800' : 'opacity-50'}`} title={usable(c) ? undefined : 'No saved billing. Tick the shipping-address option below to use this card.'}>
              <input type="checkbox" aria-label={`Fill with ${c.nickname}`} disabled={!usable(c)} checked={cardIds.includes(c.id) && usable(c)} onChange={() => toggleCard(c.id)} />
              <span className="min-w-0 flex-1 truncate"><strong>{c.nickname}</strong> · {c.brand} •••• {c.last4} · {c.cardholderName || 'No cardholder'}</span>
              {!c.billing && <span className="shrink-0 text-[10px] font-medium text-amber-600 dark:text-amber-400">No billing</span>}
              <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${used ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{used ? `Used ${used}× in group` : 'Unused in group'}</span>
            </label>;
          })}{!shownCards.length && <p className="p-3 text-slate-500">No cards match these filters.</p>}</div>
          {cards.some(c => !c.billing) && <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><input type="checkbox" className="mt-0.5" checked={shippingBilling} onChange={e => setShippingBilling(e.target.checked)} /><span><span className="font-semibold">For cards without saved billing, use each profile's shipping address.</span> Not recommended unless that is the card's real billing address. The original address is used, not the jigged version, under the cardholder's name.</span></label>}</> : <p className="rounded-xl border border-dashed border-slate-300 p-3 text-slate-500 dark:border-slate-700 dark:text-slate-400">No cards in Card Vault yet. Add them there first.</p>}
          <p className="text-slate-500 dark:text-slate-400">Each selected card goes to one profile; {chosenCards.length} of {needCard} needed will be filled{cardIds.length > needCard ? ` (only the first ${needCard} selected are used)` : ''}. A card's saved billing is loaded with it.</p>
        </section>}

        <p role="status" className="rounded-xl bg-indigo-50 p-3 text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">Result: <strong>{result.completed}</strong> profile{result.completed === 1 ? '' : 's'} become{result.completed === 1 ? 's' : ''} ready{result.stillWaiting ? <>, <strong>{result.stillWaiting}</strong> still waiting</> : ''}. Profiles that only needed one thing are filled first.</p>
      </div>
      <footer className="flex items-center justify-end gap-3 border-t border-slate-100 px-6 py-4 dark:border-slate-800">
        <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button>
        <button type="button" disabled={!emails.length && !chosenCards.length} onClick={apply} className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">Fill {emails.length + chosenCards.length ? `${emails.length} email${emails.length === 1 ? '' : 's'} and ${chosenCards.length} card${chosenCards.length === 1 ? '' : 's'}` : 'profiles'}</button>
      </footer>
    </div>
  </div>;
}
