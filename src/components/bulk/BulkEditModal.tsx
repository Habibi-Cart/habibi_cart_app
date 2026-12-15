import { useShallow } from 'zustand/react/shallow';
import React, { useMemo, useRef, useState } from 'react';
import { CollectionPagination, useCollectionPage } from '../common/CollectionPagination';
import { X, Edit3, Sparkles, Mail, UserRound, MapPin, CaseSensitive, Check, Phone } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import { bindPaymentCard, paymentFields } from '../../utils/profileIdentity';
import { billingContactConflicts, mergeProfileUpdates } from '../../utils/profileUpdates';
import { BULK_BILLING_FIELDS, bulkEditSummary, bulkRenameName, describeBulkPlan, emptyBulkEditForm, planBulkEdit, confirmBulkAddressCorrections, type BulkEditForm, type BulkJig, type BulkRenameMode } from '../../utils/bulkEdit';
import { ShippingNameControls } from '../profiles/ShippingNameControls';
import { hasNameControls } from '../../utils/nameControls';
import { profileSaveReasons } from '../../utils/profileWorkflow';
import { manualAddressWarning, confirmManualAddressCorrection } from '../../utils/manualAddressCorrection';
import type { BulkEditPlan } from '../../utils/bulkEdit';
import type { Profile, CardReference } from '../../types';
import { US_STATES } from '../../data/regions';
import { useGenerationPreference } from './useGenerationPreference';

const field = 'h-8 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/30';
const label = 'block space-y-1 text-[11px] font-medium text-slate-500 dark:text-slate-400';
const segment = (active: boolean) => `flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${active ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs' : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`;

export const BulkEditModal: React.FC = () => {
  const open = useProfileStore(s => s.bulkEditModalOpen && s.selectedProfileIds.length > 0);
  return open ? <BulkEditForm /> : null;
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-2.5">
    <h4 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">{title}</h4>
    {children}
  </section>
);

const TOOLS: { id: BulkJig; icon: typeof Mail; title: string; description: string }[] = [
  { id: 'address', icon: MapPin, title: 'Jig addresses', description: 'Next unused suffix, spacing or unit format; real units are kept.' },
  { id: 'name', icon: UserRound, title: 'Jig names', description: 'Varies the recipient name; billing identity is kept.' },
  { id: 'email', icon: Mail, title: 'Jig emails', description: 'Gmail dot and +tag variations; other providers are left alone.' },
  { id: 'phone', icon: Phone, title: 'Jig phones', description: 'Keeps the area code and randomizes the other 7 digits.' },
  { id: 'normalize', icon: CaseSensitive, title: 'Clean up names', description: 'Fixes capitalisation and extra spaces.' },
  { id: 'suffix', icon: Sparkles, title: 'Standardize suffixes', description: 'Street → St, Avenue → Ave, without adding units.' }
];
const RENAME_MODES: [BulkRenameMode, string][] = [['keep', 'Keep'], ['numbered', 'Text + number'], ['email', 'Email'], ['fullName', 'Full name']];

