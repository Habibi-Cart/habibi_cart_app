import {shippingVariantKey} from '../../utils/propertyAddress';
import { parseUsAddress } from '../../utils/uspsAddressParser';
import React, { useMemo, useState, useRef } from 'react';
import { AlertTriangle, ChevronDown, RefreshCw, Trash2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import type { Profile, DuplicateField, CardReference } from '../../types';
import { assessPreview, completionReasons, DEFAULT_UNIQUE_FIELDS, DUPLICATE_LABELS, displayDuplicateValue, isWaiting, prepareGeneration, prepareProfileSave, profileSaveReasons, recheckCardAssignment, draftCommitErrors, draftCommitWarnings } from '../../utils/profileWorkflow';
import { mergeProfileUpdates, synchronizeGeneratedProfile } from '../../utils/profileUpdates';
import { bindPaymentCard, paymentFields } from '../../utils/profileIdentity';
import { linkedCardIssues } from '../../utils/cardConsistency';
import { cancelAddressCorrection, confirmManualAddressCorrection, hasCurrentAddressCorrection, manualAddressWarning, MANUAL_CORRECTION_BILLING_FIELDS, SHIPPING_ADDRESS_FIELDS } from '../../utils/manualAddressCorrection';
import { jigProfileAddress, regenerateSyntheticField } from '../../utils/profileCreation';
import { gmailDotCapacity, jigEmail, jigName } from '../../utils/jigEngine';
import { formatPhoneInput, jigPhoneKeepingArea, northAmericanPhoneDigits, phoneAreaCode } from '../../utils/phoneNumbers';
import { US_STATES } from '../../data/regions';
import { useDialogAccessibility } from './useDialogAccessibility';
import { GenerationTierBadge } from './GenerationTierBadge';

export const workflowButton = 'inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-2xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const toolButton = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
/** Spreadsheet-style cell: borderless until hovered or focused. */
const cell = 'h-7 w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-xs text-slate-900 dark:text-slate-100 hover:border-slate-200 dark:hover:border-slate-700 focus:border-indigo-500 focus:bg-white dark:focus:bg-slate-950 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-transparent';
const panelInput = 'mt-0.5 h-7 w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none disabled:opacity-60';

type Field = 'name' | 'email' | 'phone' | 'address';
/** Fixed widths for short columns; the rest share the remaining space. */
const columns: { key: keyof Profile; label: string; width?: string; rejig?: Field }[] = [
  { key: 'profileName', label: 'Profile name' },
  { key: 'shippingFirstName', label: 'First name', rejig: 'name' },
  { key: 'shippingLastName', label: 'Last name' },
  { key: 'email', label: 'Email', width: 'w-[17%]', rejig: 'email' },
  { key: 'shippingPhone', label: 'Phone', width: 'w-32', rejig: 'phone' },
  { key: 'shippingAddress1', label: 'Address line 1', width: 'w-[15%]', rejig: 'address' },
  { key: 'shippingAddress2', label: 'Address line 2' },
  { key: 'shippingCity', label: 'City' },
  { key: 'shippingState', label: 'State', width: 'w-16' },
  { key: 'shippingZip', label: 'ZIP', width: 'w-[4.5rem]' }
];
const detailFields: [keyof Profile, string][] = [['shippingCountry', 'Country'], ['accountEmail', 'Account email'], ['password', 'Password'], ['nameOnCard', 'Cardholder'], ['expirationMonth', 'Exp. month'], ['expirationYear', 'Exp. year']];
const billingFields: [keyof Profile, string][] = [['billingFirstName', 'Billing first name'], ['billingLastName', 'Billing last name'], ['billingPhone', 'Billing phone'], ['billingAddress1', 'Billing line 1'], ['billingAddress2', 'Billing line 2'], ['billingCity', 'Billing city'], ['billingState', 'Billing state'], ['billingZip', 'Billing ZIP'], ['billingCountry', 'Billing country']];

export const GenerationPreviewModal: React.FC = () => {
  const preview = useProfileStore(s => s.preview);
  return preview ? <PreviewForm key={preview.profiles.map(p => p.id).join('|')} /> : null;
};

const PreviewForm: React.FC = () => {
  const { preview, profiles: existing, groups, cards, setPreview, commitPreview, nameJigStyle } = useProfileStore(useShallow(s => ({
    preview: s.preview,
    profiles: s.profiles,
    groups: s.groups,
    cards: s.cards,
    setPreview: s.setPreview,
    commitPreview: s.commitPreview,
    nameJigStyle: s.generationPreferences.nameJigStyle
  })));
  const saving = useRef(false);
  const dialog = useDialogAccessibility(() => setPreview(null));
  const [pendingIds, setPendingIds] = useState<string[] | null>(null);
  const [pendingIncomplete, setPendingIncomplete] = useState(false);
  const [rows, setRows] = useState(preview!.profiles);
  const addressBaselines = useRef(new Map(preview!.profiles.map(p => [p.id, p])));
  const [groupId, setGroupId] = useState(preview!.groupId);
  const unified = preview!.profiles.some(p => p.creationFlow === 'unified');
  const [shortage, setShortage] = useState(unified ? false : preview!.shortageChoice);
  const [acceptedDupes, setAcceptedDupes] = useState<string | null>(null);
  const [confirmDupes, setConfirmDupes] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [details, setDetails] = useState<string | null>(null);
  const [showRepeats, setShowRepeats] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [filterAttention, setFilterAttention] = useState(false);
  const report = useMemo(() => assessPreview(rows, existing, groupId), [rows, existing, groupId]);
  // Rows whose repeated-value warnings the user chose to ignore; they stop asking before save.
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set());
  const allWarnings = useMemo(() => draftCommitWarnings(rows, existing, groupId), [rows, existing, groupId]);
  const warnings = useMemo(() => Object.fromEntries(Object.entries(allWarnings).filter(([id]) => !ignored.has(id))), [allWarnings, ignored]);
  const ignoredCount = Object.keys(allWarnings).filter(id => ignored.has(id)).length;
  const names = useMemo(() => new Map([...existing, ...rows].map(p => [p.id, p.profileName])), [existing, rows]);
  const completed = rows.filter(p => p.status !== 'incomplete');
  const incomplete = rows.filter(p => p.status === 'incomplete');
  // Saved-address jigs without enough emails or cards: saved as Incomplete on purpose, not errors.
  const waiting = incomplete.filter(isWaiting);
  const needFixing = incomplete.length - waiting.length;
  const advancedRows = rows.filter(p => p.addressJigMode === 'advanced');
  const reusedCount=rows.filter(p=>p.addressRepresentation?.reused).length;
  const generatedSecondaryCount=rows.filter(p=>p.syntheticAddressDescriptor&&p.addressRepresentation).length;
  const representationCount=new Set(rows.filter(p=>p.addressRepresentation).map(p=>shippingVariantKey(p))).size;
  const standardCount = rows.filter(p => p.addressJigMode === 'standard').length;
  const warnedCount = Object.keys(warnings).length;
  const attentionRows = useMemo(() => rows.filter(p => p.status === 'incomplete' || (warnings[p.id]?.length ?? 0) > 0 || profileSaveReasons(p, cards, preview!.profiles.find(o => o.id === p.id)).length > 0), [rows, warnings, cards, preview]);
  const displayRows = filterAttention ? attentionRows : rows;
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(displayRows.length / 50) - 1));
  const visibleRows = displayRows.slice(pageIndex * 50, (pageIndex + 1) * 50);
  const allSelected = rows.length > 0 && selected.length === rows.length;
  const requiredMatches = (matches: typeof report.exact) => matches.filter(m => rows.some(p => m.profileIds.includes(p.id) && (p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).includes(m.field)));
  const destinationGroup = groups.find(g => g.id === groupId);

  // How often each card is already used in the destination group, counting these drafts.
  const cardUse = useMemo(() => {
    const counts = new Map<string, number>();
    const ids = new Set(rows.map(p => p.id));
    for (const p of [...existing.filter(p => !ids.has(p.id)), ...rows]) if (p.cardId && (p.groupId === groupId || ids.has(p.id))) counts.set(p.cardId, (counts.get(p.cardId) || 0) + 1);
    return counts;
  }, [rows, existing, groupId]);

  const withStatus = (next: Profile): Profile => {
    return prepareProfileSave(next, cards, preview!.profiles.find(p => p.id === next.id)).profile;
  };
  const resetChecks = () => { setConfirmDupes(false); setAcceptedDupes(null); setError(''); };
  const update = (id: string, changes: Partial<Profile>) => {
    resetChecks();
    setRows(previous => previous.map(p => {
      if (p.id !== id) return p;
      const next = mergeProfileUpdates(p, changes);
      // Manual address text stays pending until confirmation; linked billing must not follow each keystroke.
      if (!Object.keys(changes).some(key => key.startsWith('billing')) && (SHIPPING_ADDRESS_FIELDS.some(key=>changes[key]!==undefined) || manualAddressWarning(addressBaselines.current.get(p.id), p))) {
        Object.assign(next, Object.fromEntries(MANUAL_CORRECTION_BILLING_FIELDS.map(key => [key, p[key]])));
      }
      Object.assign(next, Object.fromEntries(paymentFields.map(key => [key, Object.hasOwn(changes, key) ? changes[key] : p[key]])));
      if (!p.coreIdentity && !changes.coreIdentity && next.coreIdentity) next.coreIdentity.payment = Object.fromEntries(paymentFields.map(key => [key, p[key]]));
      if (changes.shippingAddress1 !== undefined || changes.shippingAddress2 !== undefined) next.addressJigDescription = 'Manually edited; review against original';
      if (changes.status !== undefined) return next;
      return withStatus(next);
    }));
  };
  const replace = (id: string, next: Profile) => { resetChecks(); setRows(previous => previous.map(p => p.id === id ? withStatus(next) : p)); };
  const assignPayment = (p: Profile, cardId: string) => {
    const card = cards.find(c => c.id === cardId);
    const assigned = recheckCardAssignment(p, bindPaymentCard(p, card), cards);
    update(p.id, { ...assigned, ...(unified ? { paymentPurpose: card?.isTest ? 'test' as const : 'real' as const } : {}) });
  };

  /** Addresses of non-unified drafts (clone & jig, bulk jig) get the next unused formatting variation. */
  const regenerate = (ids: string[]) => {
    const targets = new Set(ids); const reserved = [...existing.filter(p => !targets.has(p.id)), ...rows.filter(p => !targets.has(p.id) || p.keepGeneratedResult)];
    let unchanged = 0;
    const next = rows.map(p => {
      if (!targets.has(p.id) || p.keepGeneratedResult) return p;
      // An explicit rejig: wizard drafts follow their property rules, others get the next unused format.
      const result = jigProfileAddress(p, reserved);
      if (result === p) unchanged++;
      reserved.push(result);
      return result === p ? p : withStatus(result);
    });
    setRows(next); resetChecks();
    if (unchanged) setError(`${unchanged === 1 ? 'One address has' : `${unchanged} addresses have`} no unused variation left. Edit ${unchanged === 1 ? 'it' : 'them'} directly or remove the draft.`);
  };

  /** The ↻ button inside a cell: synthetic values are replaced, real ones are jigged. */
  const rejigField = (p: Profile, field: Field) => {
    const peers = [...existing, ...rows];
    try {
      if (field === 'address') { regenerate([p.id]); return; }
      // Applied as an edit, so a profile name that follows the full name or email follows it here too.
      if (p.syntheticFields?.includes(field)) { replace(p.id, synchronizeGeneratedProfile(p, regenerateSyntheticField(p, field, peers))); return; }
      if (field === 'name') {
        const jigged = jigName(p.shippingFirstName, p.shippingLastName, undefined, nameJigStyle);
        update(p.id, { shippingFirstName: jigged.firstName, shippingLastName: jigged.lastName, shippingName: jigged.fullName });
        return;
      }
      if (field === 'phone') {
        // Keep the area code; the other seven digits are random and unused by any other profile.
        const used = new Set(peers.filter(x => x.id !== p.id).map(x => northAmericanPhoneDigits(x.shippingPhone)).filter(digits => digits !== undefined));
        update(p.id, { shippingPhone: jigPhoneKeepingArea(p.shippingPhone, p.shippingCountry || 'US', Math.random, used) });
        return;
      }
      if (field === 'email') {
        const used = new Set(peers.filter(x => x.id !== p.id).map(x => x.email.trim().toLowerCase()));
        const dotCap = gmailDotCapacity(p.email);
        for (let attempt = 0; attempt < 40; attempt++) {
          const idx = dotCap > 0 && attempt < 25 ? Math.floor(Math.random() * dotCap) : Math.floor(Math.random() * 500);
          const email = jigEmail(p.email, idx);
          // A Gmail alias is the same mailbox, so the primary email follows it.
          if (email !== p.email && !used.has(email.toLowerCase())) { update(p.id, { email, ...(p.coreIdentity ? { coreIdentity: { ...p.coreIdentity, email } } : {}) }); return; }
        }
        setError('Email jigging works on Gmail addresses (dots and +tags). Edit other emails directly.');
      }
    } catch (e) { setError((e as Error).message); }
  };
  const canRejig = (p: Profile, field: Field) => {
    if (p.keepGeneratedResult) return false;
    if (p.syntheticFields?.includes(field)) return true;
    if (field === 'phone') return !!phoneAreaCode(p.shippingPhone);
    if (field === 'address') return unified ? !!((p.addressJigMode || p.addressManualCorrection) && p.baseAddress) : !p.generationError;
    if (field === 'email') return /@(gmail|googlemail)\.com$/i.test(p.email.trim());
    return !!(p.shippingFirstName || p.shippingLastName);
  };

  const fix = () => { setAcceptedDupes(null); setRows(prepareGeneration(rows, existing, groupId)); setConfirmDupes(false); };
  const commit = (continueAnyway = false, targets = rows, incomplete = false) => {
    if (saving.current) return;
    if (!targets.length) { setError('Select at least one draft to save.'); return; }
    const corrected = new Map<string, Profile>();
    for (const p of targets) {
      const before = addressBaselines.current.get(p.id);
      const warning = manualAddressWarning(before, p);
      if (warning && !(incomplete && p.addressReview?.state === 'pending')) {
        if (!window.confirm(warning)) {
          if (before) setRows(previous => previous.map(row => row.id === p.id ? cancelAddressCorrection(before,row) : corrected.get(row.id) ?? row));
          return;
        }
        const confirmed = confirmManualAddressCorrection(before, p);
        corrected.set(p.id, confirmed); addressBaselines.current.set(p.id, confirmed);
      }
    }
    if (corrected.size) setRows(previous => previous.map(p => corrected.get(p.id) ?? p));
    const live = useProfileStore.getState();
    const final = targets.map(p => prepareProfileSave({ ...(corrected.get(p.id) ?? p), groupId, ...(incomplete ? { status: 'incomplete' as const } : {}), ...(continueAnyway ? { uniqueFields: [] } : {}) }, live.cards, preview!.profiles.find(original => original.id === p.id)).profile);
    const errors = draftCommitErrors(final, live.profiles, groupId, live.cards, preview!.profiles);
    if (errors.length) { setError(`${errors.join(' ')} Save all as Incomplete to keep unfinished work.`); return; }
    const checked = assessPreview(targets, live.profiles, groupId);
    const repeated = requiredMatches(checked.exact).some(m => m.profileIds.some(id => !ignored.has(id))) || Object.keys(draftCommitWarnings(targets, live.profiles, groupId)).some(id => !ignored.has(id));
    if (repeated && !continueAnyway && JSON.stringify(checked.exact) !== acceptedDupes) { setPendingIds(targets.map(p => p.id)); setPendingIncomplete(incomplete); setConfirmDupes(true); return; }
    saving.current = true;
    const result = commitPreview(final, groupId);
    if (result) { setError(result); saving.current = false; }
  };
  const remove = (ids: string[]) => {
    const discarded = new Set(ids);
    setRows(previous => previous.filter(p => !discarded.has(p.id)));
    setSelected(previous => previous.filter(id => !discarded.has(id)));
    resetChecks();
  };
  const changeGroup = (id: string) => {
    setGroupId(id); resetChecks();
    setRows(previous => previous.map(p => ({ ...p, groupId: id })));
  };
  const toggleSelected = (id: string, on: boolean) => setSelected(previous => on ? [...previous, id] : previous.filter(x => x !== id));

  const input = (p: Profile, key: keyof Profile, label: string, n: number, className: string, title?: string) => {
    const country = (String(key).startsWith('billing') ? p.billingCountry : p.shippingCountry) || 'US';
    const disabled = !!p.keepGeneratedResult;
    const value = String(p[key] ?? '');
    if (String(key).endsWith('State') && country.toUpperCase() === 'US') {
      return <select aria-label={`${label} ${n}`} className={className} value={value.toUpperCase()} disabled={disabled} onChange={e => update(p.id, { [key]: e.target.value })}><option value="">—</option>{US_STATES.map(s => <option key={s}>{s}</option>)}{value && !US_STATES.includes(value.toUpperCase()) && <option>{value}</option>}</select>;
    }
    const phone = String(key).endsWith('Phone');
    return <input aria-label={`${label} ${n}`} className={className} type={key === 'password' ? 'password' : phone ? 'tel' : 'text'} title={title ?? value} value={phone ? formatPhoneInput(value, country) : value} disabled={disabled}
      onChange={e => update(p.id, { [key]: phone ? formatPhoneInput(e.target.value, country) : e.target.value, ...(key === 'profileName' ? { matchProfileNameToEmail: false, matchProfileNameToFullName: false } : {}), ...(key === 'shippingAddress1' || key === 'shippingAddress2' ? { generationError: undefined } : {}),
        // A typed email is the user's choice of primary email, as in the profile editor.
        ...(key === 'email' && p.coreIdentity ? { coreIdentity: { ...p.coreIdentity, email: e.target.value } } : {}) })} />;
  };
  const cardLabel = (c: CardReference) => {
    const used = cardUse.get(c.id) || 0;
    return `${c.nickname} ••${c.last4}${used ? ` · used ${used}× in group` : ''}`;
  };

  return <div ref={dialog} className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4" role="dialog" aria-modal="true" aria-label="Generation Preview">
    <div className="flex max-h-[94vh] w-full max-w-[1500px] flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 px-5 py-3">
        <div className="min-w-0">
          <h2 tabIndex={-1} data-dialog-focus className="text-sm font-semibold outline-none">Review Profiles</h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">Click any cell to edit. <RefreshCw className="inline h-3 w-3 align-[-2px]" /> rejigs that value. Nothing is saved until you click Save.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
            Save to
            <select aria-label="Destination Group" className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500" value={groupId} onChange={e => changeGroup(e.target.value)}>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <button aria-label="Cancel review" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-slate-700/60 dark:hover:text-slate-200" onClick={() => setPreview(null)}><X className="h-4 w-4" /></button>
        </div>
      </div>

      {shortage ? <div className="space-y-4 p-6 text-sm">
        <p>Only {completed.length} unique, completed profiles are available. How would you like to proceed?</p>
        <p className="text-slate-600 dark:text-slate-300">{incomplete.length} entries need an unused variation or missing details. Their information is preserved.</p>
        <div className="flex flex-wrap gap-3">
          <button className={workflowButton} onClick={() => { const all: Profile[] = rows.map(p => completionReasons(p).length ? p : { ...p, uniqueFields: [], status: 'complete', incompleteReasons: [] }); setAcceptedDupes(JSON.stringify(assessPreview(all, existing, groupId).exact)); setRows(all); setShortage(false); }}>Generate {rows.length} — continue with up to {incomplete.length} duplicates</button>
          <button className={workflowButton} onClick={() => setShortage(false)}>Generate {completed.length} — keep {incomplete.length} in Incomplete</button>
          <button className={workflowButton} onClick={() => setPreview(null)}>Cancel</button>
        </div>
        <p className="text-[13px] text-slate-600 dark:text-slate-300">These choices open the review. Nothing is saved until you click Save. Entries with missing required details remain Incomplete.</p>
      </div> : <>
        {/* Scannable summary, next actions, and on-demand logs */}
        <div className="space-y-2.5 border-b border-slate-100 px-5 py-3 text-xs dark:border-slate-800">
          <div aria-label="Draft status counts" className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="rounded-lg bg-emerald-50 px-3 py-1.5 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                <strong className="text-sm tabular-nums">{completed.length}</strong> <span className="font-medium">Ready to save</span>
              </div>
              <div className={`rounded-lg px-3 py-1.5 ${attentionRows.length ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                <strong className="text-sm tabular-nums">{attentionRows.length}</strong> <span className="font-medium">Need attention</span>
              </div>
              {waiting.length > 0 && (
                <span title="Saved as Incomplete. Fill emails or cards later from the group's Incomplete tab." className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {waiting.length} waiting for email / card
                </span>
              )}
              {needFixing > 0 && (
                <span className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                  {needFixing} missing required details
                </span>
              )}
              <span className="text-[11px] text-slate-400">({rows.length} total)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {attentionRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => { setFilterAttention(v => !v); setPage(0); }}
                  className={`${toolButton} ${filterAttention ? 'border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200' : ''}`}
                >
                  {filterAttention ? `Showing ${attentionRows.length} needing attention · Show all` : `Filter to ${attentionRows.length} needing attention`}
                </button>
              )}
              <button
                type="button"
                aria-pressed={showLogs}
                onClick={() => setShowLogs(v => !v)}
                className={toolButton}
              >
                {showLogs ? 'Hide detailed logs' : 'Show detailed logs'}
              </button>
            </div>
          </div>

          {(waiting.length > 0 || needFixing > 0 || warnedCount > 0 || [...cardUse.entries()].some(([id, n]) => n > 1 && rows.some(r => r.cardId === id))) && (
            <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] dark:border-slate-800 dark:bg-slate-800/40">
              {needFixing > 0 && (
                <p className="flex flex-wrap items-center justify-between gap-2 text-rose-700 dark:text-rose-300">
                  <span><strong>{needFixing} profile{needFixing === 1 ? '' : 's'} missing required details:</strong> Next action — edit the red-highlighted cells below, or save them as Incomplete.</span>
                  <button type="button" className="font-semibold underline" onClick={() => { setFilterAttention(true); setPage(0); }}>Jump to rows</button>
                </p>
              )}
              {waiting.length > 0 && (
                <p className="text-amber-800 dark:text-amber-200">
                  <strong>{waiting.length} profile{waiting.length === 1 ? '' : 's'} waiting for an email or card:</strong> Next action — select a card/email in the table, or click <strong>Save All ({rows.length})</strong> to keep them in the group’s Incomplete tab for later.
                </p>
              )}
              {warnedCount > 0 && (
                <p className="flex flex-wrap items-center justify-between gap-2 text-amber-800 dark:text-amber-300">
                  <span><strong>{warnedCount} profile{warnedCount === 1 ? '' : 's'} have repeated values in this group:</strong> Next action — review matches or ignore to keep as-is.</span>
                  <span className="flex items-center gap-3">
                    <button type="button" aria-expanded={showRepeats} onClick={() => setShowRepeats(v => !v)} className="font-semibold underline">{showRepeats ? 'Hide matches' : 'View matches'}</button>
                    <button type="button" onClick={() => setIgnored(prev => new Set([...prev, ...Object.keys(allWarnings)]))} className="text-slate-600 underline dark:text-slate-300">Ignore all</button>
                  </span>
                </p>
              )}
              {(() => {
                const reusedCards = [...cardUse.entries()].filter(([id, n]) => n > 1 && rows.some(r => r.cardId === id));
                if (!reusedCards.length) return null;
                return (
                  <p className="text-slate-600 dark:text-slate-300">
                    <strong>Card reuse recommendation:</strong> {reusedCards.length} card{reusedCards.length === 1 ? ' is' : 's are'} used on multiple profiles in this group. Diversifying cards reduces retailer cancellations, or click <strong>Save All</strong> to keep as-is.
                  </p>
                );
              })()}
              {!!ignoredCount && (
                <p className="text-slate-500 dark:text-slate-400">
                  {ignoredCount} warning{ignoredCount === 1 ? '' : 's'} ignored · <button type="button" onClick={() => setIgnored(new Set())} className="underline">Restore warnings</button>
                </p>
              )}
            </div>
          )}

          {showLogs && (standardCount > 0 || advancedRows.length > 0 || rows.some(p => p.addressRepresentation)) && (
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <p aria-label="Address jigging counts" className="font-medium">Formatting variations: {standardCount} · House tag variations: {advancedRows.length}</p>
              <p aria-label="Address representation counts">{representationCount} unique formatted addresses in batch · {reusedCount} reused in group · {generatedSecondaryCount} residential house tags</p>
              {!!(report.equivalent.length + report.possible.length) && (
                <button type="button" aria-expanded={showRepeats} onClick={() => setShowRepeats(v => !v)} className="mt-1 text-amber-700 underline dark:text-amber-400">
                  {showRepeats ? 'Hide' : 'Show'} address overlap log ({report.equivalent.length + report.possible.length})
                </button>
              )}
            </div>
          )}
          {preview!.requestedQuantity !== undefined && preview!.requestedQuantity !== preview!.profiles.length && <p className="text-[11px] text-slate-500 dark:text-slate-400">Requested {preview!.requestedQuantity}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-2 dark:border-slate-800">
          <button className={toolButton} disabled={!selected.length} onClick={() => regenerate(selected)}><RefreshCw className="h-3 w-3" />Rejig selected addresses</button>
          {!unified && <button className={toolButton} onClick={fix}>Fix incomplete</button>}
          {!!advancedRows.length && <button className={toolButton} onClick={() => remove(advancedRows.map(p => p.id))}>Remove all advanced ({advancedRows.length})</button>}
          <button className={toolButton} disabled={!selected.length} onClick={() => remove(selected)}><Trash2 className="h-3 w-3" />Discard selected</button>
        </div>
        {showRepeats && (report.exact.length > 0 || report.equivalent.length > 0 || report.possible.length > 0) && <div className="max-h-28 space-y-0.5 overflow-auto border-b border-slate-100 bg-amber-50/50 px-5 py-2 text-[11px] text-amber-900 dark:border-slate-800 dark:bg-amber-950/20 dark:text-amber-200">
          {report.exact.map((m, i) => <p key={i}><strong>{DUPLICATE_LABELS[m.field]}</strong> {displayDuplicateValue(m.field, m.value)} — {m.profileIds.slice(0, 20).map(id => names.get(id) || id).join(', ')}{m.profileIds.length > 20 ? ` and ${m.profileIds.length - 20} more` : ''}</p>)}
          {report.possible.slice(0, 50).map((m, i) => <p key={'p'+i}><strong>Possible address overlap - review components</strong> - {m.profileIds.slice(0, 20).map(id => names.get(id) || id).join(', ')}</p>)}
          {report.equivalent.slice(0, 50).map((m, i) => <p key={`e${i}`}><strong>Matching address formatting (unverified)</strong> — {m.profileIds.slice(0, 20).map(id => names.get(id) || id).join(', ')}</p>)}
        </div>}

        {/* Editable grid */}
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full min-w-[1180px] table-fixed border-separate border-spacing-0 text-left text-xs">
            <colgroup><col className="w-9" /><col className="w-9" />{columns.map(c => <col key={c.key} className={c.width} />)}<col className="w-40" /><col className="w-14" /></colgroup>
            <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              <tr>
                <th className="border-b border-slate-200 px-2 py-2 dark:border-slate-700"><input type="checkbox" aria-label="Select all drafts" checked={allSelected} onChange={e => setSelected(e.target.checked ? rows.map(p => p.id) : [])} /></th>
                <th className="border-b border-slate-200 px-1 py-2 dark:border-slate-700">#</th>
                {columns.map(c => <th key={c.key} className="border-b border-slate-200 px-2.5 py-2 dark:border-slate-700">{c.label}</th>)}
                <th className="border-b border-slate-200 px-2.5 py-2 dark:border-slate-700">Card</th>
                <th className="border-b border-slate-200 px-2 py-2 dark:border-slate-700"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>{visibleRows.map((p, n) => {
              const i = pageIndex * 50 + n + 1;
              const open = details === p.id;
              const rowWarnings = warnings[p.id] || [];
              const reasons = [...new Set([...(p.status === 'incomplete' ? p.incompleteReasons || [] : []), ...profileSaveReasons(p, cards, preview!.profiles.find(original => original.id === p.id))])];
              const original = p.baseAddress && (p.shippingAddress1 !== p.baseAddress.address1 || (p.shippingAddress2 || '') !== p.baseAddress.address2) ? [p.baseAddress.address1, p.baseAddress.address2].filter(Boolean).join(', ') : '';
              const addressParse=parseUsAddress({address1:p.shippingAddress1,address2:p.shippingAddress2,city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry});
              const addressNote=hasCurrentAddressCorrection(p) ? 'User-confirmed correction; delivery unverified.' : addressParse.status!=='parsed' ? 'Unresolved address components: '+addressParse.diagnostics.filter(d=>d.kind!=='info').map(d=>d.message).join(' ') : original ? 'Component-preserving formatting; delivery unverified.' : 'Original address formatting; delivery unverified.';
              const notes = showLogs || reasons.length > 0 || rowWarnings.length > 0 || addressParse.status !== 'parsed';
              const waits = p.status === 'incomplete' && isWaiting(p);
              const rowTone = reasons.length && !waits ? 'bg-red-50/40 dark:bg-red-950/10' : selected.includes(p.id) ? 'bg-indigo-50/50 dark:bg-indigo-950/20' : '';
              const border = 'border-b border-slate-100 dark:border-slate-800';
              return <React.Fragment key={p.id}>
                <tr aria-label={`Draft ${i}`} data-jig-mode={p.addressJigMode} data-address-reused={p.addressRepresentation?.reused} className={`group ${rowTone}`}>
                  <td className={`px-2 py-1 align-middle ${notes || open ? '' : border}`}><input type="checkbox" aria-label={`Select row ${i}`} checked={selected.includes(p.id)} onChange={e => toggleSelected(p.id, e.target.checked)} /></td>
                  <td className={`px-1 py-1 align-middle ${notes || open ? '' : border}`}>
                    <span title={waits ? 'Waiting for an email or card' : reasons.length ? 'Needs fixing' : rowWarnings.length ? 'Has repeated values' : 'Ready'} className="flex items-center gap-1 text-[10px] tabular-nums text-slate-400">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${waits ? 'bg-slate-400' : reasons.length ? 'bg-red-500' : rowWarnings.length ? 'bg-amber-500' : 'bg-emerald-500'}`} />{i}
                    </span>
                  </td>
                  {columns.map(c => {
                    const changed = c.key === 'shippingAddress1' ? !!p.baseAddress && p.shippingAddress1 !== p.baseAddress.address1 : c.key === 'shippingAddress2' ? !!p.baseAddress && (p.shippingAddress2 || '') !== p.baseAddress.address2 : false;
                    const rejig = c.rejig && canRejig(p, c.rejig);
                    return <td key={c.key} className={`px-1 py-1 ${notes || open ? '' : border}`}>
                      <div className="relative">
                        {input(p, c.key, c.label, i, `${cell} ${rejig ? 'pr-6' : ''} ${changed ? 'text-violet-700 dark:text-violet-300' : ''}`, c.key === 'shippingAddress1' && original ? [p.shippingAddress1, p.addressJigDescription, `Original: ${original}`].filter(Boolean).join('\n') : undefined)}
                        {rejig && <button type="button" title={`Rejig ${c.rejig}`} aria-label={`Rejig ${c.rejig} ${i}`} onClick={() => rejigField(p, c.rejig!)}
                          className="absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-300 hover:bg-indigo-50 hover:text-indigo-600 group-hover:text-slate-400 dark:text-slate-600 dark:hover:bg-indigo-950/50 dark:hover:text-indigo-400 dark:group-hover:text-slate-500">
                          <RefreshCw className="h-3 w-3" />
                        </button>}
                      </div>
                    </td>;
                  })}
                  <td className={`px-1 py-1 ${notes || open ? '' : border}`}>
                    <select aria-label={`Payment reference ${i}`} className={cell} disabled={!!p.keepGeneratedResult} value={p.cardId || ''} onChange={e => assignPayment(p, e.target.value)}>
                      <option value="">No card</option>
                      {cards.map(c => <option key={c.id} value={c.id}>{cardLabel(c)}</option>)}
                    </select>
                    {p.addressCardAssignment && <span title="Selecting a card manually replaces this address-specific association." className="block text-[10px] text-slate-500">Address-specific · {p.addressCardAssignment.allowReuse ? 'reuse allowed' : 'one use'}</span>}
                    {linkedCardIssues(p, cards).length > 0 && (p.cardId && cards.some(c => c.id === p.cardId)
                      ? <button type="button" disabled={!!p.keepGeneratedResult} aria-label={`Refresh linked card ${i}`} title="Reload this card and its saved billing for review; keep other draft edits." className="px-1.5 text-[10px] text-indigo-600 dark:text-indigo-400" onClick={() => assignPayment(p, p.cardId || '')}>Refresh card and billing</button>
                      : !p.cardId && p.cardReview ? <button type="button" disabled={!!p.keepGeneratedResult} aria-label={`Confirm no card ${i}`} className="px-1.5 text-[10px] text-indigo-600 dark:text-indigo-400" onClick={() => assignPayment(p, '')}>Confirm no card</button> : null)}
                  </td>
                  <td className={`px-1 py-1 ${notes || open ? '' : border}`}>
                    <div className="flex items-center justify-end gap-0.5">
                      <button type="button" aria-expanded={open} aria-label={open ? 'Hide details' : 'Edit details'} title={open ? 'Hide details' : 'More fields'} onClick={() => setDetails(open ? null : p.id)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"><ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} /></button>
                      <button type="button" aria-label={p.addressJigMode === 'advanced' ? `Remove advanced draft ${i}` : `Discard draft ${i}`} title="Discard draft" onClick={() => remove([p.id])} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  </td>
                </tr>
                {!!notes && <tr className={rowTone}>
                  <td colSpan={2} className={open ? '' : border} />
                  <td colSpan={columns.length + 2} className={`px-2.5 pb-1.5 text-[10.5px] leading-snug ${open ? '' : border}`}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <GenerationTierBadge profile={p} />{addressParse.status!=='parsed'?<span className="text-amber-700 dark:text-amber-400">{addressNote}</span>:<details className="text-slate-500 dark:text-slate-400"><summary>Address information{p.addressRepresentation?.reused ? ' · reused format' : ''}</summary><span>{addressNote}{p.addressRepresentation ? ` ${p.addressRepresentation.reused ? 'Reused representation.' : 'Distinct representation.'}${p.syntheticAddressDescriptor ? ' Hypothetical secondary detail.' : ''}` : ''}</span></details>}
                      {reasons.map((r, k) => <span key={`r${k}`} className={waits ? 'text-slate-600 dark:text-slate-300' : 'text-red-700 dark:text-red-400'}>{r}</span>)}
                      {rowWarnings.map((w, k) => <span key={`w${k}`} className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="h-3 w-3" />{w}</span>)}
                      {rowWarnings.length > 0 && <button type="button" aria-label={`Ignore warnings ${i}`} onClick={() => setIgnored(prev => new Set([...prev, p.id]))} className="rounded px-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200">Ignore</button>}
                    </div>
                  </td>
                </tr>}
                {open && <tr className={rowTone}>
                  <td colSpan={2} className={border} />
                  <td colSpan={columns.length + 2} className={`px-2.5 pb-3 pt-1 ${border}`}>
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-700 dark:bg-slate-800/40">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        {detailFields.map(([key, label]) => <label key={key} className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">{label}{input({ ...p, keepGeneratedResult: p.keepGeneratedResult || (!!p.coreIdentity && ['nameOnCard', 'expirationMonth', 'expirationYear'].includes(key)) }, key, label, i, panelInput)}</label>)}
                      </div>
                      <label className="flex items-center gap-2 text-xs"><input aria-label={`Billing same as shipping ${i}`} type="checkbox" disabled={!!p.keepGeneratedResult} checked={p.billingSameAsShipping} onChange={e => update(p.id, { billingSameAsShipping: e.target.checked })} />Billing same as shipping</label>
                      {!p.billingSameAsShipping && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                        {billingFields.map(([key, label]) => <label key={key} className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">{label}{input(p, key, label, i, panelInput)}</label>)}
                      </div>}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 pt-2 text-xs dark:border-slate-700">
                        <label className="flex items-center gap-1.5"><input aria-label={`Keep result ${i}`} type="checkbox" checked={!!p.keepGeneratedResult} onChange={e => update(p.id, { keepGeneratedResult: e.target.checked })} />Lock this draft (skip rejigging)</label>
                        {!unified && (['name', 'email', 'phone', 'address'] as DuplicateField[]).map(f => <span key={f} className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                          <span className="font-medium capitalize">{f}:</span>
                          <label className="flex items-center gap-1"><input type="checkbox" aria-label={`${f}: Require unique`} checked={(p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).includes(f)} onChange={e => update(p.id, { uniqueFields: e.target.checked ? [...(p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS), f] : (p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).filter(v => v !== f) })} />unique</label>
                          <label className="flex items-center gap-1"><input type="checkbox" aria-label={`${f}: Keep supplied value`} checked={p.lockedFields?.includes(f) ?? false} onChange={e => update(p.id, { lockedFields: e.target.checked ? [...(p.lockedFields ?? []), f] : (p.lockedFields ?? []).filter(v => v !== f) })} />keep</label>
                        </span>)}
                        {!unified && original && <button type="button" className="text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => update(p.id, { baseAddress: { address1: p.shippingAddress1, address2: p.shippingAddress2 || '' }, syntheticAddressDescriptor: false, addressJigDescription: 'Edited address selected as original', addressJigTier: undefined })}>Use edited address as original</button>}
                        {<button type="button" className="text-violet-700 hover:underline dark:text-violet-400" onClick={() => update(p.id, { status: p.status === 'incomplete' ? 'complete' : 'incomplete', incompleteReasons: p.status === 'incomplete' ? [] : ['Moved to Incomplete in Preview'] })}>{p.status === 'incomplete' ? 'Mark ready after editing' : 'Move to Incomplete'}</button>}
                      </div>
                    </div>
                  </td>
                </tr>}
              </React.Fragment>;
            })}</tbody>
          </table>
          {!rows.length && <p className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">All drafts were discarded. Cancel to close.</p>}
        </div>

        <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 px-5 py-3 text-xs">
          {confirmDupes && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <p className="min-w-0 flex-1">Some drafts repeat an email, name or address already used. That's allowed — save anyway, or edit the highlighted rows first.</p>
            {!unified && <button className={toolButton} onClick={fix}>Fix automatically</button>}
            <button className={toolButton} onClick={() => setConfirmDupes(false)}>Edit first</button>
            <button className="rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-700" onClick={() => commit(true, pendingIds ? rows.filter(p => pendingIds.includes(p.id)) : rows, pendingIncomplete)}>Save anyway</button>
          </div>}
          {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-slate-500 dark:text-slate-400">
              <span>Saves into <strong className="text-slate-800 dark:text-slate-100">{destinationGroup?.name}</strong></span>
              {rows.length > 50 && <span className="flex items-center gap-2"><button className={toolButton} disabled={!pageIndex} onClick={() => setPage(pageIndex - 1)}>Previous</button>{pageIndex * 50 + 1}–{Math.min((pageIndex + 1) * 50, rows.length)} of {rows.length}<button className={toolButton} disabled={(pageIndex + 1) * 50 >= rows.length} onClick={() => setPage(pageIndex + 1)}>Next</button></span>}
            </div>
            <div className="flex gap-2">
              <button className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg" onClick={() => setPreview(null)}>Cancel</button>
              <button disabled={!rows.length || !destinationGroup} className={workflowButton} onClick={() => commit(false, rows, true)}>Save all as Incomplete</button>
              <button disabled={!selected.length || !destinationGroup} className={workflowButton} onClick={() => commit(false, rows.filter(p => selected.includes(p.id)))}>Save Selected ({selected.length})</button>
              <button disabled={!rows.length || !destinationGroup} className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40" onClick={() => commit()}>Save All ({rows.length})</button>
            </div>
          </div>
        </div>
      </>}
    </div>
  </div>;
};