const BulkEditForm: React.FC = () => {
  const { setBulkEditModalOpen, selectedProfileIds, profiles, cards, savedLists, bulkUpdateProfiles, showToast } = useProfileStore(useShallow(s => ({ setBulkEditModalOpen: s.setBulkEditModalOpen, selectedProfileIds: s.selectedProfileIds, profiles: s.profiles, cards: s.cards, savedLists: s.savedLists, bulkUpdateProfiles: s.bulkUpdateProfiles, showToast: s.showToast })));
  const [nameJigStyle, setNameJigStyle] = useGenerationPreference('nameJigStyle');
  const [form, setForm] = useState<BulkEditForm>(emptyBulkEditForm);
  const [jigs, setJigs] = useState<BulkJig[]>([]);
  const [cardId, setCardId] = useState('keep');
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ plan: BulkEditPlan; sources: Profile[]; vault: CardReference[]; incomplete: boolean } | null>(null);
  const [approvedAddresses, setApprovedAddresses] = useState<Set<string>>(new Set());
  const close = () => setBulkEditModalOpen(false);
  const patch = (changes: Partial<BulkEditForm>) => setForm(prev => ({ ...prev, ...changes }));
  const toggleJig = (id: BulkJig) => setJigs(prev => prev.includes(id) ? prev.filter(j => j !== id) : [...prev, id]);

  const selected = useMemo(() => new Set(selectedProfileIds), [selectedProfileIds]);
  const targets = useMemo(() => profiles.filter(p => selected.has(p.id)), [profiles, selected]);
  const targetMap = useMemo(() => new Map(targets.map(p => [p.id, p])), [targets]);
  const groupId = targets[0]?.groupId;
  const plural = `${targets.length} profile${targets.length === 1 ? '' : 's'}`;
  const summary = [...bulkEditSummary(form, jigs), ...(cardId !== 'keep' ? [cardId === 'none' ? 'remove card' : 'card'] : [])];
  const cardUse = (id: string) => profiles.filter(p => p.cardId === id && p.groupId === groupId).length;
  const gmailCount = targets.filter(p => /@(gmail|googlemail)\.com$/i.test(p.email.trim())).length;
  const reviewEntries = useMemo(() => [...(review?.plan.updates.values() ?? [])], [review?.plan.updates]);
  const reviewSources = useMemo(() => new Map(review?.sources.map(p => [p.id, p])), [review?.sources]);
  const correctionIds = useMemo(() => new Set(review?.plan.addressCorrectionIds), [review?.plan.addressCorrectionIds]);
  const validationCache = useRef(new WeakMap<Profile, { before?: Profile; cards: CardReference[]; approved: boolean; warning?: string; reasons: string[] }>());
  const reviewChecks = useMemo(() => new Map(reviewEntries.map(p => {
    const before = reviewSources.get(p.id), approved = approvedAddresses.has(p.id);
    let cached = validationCache.current.get(p);
    if (!cached || cached.before !== before || cached.cards !== cards || cached.approved !== approved) {
      const warning = correctionIds.has(p.id) ? manualAddressWarning(before, p) : undefined;
      const checked = warning && approved ? confirmManualAddressCorrection(before, p) : p;
      cached = { before, cards, approved, warning, reasons: warning && !approved ? [] : profileSaveReasons(checked, cards, before) };
      validationCache.current.set(p, cached);
    }
    return [p.id, cached] as const;
  })), [reviewEntries, reviewSources, correctionIds, approvedAddresses, cards]);
  const reviewPage = useCollectionPage(reviewEntries.length, review?.sources);
  const errorRows = reviewEntries.flatMap((p, index) => reviewChecks.get(p.id)!.reasons.length ? [index] : []);
  const pendingCorrections = [...reviewChecks.values()].filter(check => check.warning && !check.approved).length;

  /** Review independent names first; shared store validation saves the entire batch atomically. */
  const apply = (incomplete = review?.incomplete ?? false) => {
    if (!summary.length || !targets.length) return;
    setError('');
    if (review && (JSON.stringify(review.sources) !== JSON.stringify(targets) || JSON.stringify(review.vault) !== JSON.stringify(cards))) { setError('Profiles or Card Vault changed after review. Go back and preview the changes again.'); return; }
    let plan: BulkEditPlan;
    try { plan = review?.plan ?? planBulkEdit(form, jigs, targets, profiles, nameJigStyle); } catch (e) { setError((e as Error).message); return; }
    if (plan.addressCorrectionIds.length && cardId !== 'keep') { setError('Review delivery-location corrections separately from changing cards. Existing card assignments will be retained.'); return; }
    const card = cards.find(c => c.id === cardId);
    const assigned = (p: typeof targets[number]) => {
      if (cardId === 'keep') {
        const original = targetMap.get(p.id)!;
        const payment = Object.fromEntries(paymentFields.map(key => [key, original[key]]));
        return { ...p, ...payment, ...(p.coreIdentity ? { coreIdentity: { ...p.coreIdentity, payment: { ...(original.coreIdentity?.payment ?? payment) } } } : {}) };
      }
      const bound = bindPaymentCard(p, cardId === 'none' ? undefined : card);
      if (form.billing !== 'set') return bound;
      // Keep existing card/address loading, then retain only explicitly edited billing contact fields.
      const contact = Object.fromEntries((['billingFirstName', 'billingLastName', 'billingPhone'] as const).filter(key => form.billingValues[key]?.trim()).map(key => [key, p[key]]));
      return mergeProfileUpdates(bound, contact);
    };
    if ((hasNameControls(form.names) || plan.addressCorrectionIds.length) && !review) {
      setApprovedAddresses(new Set());
      setReview({ plan: { ...plan, updates: new Map([...plan.updates].map(([id, p]) => [id, assigned(p)])) }, sources: targets, vault: cards, incomplete }); return;
    }
    try { if (review) plan = confirmBulkAddressCorrections(plan, review.sources, approvedAddresses); } catch (e) { setError((e as Error).message); return; }
    const updates = new Map([...plan.updates].map(([id, p]) => [id, { ...(review ? p : assigned(p)), ...(incomplete ? { status: 'incomplete' as const } : {}) }]));
    if (!incomplete && form.billing === 'set') {
      const conflicts = [...updates.values()].flatMap(p => billingContactConflicts(p, cards.find(card => card.id === p.cardId), targetMap.get(p.id)));
      if (conflicts.length) { const message = [...new Set(conflicts)].join(' '); setError(message); showToast(message); return; }
    }
    const failure = bulkUpdateProfiles(targets.map(p => p.id), p => updates.get(p.id) ?? p);
    if (failure) { setError(`${failure} No profiles were changed. ${failure.startsWith('Unable to save') ? 'The review is retained. Retry when storage is available.' : 'Save all as Incomplete to retain unfinished work.'}`); return; }
    showToast(describeBulkPlan(plan, targets.length));
    close();
  };

  const stateSelect = (value: string, onChange: (value: string) => void, aria: string) => (
    <select aria-label={aria} className={field} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">Keep current</option>
      {US_STATES.map(s => <option key={s}>{s}</option>)}
    </select>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label="Bulk Edit Profiles" onKeyDown={e => { if (e.key === 'Escape') close(); }} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl animate-in">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Edit3 className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">Edit {plural}</h3>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{targets.slice(0, 6).map(p => p.profileName).join(', ')}{targets.length > 6 ? ` +${targets.length - 6} more` : ''}</p>
            </div>
          </div>
          <button type="button" aria-label="Close bulk edit" onClick={close} className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-slate-700/60 dark:hover:text-slate-300"><X className="h-4 w-4" /></button>
        </div>

        {!review && <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[1fr_290px]">
          <div className="space-y-5 p-5">
            <p className="text-xs text-slate-500 dark:text-slate-400">Fill in only what you want to change, pick any jig tools on the right, then Apply. Blank shared fields keep the current value; shipping names use their own Keep, Set and List actions.</p>

            <Section title="Profile names">
              <div role="radiogroup" aria-label="Profile names" className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                {RENAME_MODES.map(([mode, text]) => <button key={mode} type="button" role="radio" aria-checked={form.rename.mode === mode} className={segment(form.rename.mode === mode)} onClick={() => patch({ rename: { ...form.rename, mode } })}>{text}</button>)}
              </div>
              {form.rename.mode === 'numbered' && <div className="grid grid-cols-[1fr_80px_80px] gap-2">
                <label className={label}>Starts with<input aria-label="Name prefix" autoFocus className={field} placeholder="e.g. Nike-" value={form.rename.prefix} onChange={e => patch({ rename: { ...form.rename, prefix: e.target.value } })} /></label>
                <label className={label}>First #<input aria-label="Start number" type="number" min={0} className={field} value={form.rename.start} onChange={e => patch({ rename: { ...form.rename, start: Math.max(0, parseInt(e.target.value) || 0) } })} /></label>
                <label className={label}>Digits<input aria-label="Padding digits" type="number" min={0} max={6} className={field} value={form.rename.padding} onChange={e => patch({ rename: { ...form.rename, padding: Math.min(6, Math.max(0, parseInt(e.target.value) || 0)) } })} /></label>
                {form.rename.prefix.trim() && <p className="col-span-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">{[0, 1, 2].slice(0, targets.length).map(i => bulkRenameName(form.rename, i)).join(', ')}{targets.length > 3 ? ` … ${bulkRenameName(form.rename, targets.length - 1)}` : ''}</p>}
              </div>}
              {(form.rename.mode === 'email' || form.rename.mode === 'fullName') && <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Each profile is named after its {form.rename.mode === 'email' ? 'email' : 'shipping first and last name'} (e.g. <span className="font-mono">{form.rename.mode === 'email' ? targets[0]?.email : [targets[0]?.shippingFirstName, targets[0]?.shippingLastName].filter(Boolean).join(' ')}</span>) and keeps following it when that changes. A name already used in the group gets a number added.
              </p>}
            </Section>

            <Section title="Shipping names"><ShippingNameControls value={form.names} onChange={names => patch({ names })} lists={savedLists} quantity={targets.length} /></Section>

            <Section title="Shipping & contact">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <label className={`${label} col-span-2`}>Address line 2
                  <span className="flex items-center gap-2">
                    <input aria-label="Address line 2" className={field} disabled={form.clearAddress2} placeholder="Keep current" value={form.shippingAddress2} onChange={e => patch({ shippingAddress2: e.target.value })} />
                    <span className="flex shrink-0 items-center gap-1 font-normal"><input type="checkbox" aria-label="Clear address line 2" checked={form.clearAddress2} onChange={e => patch({ clearAddress2: e.target.checked })} />Clear</span>
                  </span>
                </label>
                <label className={`${label} col-span-2`}>City<input aria-label="City" className={field} placeholder="Keep current" value={form.shippingCity} onChange={e => patch({ shippingCity: e.target.value })} /></label>
                <label className={label}>State{stateSelect(form.shippingState, v => patch({ shippingState: v }), 'State')}</label>
                <label className={label}>ZIP<input aria-label="ZIP" className={field} placeholder="Keep" value={form.shippingZip} onChange={e => patch({ shippingZip: e.target.value })} /></label>
                <label className={label}>Country<input aria-label="Country" maxLength={2} className={field} placeholder="Keep" value={form.shippingCountry} onChange={e => patch({ shippingCountry: e.target.value })} /></label>
                <label className={label}>Phone<input aria-label="Phone" type="tel" className={field} placeholder="Keep" value={form.shippingPhone} onChange={e => patch({ shippingPhone: e.target.value })} /></label>
                <label className={`${label} col-span-2`}>Account password<input aria-label="Account password" type="password" className={field} placeholder="Keep current" value={form.password} onChange={e => patch({ password: e.target.value })} /></label>
                <div className={`${label} col-span-2`}>One checkout per profile
                  <div className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                    {(['keep', 'yes', 'no'] as const).map(v => <button key={v} type="button" className={segment(form.onlyOneCheckout === v)} onClick={() => patch({ onlyOneCheckout: v })}>{v === 'keep' ? 'Keep' : v === 'yes' ? 'On' : 'Off'}</button>)}
                  </div>
                </div>
              </div>
            </Section>

            <Section title="Payment & billing">
              <label className={label}>Card
                <select aria-label="Card" className={field} value={cardId} onChange={e => setCardId(e.target.value)}>
                  <option value="keep">Keep current card</option>
                  <option value="none">Remove card</option>
                  {cards.map(c => { const used = cardUse(c.id); return <option key={c.id} value={c.id}>{c.nickname} · {c.brand} ••{c.last4}{used ? ` · used ${used}× in group` : ''}</option>; })}
                </select>
              </label>
              <div className={label}>Billing address
                <div className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                  <button type="button" className={segment(form.billing === 'keep')} onClick={() => patch({ billing: 'keep' })}>Keep</button>
                  <button type="button" className={segment(form.billing === 'shipping')} onClick={() => patch({ billing: 'shipping' })}>Same as shipping</button>
                  <button type="button" className={segment(form.billing === 'set')} onClick={() => patch({ billing: 'set' })}>Set billing</button>
                </div>
              </div>
              {form.billing === 'set' && <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700 sm:grid-cols-3">
                {BULK_BILLING_FIELDS.map(([key, text]) => <label key={key} className={`${label} ${key === 'billingAddress1' ? 'sm:col-span-2' : ''}`}>{text}
                  {key === 'billingState'
                    ? stateSelect(form.billingValues[key] || '', v => patch({ billingValues: { ...form.billingValues, [key]: v } }), `Billing ${text}`)
                    : <input aria-label={`Billing ${text}`} className={field} placeholder="Keep" value={form.billingValues[key] || ''} onChange={e => patch({ billingValues: { ...form.billingValues, [key]: e.target.value } })} />}
                </label>)}
              </div>}
            </Section>
          </div>

          <aside className="space-y-2 border-t border-slate-100 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-800/30 md:border-l md:border-t-0">
            <h4 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">Jig & clean up</h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Pick any tools; they run on all {plural} when you press Apply.</p>
            {TOOLS.map(tool => {
              const Icon = tool.icon;
              const on = jigs.includes(tool.id);
              return <div key={tool.id} className={`rounded-xl border p-2.5 transition-colors ${on ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/15 dark:border-indigo-400 dark:bg-indigo-950/40' : 'border-slate-200 bg-white hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700'}`}>
                <button type="button" role="switch" aria-checked={on} onClick={() => toggleJig(tool.id)} className="flex w-full items-start gap-2.5 text-left">
                  <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${on ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400'}`}>{on ? <Check className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}</span>
                  <span className="min-w-0">
                    <span className={`block text-xs font-semibold ${on ? 'text-indigo-700 dark:text-indigo-300' : ''}`}>{tool.title}</span>
                    <span className="block text-[11px] leading-snug text-slate-500 dark:text-slate-400">{tool.description}{tool.id === 'email' && ` ${gmailCount} of ${targets.length} are Gmail.`}</span>
                  </span>
                </button>
                {tool.id === 'name' && on && <div className="mt-2 flex rounded-lg bg-white/70 p-0.5 dark:bg-slate-800">
                  <button type="button" className={segment(nameJigStyle === 'smart')} onClick={() => setNameJigStyle('smart')} title="Daniel → Dan, Danny, David, Derek; surname swaps to same initial">Smart</button>
                  <button type="button" className={segment(nameJigStyle === 'family')} onClick={() => setNameJigStyle('family')} title="Daniel → Dan, Danny; surname swaps to same initial">Nicknames</button>
                  <button type="button" className={segment(nameJigStyle === 'initial')} onClick={() => setNameJigStyle('initial')} title="Dan Hatab → David Harrison">Same initials</button>
                </div>}
              </div>;
            })}
          </aside>
        </div>}

        {review && <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          <h4 className="text-sm font-semibold">{review.plan.addressCorrectionIds.length ? 'Review delivery-location corrections' : 'Review shipping names'}</h4>
          <p className="text-xs text-slate-500">Rows follow the library order. Review and correct each proposal below. Delivery-location changes require individual confirmation. Each profile keeps its group. Saving validates the whole selection; no partial writes.</p>
          <p role="status" className="text-xs text-slate-500">Reviewing all {reviewEntries.length} profiles. {errorRows.length} profiles have validation errors; {pendingCorrections} delivery-location corrections await confirmation. Unconfirmed corrections are checked after confirmation. Saving revalidates the entire batch.</p>
          {!!errorRows.length && <button type="button" className={field} onClick={() => reviewPage.setPage(Math.floor((errorRows.find(index => index >= reviewPage.end) ?? errorRows[0]) / 50))}>Review next profile with errors</button>}
          <CollectionPagination {...reviewPage} label="proposals" />
          <button type="button" className={field} onClick={() => { setReview(null); setError(''); }}>Back to bulk settings</button>
          {reviewEntries.slice(reviewPage.start, reviewPage.end).map((p, offset) => { const index = reviewPage.start + offset; return (<div key={p.id} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-xs font-medium">{index + 1}. {p.profileName} ? {p.shippingName}</p>
            {hasNameControls(form.names) && <div className="grid grid-cols-2 gap-2">{(['shippingFirstName', 'shippingLastName'] as const).map(key => <label key={key} className={label}>{key === 'shippingFirstName' ? 'First name' : 'Last name'}<input aria-label={`${key === 'shippingFirstName' ? 'First' : 'Last'} name proposal ${index + 1}`} className={field} value={p[key]} onChange={e => {
              const updates = new Map(review.plan.updates); updates.set(p.id, mergeProfileUpdates(p, { [key]: e.target.value })); setReview({ ...review, plan: { ...review.plan, updates } });
            }} /></label>)}</div>}
            {correctionIds.has(p.id) && <>
              <label className={label}>Proposed address line 2<input aria-label={`Address line 2 proposal ${index + 1}`} className={field} value={p.shippingAddress2 || ''} onChange={e => {
                const updates = new Map(review.plan.updates); updates.set(p.id, { ...p, shippingAddress2: e.target.value });
                setReview({ ...review, plan: { ...review.plan, updates } }); setApprovedAddresses(previous => { const next = new Set(previous); next.delete(p.id); return next; });
              }} /></label>
              {!!reviewChecks.get(p.id)!.warning && <div className="space-y-2">
                <p className="whitespace-pre-wrap text-xs text-amber-700 dark:text-amber-300">{reviewChecks.get(p.id)!.warning}</p>
                <label className="flex gap-2 text-xs"><input type="checkbox" aria-label={`Confirm address correction ${index + 1}`} checked={approvedAddresses.has(p.id)} onChange={e => setApprovedAddresses(previous => { const next = new Set(previous); e.target.checked ? next.add(p.id) : next.delete(p.id); return next; })} />I confirm this delivery-location correction. Billing and saved cards will be retained.</label>
              </div>}
            </>}
            {reviewChecks.get(p.id)!.reasons.map(reason => <p key={reason} className="text-xs text-red-600 dark:text-red-400">{reason}</p>)}
          </div>); })}
        </div>}
        {error && <p role="alert" className="px-5 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-5 py-3 text-xs dark:border-slate-800 dark:bg-slate-800/50">
          <p className="min-w-0 flex-1 text-slate-500 dark:text-slate-400">{summary.length ? <>Will <strong className="text-slate-800 dark:text-slate-100">{summary.join(', ')}</strong> on {plural}. Undo reverses it.</> : 'Nothing selected yet. Move, copy or delete from the selection bar or by right-clicking a profile.'}</p>
          <div className="flex gap-2">
            <button type="button" onClick={close} className="rounded-lg px-3.5 py-1.5 font-medium text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-700/60">Cancel</button>
            <button type="button" disabled={!summary.length || (hasNameControls(form.names) && !review)} onClick={() => apply(true)} className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">Save all as Incomplete</button>
            <button type="button" disabled={!summary.length} onClick={() => apply()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40"><Check className="h-3.5 w-3.5" />{review ? review.incomplete ? 'Save reviewed changes as Incomplete' : 'Save reviewed changes' : hasNameControls(form.names) ? 'Preview name changes' : `Apply to ${plural}`}</button>
          </div>
        </div>
      </div>
    </div>
  );
};
