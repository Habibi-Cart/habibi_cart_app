import {AddressJigSettings} from './AddressJigSettings';
import {planAddressBatch} from '../../utils/propertyAddress';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Sparkles, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { createAddressJigConfiguration, createProfileConfiguration, withWizardNameControls, creationNameSummary, isAddressJigBatch, updateConfiguration, configurationErrors, configurationWarnings, profileNamePreview, paymentCards, prepareConfiguredProfiles, completeConfiguredProfiles, type PreparedProfileCreation, type ProfileCreationConfiguration, type ConfigurationPatch } from '../../utils/profileCreation';
import { detectAddressType, type ShippingFields } from '../../utils/shippingValidation';
import { emailListErrors, formatAccount, parseQuickEmails, validateQuickEmails } from '../../utils/quickGeneration';
import { emailLists, unusedSavedAccounts } from '../../utils/savedLibrary';
import { planSavedAddressJigs, shortageOutcome, type ShortageChoice } from '../../utils/addressJigBatch';
import { MAX_ADDRESS_JIG_PROFILES } from '../../utils/generationLimits';
import { AddressJigPicker } from './AddressJigPicker';
import { PRESET_COLORS } from '../groups/groupActions';
import type { Group } from '../../types';
import { PaymentReferenceEditor } from '../cards/PaymentReferenceEditor';
import { useDialogAccessibility } from './useDialogAccessibility';
import { US_STATES } from '../../data/regions';
import { formatPhoneInput, phoneAreaCode } from '../../utils/phoneNumbers';
import { cleanDomainName } from '../../utils/batchProfileGenerator';
import { jigCatchAllEmail } from '../../utils/jigEngine';
import type { CardReference } from '../../types';
import { componentAddressFormats } from '../../utils/componentAddressGeneration';
import { fiveDigitZip, lookupCityZips, lookupZipLocation, preloadZipLocations } from '../../data/zipLookup';
import { AddressCardAssignmentPanel } from './AddressCardAssignmentPanel';
import { addressCardCoverage, savedAddressCardIds } from '../../utils/addressCardAssignments';
import { CreationNameControls } from './CreationNameControls';
import {planCreationNames} from '../../utils/creationNameSettings';
import { ShippingZipSuggestions } from './ShippingZipSuggestions';
import { nextSuggestedZip, type ZipAutofillState } from '../../utils/shippingZipAutofill';

const input = 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';
const button = 'rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40';
const primary = 'inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40';
const steps = ['Group & method', 'Emails', 'Names', 'Shipping', 'Payment', 'Billing', 'Settings review'];
/** Jigging saved addresses names some steps differently; the shipping step becomes Addresses. */
const jigSteps = ['Group & naming', 'Emails', 'Names', 'Addresses', 'Payment', 'Billing', 'Settings review'];
const randomSteps = ['Generation method', 'Quantity', 'Confirmation'];
/** The group the wizard creates on Generate. */
const NEW_GROUP = '__new__';
type WizardStep = number | 'random-quantity' | 'random-confirmation' | 'address-shortage' | 'advanced-warning' | 'resource-shortage';
type Config = ProfileCreationConfiguration;

export function ShippingConfigurationFields({ value, onChange, prefix = 'Shipping', zipOwnership }: { value: ShippingFields; onChange: (value: ShippingFields) => void; prefix?: string; zipOwnership?: React.MutableRefObject<ZipAutofillState> }) {
  const fields: [keyof ShippingFields, string][] = [['address1', 'Street address'], ['address2', 'Apartment / unit'], ['city', 'City'], ['state', 'State'], ['zip', 'Postal code'], ['country', 'Country code'], ['phone', 'Phone']];
  const shipping = prefix === 'Shipping';
  const localOwnership = useRef<ZipAutofillState>({ kind: 'untouched' });
  const ownership = zipOwnership ?? localOwnership;
  const latest = useRef({ value, onChange }); latest.current = { value, onChange };
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  const acceptShipping = (patch: Partial<ShippingFields>) => {
    if (['city', 'state', 'zip', 'country'].some(key => key in patch)) revision.current++;
    const next = { ...latest.current.value, ...patch };
    latest.current = { ...latest.current, value: next }; latest.current.onChange(next);
  };
  const suggestZip = () => {
    const current = latest.current.value, token = revision.current;
    if (!shipping || current.country.trim().toUpperCase() !== 'US' || !current.city.trim() || !current.state.trim()) return;
    lookupCityZips(current.city, current.state).then(matches => {
      const live = latest.current.value;
      if (revision.current !== token || live.country !== current.country || live.city !== current.city || live.state !== current.state || live.zip !== current.zip) return;
      const zip = nextSuggestedZip(live, ownership.current, matches);
      if (zip !== undefined) { ownership.current = zip ? { kind: 'automatic', zip } : { kind: 'untouched' }; acceptShipping({ zip }); }
    }).catch(() => { /* Suggestions show lookup failures; manual entry remains available. */ });
  };
  const change = (key: keyof ShippingFields, raw: string) => {
    const current = shipping ? latest.current.value : value;
    const v = key === 'phone' ? formatPhoneInput(raw, current.country) : key === 'country' ? raw.toUpperCase() : raw;
    const next = { ...current, [key]: v };
    if (shipping) {
      if (key === 'zip') ownership.current = { kind: 'manual' };
      acceptShipping({ [key]: v });
      if (key === 'city' || key === 'state' || key === 'country') suggestZip();
    } else {
      // Preserve the existing billing-editor behavior; Phase 2B changes shipping only.
      onChange(next);
      if (key === 'zip' && next.country.toUpperCase() === 'US' && fiveDigitZip(v)) lookupZipLocation(v).then(loc => { if (loc) onChange({ ...next, city: loc.city, state: loc.state }); });
    }
  };
  return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{fields.map(([key, title]) => {
    const className = `space-y-1 text-xs font-medium ${key === 'address1' ? 'sm:col-span-2' : ''}`;
    const blur = shipping && (key === 'city' || key === 'state') ? suggestZip : undefined;
    const control = key === 'state' && value.country.toUpperCase() === 'US' ? <select className={input} aria-label={`${prefix} ${title}`} value={value.state.toUpperCase()} onBlur={blur} onChange={e => change(key, e.target.value)}><option value="">Select state</option>{US_STATES.map(state => <option key={state} value={state}>{state}</option>)}</select> : <input className={input} aria-label={`${prefix} ${title}`} autoComplete="off" type={key === 'phone' ? 'tel' : 'text'} placeholder={key === 'zip' && value.country.toUpperCase() === 'US' ? shipping ? 'Locality suggestions below' : 'Fills city & state' : key === 'phone' && ['US', 'CA'].includes(value.country.toUpperCase()) ? '(973) 555-0123' : undefined} maxLength={key === 'country' ? 2 : undefined} value={key === 'phone' ? formatPhoneInput(value[key], value.country) : value[key]} onFocus={key === 'zip' ? preloadZipLocations : undefined} onBlur={blur} onChange={e => change(key, e.target.value)} />;
    return key === 'zip' && shipping ? <div key={key} className={className}><label className="block space-y-1">{title}{control}</label><ShippingZipSuggestions value={value} onAccept={patch => { if ('zip' in patch) ownership.current = { kind: 'manual' }; acceptShipping(patch); if ('city' in patch || 'state' in patch) suggestZip(); }} /></div> : <label key={key} className={className}>{title}{control}</label>;
  })}</div>;
}

function Choice({ title, active, onClick, children, compact = false }: { title: string; active: boolean; onClick: () => void; children?: React.ReactNode; compact?: boolean }) {
  return <button type="button" aria-pressed={active} className={`rounded-xl border ${compact ? 'p-2.5' : 'p-4'} text-left transition-colors ${active ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40' : 'border-slate-200 dark:border-slate-700 hover:border-indigo-400'}`} onClick={onClick}><span className={`block ${compact ? 'text-xs' : 'text-sm'} font-semibold`}>{title}</span>{children && <span className="mt-1 block text-xs leading-relaxed text-slate-500 dark:text-slate-400">{children}</span>}</button>;
}
export function ProfileCreationWizard() {
  const open = useProfileStore(s => s.bulkModalOpen);
  return open ? <WizardForm /> : null;
}
function WizardForm() {
  const { groups, filterGroupId, cards, profiles, setBulkModalOpen, stagePreview, savedAddresses, savedLists, wizardMode } = useProfileStore(useShallow(s => ({
    groups: s.groups,
    filterGroupId: s.filterGroupId,
    cards: s.cards,
    profiles: s.profiles,
    setBulkModalOpen: s.setBulkModalOpen,
    stagePreview: s.stagePreview,
    savedAddresses: s.savedAddresses,
    savedLists: s.savedLists,
    wizardMode: s.wizardMode
  })));
  const startGroup = groups.find(g => g.id === filterGroupId)?.id || groups[0].id;
  const [jigSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  // Saved Library's Jig Addresses opens straight on choosing addresses.
  const [config, setConfig] = useState(() => withWizardNameControls(wizardMode === 'addresses' ? createAddressJigConfiguration(startGroup, jigSeed) : createProfileConfiguration(startGroup), true));
  const [nameScope,setNameScope]=useState<'all'|'address'>('all');
  const [nameAddressId,setNameAddressId]=useState('');
  const shippingZipOwnership = useRef<ZipAutofillState>({ kind: 'untouched' });
  const paymentModeTouched = useRef(false);
  const [step, setStep] = useState<WizardStep>(() => wizardMode === 'addresses' ? 3 : 0);
  // Address jigs chosen as a method on the first step keep that step first; from Saved Library, addresses come first.
  const [jigFromMethod, setJigFromMethod] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [returnToReview, setReturnToReview] = useState(false);
  const [error, setError] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingGeneration, setPendingGeneration] = useState<PreparedProfileCreation | null>(null);
  const running = useRef(false);
  /** A group created on Generate; removed again if the wizard is closed before anything is saved to it. */
  const createdGroup = useRef<string | undefined>(undefined);
  const close = () => {
    if (running.current) return;
    const created = createdGroup.current, live = useProfileStore.getState();
    if (created && !live.preview && !live.profiles.some(p => p.groupId === created)) useProfileStore.setState({ groups: live.groups.filter(g => g.id !== created) });
    setBulkModalOpen(false);
  };
  const dialog = useDialogAccessibility(close, step);
  const patch = (change: ConfigurationPatch) => { setConfig(c => updateConfiguration(c, change)); setError([]); };
  const section = <K extends keyof Config>(key: K, value: Config[K]) => patch({ section: key, value } as ConfigurationPatch);
  const edit = (target: number) => { setPendingGeneration(null); setReturnToReview(true); setStep(target); setError([]); };
  const jigMode = isAddressJigBatch(config);
  const order = jigMode ? (jigFromMethod ? [0, 3, 1, 2, 4, 5, 6] : [3, 0, 1, 2, 4, 5, 6]) : [0, 1, 2, 3, 4, 5, 6];
  const stepNames = jigMode ? jigSteps : steps;
  const groupProfiles = useMemo(() => profiles.filter(p => p.groupId === config.groupId), [profiles, config.groupId]);
  const jigPlan = useMemo(() => jigMode ? planSavedAddressJigs(config.addressJigs!, groupProfiles) : undefined, [jigMode, config.addressJigs, groupProfiles]);
  const namePlan=useMemo(()=>jigMode&&config.names.independent?planCreationNames(config.names,config.quantity,jigPlan?.rows,()=>0.5,groupProfiles.map(p=>p.shippingName)):undefined,[jigMode,config.names,config.quantity,jigPlan,groupProfiles]);
  const previewQuantity=config.names.allowPartial&&namePlan&&!namePlan.errors.length?namePlan.rows.length:config.quantity;
  // The profile count follows the chosen addresses.
  useEffect(() => { if (jigPlan && jigPlan.total !== config.quantity) setConfig(c => ({ ...c, quantity: jigPlan.total })); }, [jigPlan?.total]);
  const pendingGroup: Group | undefined = config.groupId === NEW_GROUP ? { id: NEW_GROUP, name: newGroupName.trim() || 'New group', color: '', createdAt: '' } : undefined;
  const groupStepErrors = () => [
    ...(config.groupId === NEW_GROUP
      ? (!newGroupName.trim() ? ['Enter a name for the new group.'] : groups.some(g => g.name.trim().toLowerCase() === newGroupName.trim().toLowerCase()) ? ['A group with this name already exists. Choose it from the list instead.'] : [])
      : groups.some(group => group.id === config.groupId) ? [] : ['Choose an existing destination group.']),
    ...(config.naming.mode === 'custom' && !config.naming.text.trim() ? ['Enter the text to start each profile name with.'] : [])
  ];
  /** Creates the new group, if one was asked for, right before generating. */
  const ensureGroup = (): string => {
    if (config.groupId !== NEW_GROUP) return config.groupId;
    const created = useProfileStore.getState().addGroup(newGroupName.trim(), PRESET_COLORS[groups.length % PRESET_COLORS.length]);
    createdGroup.current = created.id;
    setConfig(c => ({ ...c, groupId: created.id }));
    return created.id;
  };
  const switchToAddressJigs = () => {
    shippingZipOwnership.current = { kind: 'untouched' };
    setConfig(c => ({ ...withWizardNameControls(createAddressJigConfiguration(c.groupId, jigSeed), true), naming: c.naming }));
    setJigFromMethod(true); setError([]);
  };
  // Saved Emails: the first emails of the chosen list that no profile in the destination group uses yet.
  const savedEmailLists = emailLists(savedLists);
  const savedList = config.email.mode === 'saved' ? savedEmailLists.find(list => list.id === config.email.listId) : undefined;
  const unusedSaved = savedList ? unusedSavedAccounts(savedList, config.groupId, profiles) : [];
  const savedEmails = config.email.mode === 'saved' ? validateQuickEmails(config.email.text).emails : [];
  const pickSavedEmails = (listId: string | undefined, quantity: number) => {
    const list = savedEmailLists.find(l => l.id === listId);
    const count = Number.isFinite(quantity) && quantity > 0 ? Math.min(quantity, jigMode ? MAX_ADDRESS_JIG_PROFILES : 50) : 0;
    // Saved passwords travel with their emails (email:password) and fill each profile's account password.
    const accounts = list ? unusedSavedAccounts(list, config.groupId, profiles).slice(0, count) : [];
    patch({ section: 'email', value: { mode: 'saved', listId: list?.id, text: accounts.map(formatAccount).join('\n') } });
    // With address jigs the addresses set the count; fewer emails is handled before generating.
    if (!jigMode) section('quantity', quantity);
  };
  // Another destination group, or another number of jigged profiles, changes which emails are used.
  useEffect(() => { if (config.email.mode === 'saved') pickSavedEmails(config.email.listId, config.quantity); }, [config.groupId, jigMode ? config.quantity : 0]);
  const chooseMethod = (method: Config['method']) => {
    if (jigMode) { shippingZipOwnership.current = { kind: 'untouched' }; setConfig(c => ({ ...withWizardNameControls(createProfileConfiguration(c.groupId), true), naming: c.naming, method })); setJigFromMethod(false); setError([]); return; }
    section('method', method);
  };
  const next = () => {
    if (typeof step !== 'number') return;
    const errors = step === 0 ? groupStepErrors() : configurationErrors(config, groups, cards, profiles, step);
    if (errors.length) { setError(errors); return; }
    setError([]);
    setStep(step === 0 && config.method === 'random' && !jigMode ? 'random-quantity' : returnToReview ? 6 : order[order.indexOf(step) + 1]);
    setReturnToReview(false);
  };
  const confirmRandom = () => {
    const clean = { ...createProfileConfiguration(config.groupId), quantity: config.quantity, naming: config.naming };
    // A new group is only created when the profiles are, so it counts as existing here.
    const errors = configurationErrors(clean, pendingGroup ? [...groups, pendingGroup] : groups, [], profiles, 0);
    if (errors.length) { setError(errors); return; }
    setError([]); setStep('random-confirmation');
  };
  const createRandom = async () => {
    if (running.current) return;
    running.current = true; setBusy(true); setError([]);
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      useProfileStore.getState().createRandomProfiles(config.quantity, ensureGroup(), config.naming);
    } catch (e) { setError([e instanceof Error ? e.message : 'Profiles could not be created. Try again.']); }
    finally { running.current = false; setBusy(false); }
  };
  const back = () => {
    setError([]);
    if (step === order[0]) { close(); return; }
    if (step === 'advanced-warning') { setStep('address-shortage'); return; }
    if (step === 'address-shortage' || step === 'resource-shortage') { setStep(6); return; }
    setStep(step === 'random-confirmation' ? 'random-quantity' : step === 'random-quantity' ? 0 : returnToReview ? 6 : order[order.indexOf(step as number) - 1]);
    setReturnToReview(false);
  };
  // Address jigs with fewer supplied emails or cards than profiles: ask what to do with the rest first.
  const emailSupply = config.email.mode === 'random' || config.email.mode === 'catchall' ? null : new Set(parseQuickEmails(config.email.text).map(e => e.toLowerCase())).size;
  const cardSupply = config.payment.mode === 'later' || config.payment.mode === 'address' ? null : paymentCards(config, cards).length;
  const shortEmails = jigMode && emailSupply !== null && emailSupply < previewQuantity;
  const shortCards = jigMode && cardSupply !== null && cardSupply < previewQuantity;
  const shortage = config.shortage ?? { emails: 'wait' as ShortageChoice, cards: 'wait' as ShortageChoice };
  const outcome = shortageOutcome(previewQuantity || 0, emailSupply, cardSupply, shortage);
  const generate = async () => {
    if (running.current) return;
    const live = useProfileStore.getState();
    // A new group is created only once everything else checks out.
    const liveGroups = pendingGroup ? [...live.groups, pendingGroup] : live.groups;
    const errors = configurationErrors(config, liveGroups, live.cards, live.profiles);
    if (errors.length) { setError(errors); return; }
    if ((shortEmails || shortCards) && step === 6) { setError([]); setStep('resource-shortage'); return; }
    running.current = true; setBusy(true); setError([]);
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const groupId = ensureGroup();
      const current = useProfileStore.getState();
      const ready = { ...config, groupId };
      const prepared = prepareConfiguredProfiles(ready,current.groups,current.cards,current.profiles);
      if (prepared.standardPlan?.remaining) { setPendingGeneration(prepared); setStep('address-shortage'); return; }
      const drafts = completeConfiguredProfiles(prepared,current.groups,current.cards,current.profiles);
      stagePreview(drafts, groupId, 'new', false, ready.quantity, createdGroup.current);
      setBulkModalOpen(false);
    } catch (e) { setError([e instanceof Error ? e.message : 'Generation failed. Review the configuration.']); }
    finally { running.current = false; setBusy(false); }
  };
  const finishPendingGeneration = async (allowAdvanced: boolean) => {
    if (!pendingGeneration || running.current) return;
    running.current=true; setBusy(true); setError([]);
    try {
      await new Promise(resolve=>setTimeout(resolve,0));
      const live=useProfileStore.getState();
      const drafts=completeConfiguredProfiles(pendingGeneration,live.groups,live.cards,live.profiles,{allowAdvanced,allowPartialStandard:!allowAdvanced});
      if (!drafts.length) throw new Error('No unused supported formats remain. Go back or supply another actual address.');
      stagePreview(drafts,pendingGeneration.config.groupId,'new',false,pendingGeneration.config.quantity,createdGroup.current);
      setBulkModalOpen(false);
    } catch(e) { setError([e instanceof Error?e.message:'Generation failed. Go back and review the settings.']); }
    finally { running.current=false; setBusy(false); }
  };
  // Cards with saved billing use it; a single card without billing asks for the cardholder's billing.
  const billingForCards = (c: Config, selected: CardReference[]): Config['billing'] => {
    if (!selected.length) return c.billing.mode === 'card' ? { ...c.billing, mode: 'shipping' } : c.billing;
    if (selected.length === 1 && !selected[0].billing) return customBillingFrom(c, selected[0]);
    return { ...c.billing, mode: 'card' };
  };
  const customBillingFrom = (c: Config, card?: CardReference): Config['billing'] => {
    const [firstName = '', ...lastName] = card?.cardholderName.trim().split(/\s+/) || [];
    const saved = card?.billing ? { ...card.billing, address2: card.billing.address2 || '', phone: card.billing.phone || c.billing.phone } : {};
    return { ...c.billing, ...saved, mode: 'custom', ...(card ? { firstName, lastName: lastName.join(' ') } : {}) };
  };
  const setSavedCards = (cardIds: string[]) => {
    setConfig(c => ({ ...c, payment: { mode: 'saved', cardIds, purpose: 'real', authorized: true },
      billing: billingForCards(c, cardIds.map(id => cards.find(card => card.id === id)).filter((card): card is CardReference => !!card)) }));
    setError([]);
  };
  const toggleSavedCard = (id: string) => setSavedCards(config.payment.cardIds.includes(id) ? config.payment.cardIds.filter(x => x !== id) : [...config.payment.cardIds, id]);
  const applyNewCard = (card: CardReference, savedToVault: boolean) => {
    setConfig(c => ({ ...c, payment: savedToVault ? { mode: 'saved', cardIds: [card.id], purpose: 'real', authorized: true } : { mode: 'add', cardIds: [], purpose: 'real', authorized: true, newCard: card },
      billing: billingForCards(c, [card]) }));
    setError([]);
  };
  const choosePaymentMode = (mode: Config['payment']['mode']) => {
    paymentModeTouched.current = true;
    setConfig(c => {
      const payment = { ...c.payment, mode, newCard: mode === 'add' ? c.payment.newCard : undefined };
      return { ...c, payment, billing: mode === 'address' ? { ...c.billing, mode: 'card', shippingFallback: false } : billingForCards(c, paymentCards({ ...c, payment }, cards)) };
    });
    setError([]);
  };
  const selectedCards = paymentCards(config, cards);
  const rotation = (() => {
    const n = selectedCards.length, q = Number.isNaN(previewQuantity) ? 0 : previewQuantity;
    if (!n || !q) return '';
    if (jigMode) return n >= q ? `${q} profiles get one card each.` : `${n} card${n === 1 ? '' : 's'} for ${q} profiles. Before generating you choose: reuse them, or leave ${q - n} profiles waiting for a card.`;
    if (n === 1) return `All ${q} profile${q === 1 ? '' : 's'} use this card.`;
    if (n > q) return `${q} profiles get one card each; only the first ${q} selected cards are used.`;
    const low = Math.floor(q / n), high = Math.ceil(q / n);
    return `${q} profiles rotate across ${n} cards: each card is used by ${low === high ? low : `${low}–${high}`} profiles.`;
  })();
  const shippingFormats = componentAddressFormats(config.shipping);
  const customAddressPlan=config.shipping.mode==='custom'?planAddressBatch(config.shipping,config.quantity,profiles,config.shipping.addressJigOptions?.allowSyntheticDescriptors===true,()=>0.5,undefined,true):undefined;
  const addressCapacity = config.shipping.mode === 'custom' && !jigMode ? <div aria-label="Address formatting capacity" className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"><dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Requested',config.quantity],['Distinct representations',customAddressPlan?.distinctAvailable??0],['Can generate',customAddressPlan?.variants.length??0],['Reused representations',customAddressPlan?.reusedCount??0]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl><p className="mt-2">Distinct supported formats are used before reuse. Hypothetical house details are unverified; apartment identity is preserved.</p></div> : null;
  const group = groups.find(g => g.id === config.groupId) ?? pendingGroup;
  const cardUse = (id: string) => { let inGroup = 0, total = 0; for (const p of profiles) if (p.cardId === id) { total++; if (p.groupId === config.groupId) inGroup++; } return { inGroup, total }; };
  const namePreview = profileNamePreview(config.naming, group, profiles);
  const warnings = typeof step === 'number' && step > 0 ? configurationWarnings(config, profiles, step === 6 ? undefined : step) : [];
  const randomFlow = step === 'random-quantity' || step === 'random-confirmation';
  const addressDecision = step === 'address-shortage' || step === 'advanced-warning';
  const standardAvailable = pendingGeneration?.standardPlan?.standardCount || 0;
  const addressRemaining = (pendingGeneration?.config.quantity || 0) - standardAvailable;
  const resourceDecision = step === 'resource-shortage';
  const progress = step === 0 && !jigMode ? ['Generation method'] : randomFlow ? randomSteps : order.map(s => stepNames[s]);
  const progressIndex = step === 'random-quantity' ? 1 : step === 'random-confirmation' ? 2 : addressDecision || resourceDecision ? order.indexOf(6) : order.indexOf(step as number);
  const stepTitle = step === 'address-shortage' ? 'Standard options exhausted' : step === 'advanced-warning' ? 'Advanced jigging warning' : resourceDecision ? 'Not enough emails or cards' : step === 'random-quantity' ? 'How many random profiles?' : step === 'random-confirmation' ? 'Create all-random profiles?' : step === 0 ? (jigMode ? 'Group & profile names' : 'Choose a generation method') : step === 3 && jigMode ? 'Which saved addresses, and how many jigs each?' : stepNames[typeof step === 'number' ? step : 6];
  const jigSettings = config.addressJigs;
  const namesSummary = creationNameSummary(config.names)+(jigMode?`; ${config.addressJigs!.addresses.filter(a=>Object.keys(config.names.addressOverrides?.[a.id]??{}).length).length} addresses with overrides${config.names.allowPartial?`; reviewing ${previewQuantity} of ${config.quantity} planned profiles`:''}`:'');
  const emailsText = config.email.mode === 'random' ? 'Unique synthetic emails at example.invalid; not deliverable' : config.email.mode === 'catchall' ? `Unique catch-all emails at @${cleanDomainName(config.email.catchAllDomain || '') || 'domain'}` : config.email.mode === 'saved' ? `${savedEmails.length} saved emails from "${savedList?.name || 'a removed list'}"` : `${(jigMode ? parseQuickEmails(config.email.text) : validateQuickEmails(config.email.text).emails).length} pasted emails`;
  // Each summary is [step it edits, title, text], shown in the order the steps were taken.
  const summaries: [number, string, string][] = [
    [0, jigMode ? 'Group & naming' : 'Group & method', `${group?.name || 'Missing group'}${config.groupId === NEW_GROUP ? ' (new)' : ''} · ${jigMode ? 'Jig by Saved Addresses' : config.method === 'random' ? 'Random' : 'Jig from Emails'} · ${config.quantity} profile${config.quantity === 1 ? '' : 's'} · Names: ${config.naming.mode === 'email' ? 'same as email' : config.naming.mode === 'fullName' ? 'same as full name' : `${namePreview.slice(0, 2).join(', ')}…`}`],
    [1, 'Emails', `${emailsText}${shortEmails ? ` for ${config.quantity} profiles` : ''}`],
    [2, 'Names', namesSummary],
    [3, jigMode ? 'Addresses' : 'Shipping', jigSettings ? `${jigSettings.addresses.length} saved address${jigSettings.addresses.length === 1 ? '' : 'es'} × ${jigSettings.perAddress} jigs = ${jigPlan?.total ?? 0} profiles${jigPlan && jigPlan.total < jigPlan.requested ? ` (${jigPlan.requested - jigPlan.total} short)` : ''}${jigSettings.allowAdvanced ? ' · advanced allowed' : ''} · ${jigSettings.phone === 'jig' ? 'phones jigged in each area code' : 'saved phones'}` : config.shipping.mode === 'random' ? 'Synthetic addresses with phones in each state’s area code; unverified' : `${config.shipping.address1} ${config.shipping.address2}, ${config.shipping.city}, ${config.shipping.state} ${config.shipping.zip} · ${config.shipping.phoneMode === 'jig' ? `phones jigged in area code ${phoneAreaCode(config.shipping.phone)}` : config.shipping.phone}`],
    [4, 'Payment', config.payment.mode === 'address' ? `Address-Specific Assignment: ${config.addressJigs?.addresses.map(a => { const count = jigPlan?.addresses.find(row => row.address.id === a.id)?.planned ?? config.addressJigs!.perAddress; const coverage = addressCardCoverage(a.cardAssignment, a.id, count, cards, groupProfiles); const eligible = Math.max(0, coverage.selected - coverage.alreadyUsed); return `${a.label}: ${coverage.selected} selected, ${eligible} eligible, ${coverage.assigned}/${count} assigned${coverage.waiting ? ` (${coverage.waiting} waiting)` : ''}`; }).join('; ')}` : config.payment.mode === 'later' ? 'Assign Later' : config.payment.mode === 'add' ? (config.payment.newCard ? `${config.payment.newCard.nickname} · not saved to Card Vault` : 'Enter a new card') : `${config.payment.cardIds.map(id => { const c = cards.find(c => c.id === id); return c ? `${c.nickname} · ${c.brand} · ${c.last4}` : 'Removed card'; }).join(', ') || 'Select saved cards'}${rotation ? ` · ${rotation}` : ''}`],
    [5, 'Billing', config.billing.mode === 'shipping' ? (selectedCards.length ? "Each profile's own address under the cardholder's name (not recommended unless it is the card's billing)" : 'Use shipping address') : config.billing.mode === 'card' ? `Billing saved with each card${config.billing.shippingFallback && selectedCards.some(c => !c.billing) ? '; cards without it use the shipping address (not recommended)' : ''}` : `${config.billing.firstName} ${config.billing.lastName} · ${config.billing.address1} ${config.billing.address2}, ${config.billing.city}, ${config.billing.state} ${config.billing.zip}`]
  ];
  return <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="creation-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
    <div className={`flex max-h-[92vh] w-full ${step === 6 ? 'max-w-4xl' : 'max-w-3xl'} flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100`}>
      <header className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-slate-800"><div><h2 id="creation-title" tabIndex={-1} data-dialog-focus className="text-base font-bold outline-none">New Profile</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{jigMode ? 'Jig your saved addresses into profiles. Every draft is reviewed before anything is saved.' : step === 0 ? 'Choose random profiles or customize their details.' : randomFlow ? 'Create and add random profiles after confirmation.' : 'Configure, review, then choose which drafts to save.'}</p></div><button className={button} aria-label="Close profile creation" disabled={busy} onClick={close}><X className="h-4 w-4" /></button></header>
      <ol aria-label="Creation progress" className="flex flex-wrap gap-2 border-b border-slate-100 px-6 py-3 dark:border-slate-800">{progress.map((title, i) => <li key={title} aria-current={progressIndex === i ? 'step' : undefined} className={`rounded-full px-2 py-1 text-[10px] font-semibold ${progressIndex === i ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{i + 1}. {title}</li>)}</ol>
      <div data-wizard-content className={`min-h-0 overflow-y-auto ${step === 6 ? 'space-y-3 p-4 sm:p-5' : 'space-y-5 p-6'}`}>
        <h3 className="text-sm font-semibold">{stepTitle}</h3>
        {step === 'address-shortage' && <div className="space-y-4 rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">{[['Requested',pendingGeneration?.config.quantity],['Available formatting representations',standardAvailable],['Can generate',standardAvailable],['Unfilled',addressRemaining]].map(([label,value])=><div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
          <div className="flex flex-wrap gap-2"><button className={button} onClick={()=>{setPendingGeneration(null);setStep(1);}}>Change quantity</button><button className={button} onClick={()=>{setPendingGeneration(null);setStep(3);}}>Change source address</button><button className={button} onClick={close}>Cancel generation</button></div>
          <p className="text-xs leading-relaxed">Saved variations have been excluded. Review the available formats or reduce the quantity. Advanced mode cannot add missing address details. Everything stays in drafts until you save.</p>
          <button className={button} disabled={busy || !standardAvailable} onClick={()=>finishPendingGeneration(false)}>Review {standardAvailable} standard profiles</button>
        </div>}
        {step === 'advanced-warning' && <div className="space-y-4 rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <p className="text-sm font-semibold">Only {standardAvailable} supported formats are available.</p>
          <p className="text-xs leading-relaxed">Both modes preserve the supplied street and secondary components. No floors, rooms, units, prefixes, or delivery points are invented.</p>
          <p className="text-sm font-semibold">Formatting is not delivery verification. Advanced mode cannot fill this shortage.</p>
          <p className="text-xs">Review the available profiles, reduce the request, or supply another actual address.</p>
        </div>}
        {resourceDecision && <div className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
            <p className="text-sm font-semibold">You don't have enough {shortEmails && shortCards ? 'emails and cards' : shortEmails ? 'emails' : 'cards'} to create {previewQuantity} complete jigged profiles.</p>
            <p className="mt-1 text-xs leading-relaxed">You have {[shortEmails && `${emailSupply} email${emailSupply === 1 ? '' : 's'}`, shortCards && `${cardSupply} card${cardSupply === 1 ? '' : 's'}`].filter(Boolean).join(' and ')} for {previewQuantity} profiles. Each one goes to a single profile first: the first jig of every address, then the second, so every address is covered. Choose what happens to the rest.</p>
          </div>
          {([['emails', shortEmails, emailSupply ?? 0, 'email'], ['cards', shortCards, cardSupply ?? 0, 'card']] as const).filter(([, short]) => short).map(([key, , supply, noun]) => <fieldset key={key} className="space-y-2">
            <legend className="text-xs font-semibold capitalize">{key}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Choice title="Keep each one unique" active={shortage[key] === 'wait'} onClick={() => setConfig(c => ({ ...c, shortage: { ...shortage, [key]: 'wait' } }))}>{supply} profile{supply === 1 ? ' gets' : 's get'} their own {noun}; the other {previewQuantity - supply} wait in the Incomplete tab until you add more.</Choice>
              <Choice title={`Rotate the ${key}`} active={shortage[key] === 'rotate'} onClick={() => setConfig(c => ({ ...c, shortage: { ...shortage, [key]: 'rotate' } }))}>All {previewQuantity} get one; each {noun} is used by up to {Math.ceil(previewQuantity / Math.max(supply, 1))} profiles, which links those profiles together.</Choice>
            </div>
          </fieldset>)}
          <p role="status" className="rounded-xl bg-indigo-50 p-3 text-xs text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">Result: <strong>{outcome.complete}</strong> complete profile{outcome.complete === 1 ? '' : 's'}{outcome.waiting ? <>, <strong>{outcome.waiting}</strong> waiting as Incomplete. Add more emails or cards later, then use Fill waiting profiles in the group's Incomplete tab.</> : '.'}</p>
        </div>}
        {step === 0 && <>
          <label className="block space-y-1 text-xs font-medium">Destination group<select aria-label="Destination group" className={input} value={config.groupId} onChange={e => section('groupId', e.target.value)}>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}<option value={NEW_GROUP}>+ New group…</option></select></label>
          {config.groupId === NEW_GROUP && <label className="block space-y-1 text-xs font-medium">New group name<input aria-label="New group name" autoFocus className={input} placeholder="e.g. Target Drop 3" value={newGroupName} onChange={e => { setNewGroupName(e.target.value); setError([]); }} /><span className="block text-[11px] font-normal text-slate-500 dark:text-slate-400">The group is created when you generate the profiles.</span></label>}
          {(!jigMode || jigFromMethod) && <div className="grid gap-3 sm:grid-cols-3"><Choice title="Random" active={!jigMode && config.method === 'random'} onClick={() => chooseMethod('random')}>Choose a quantity, then confirm to create all-random profiles.</Choice><Choice title="Jig from Emails" active={!jigMode && config.method === 'custom'} onClick={() => chooseMethod('custom')}>Build profiles from your email list or catch-all and customize names, shipping, and cards.</Choice><Choice title="Jig by Saved Addresses" active={jigMode} onClick={switchToAddressJigs}>Pick addresses from Saved Library and how many profiles per address, e.g. 10 × 5 = 50 profiles.</Choice></div>}
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">Profile names</legend>
            <div role="radiogroup" aria-label="Profile names" className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/70 p-1 text-xs dark:border-slate-700 dark:bg-slate-800/70">
              {([['group', `${group?.name || 'Group'} + number`], ['email', 'Same as email'], ['fullName', 'Same as full name'], ['custom', 'Custom text + number']] as const).map(([mode, label]) => <button key={mode} type="button" role="radio" aria-checked={config.naming.mode === mode} onClick={() => section('naming', { ...config.naming, mode })} className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${config.naming.mode === mode ? 'bg-white text-indigo-600 shadow-2xs dark:bg-slate-900 dark:text-indigo-400' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'}`}>{label}</button>)}
            </div>
            {config.naming.mode === 'custom' && <input aria-label="Profile name text" autoFocus className={input} placeholder="e.g. Nike" value={config.naming.text} onChange={e => section('naming', { ...config.naming, text: e.target.value })} />}
            <p className="text-xs text-slate-500 dark:text-slate-400">{config.naming.mode === 'email' ? 'Each profile is named after its email, and follows it if you edit the email in review.' : config.naming.mode === 'fullName' ? 'Each profile is named after its shipping first and last name, and follows it if you edit the name.' : namePreview.length ? <>Names: <span className="font-mono text-slate-700 dark:text-slate-200">{namePreview.join(', ')}, …</span> (numbering continues after names already in this group)</> : 'Type the text each name starts with; a number is added to each profile.'}</p>
          </fieldset>
        </>}
        {step === 'random-quantity' && <>
          <label className="block space-y-1 text-xs font-medium">Profile quantity (1–50)<input aria-label="Profile quantity" autoFocus className={input} type="number" min="1" max="50" step="1" value={Number.isNaN(config.quantity) ? '' : config.quantity} onChange={e => section('quantity', e.target.value === '' ? NaN : Number(e.target.value))} /></label>
          <p className="text-xs text-slate-500 dark:text-slate-400">Choose from 1 to 50 profiles. Generate will ask you to confirm before any profiles are added.</p>
        </>}
        {step === 'random-confirmation' && <div className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50 p-5 dark:border-indigo-900 dark:bg-indigo-950/40">
          <p className="text-sm font-semibold">Create and add {config.quantity} {config.quantity === 1 ? 'profile' : 'profiles'} to {group?.name}?</p>
          <p className="text-sm leading-relaxed">All names, emails, phone numbers and shipping details will be randomly generated synthetic test data. Billing will match the random shipping details.</p>
          <p className="text-xs text-slate-600 dark:text-slate-300">Saved personal details and payment methods will not be used. Generated contacts and addresses are unverified; emails are not deliverable.</p>
          <p className="text-sm font-medium">Proceed will create and immediately add all {config.quantity} {config.quantity === 1 ? 'profile' : 'profiles'}. Go back to change the quantity.</p>
        </div>}
        {step === 1 && <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Choice title="Random Emails" active={config.email.mode === 'random'} onClick={() => section('email', { ...config.email, mode: 'random' })}>Unique synthetic values, with no claim of mailbox ownership or delivery.</Choice>
            <Choice title="Catch-All Domain" active={config.email.mode === 'catchall'} onClick={() => section('email', { ...config.email, mode: 'catchall' })}>Unique natural handles generated on your own catch-all domain.</Choice>
            <Choice title="Paste Emails" active={config.email.mode === 'paste'} onClick={() => section('email', { ...config.email, mode: 'paste' })}>{jigMode ? 'One email per line. With fewer than profiles, you choose what happens to the rest.' : 'One email per line, up to 50. The list determines the profile count.'}</Choice>
            <Choice title="Saved Emails" active={config.email.mode === 'saved'} onClick={() => pickSavedEmails(config.email.listId ?? savedEmailLists[0]?.id, config.quantity || 1)}>Use a list from Saved Library. Emails already in this group are skipped.</Choice>
          </div>
          {config.email.mode === 'catchall' ? (
            <div className="space-y-3">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">Catch-all domain
                  <input
                    aria-label="Catch-all domain"
                    className={input}
                    placeholder="yourdomain.com"
                    value={config.email.catchAllDomain ?? ''}
                    onChange={e => section('email', { ...config.email, mode: 'catchall', catchAllDomain: e.target.value })}
                  />
                </label>
                {!jigMode && <label className="block space-y-1 text-xs">Quantity<input aria-label="Email quantity" className={input} type="number" min="1" max="50" value={Number.isNaN(config.quantity) ? '' : config.quantity} onChange={e => section('quantity', Number(e.target.value))} /></label>}
              </div>
              {(() => {
                const domain = cleanDomainName(config.email.catchAllDomain || '');
                const preview = domain && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)
                  ? [
                      jigCatchAllEmail(domain, config.names.firstName || 'Daniel', config.names.lastName || 'Martinez', 0),
                      jigCatchAllEmail(domain, config.names.firstName || 'Emily', config.names.lastName || 'Chen', 1),
                      jigCatchAllEmail(domain, config.names.firstName || 'David', config.names.lastName || 'Park', 2)
                    ]
                  : [];
                return preview.length > 0 ? (
                  <p className="rounded-lg bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
                    Examples: {preview.join(', ')}
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">Enter your catch-all domain (without @). Each profile receives a unique, varied handle matched to its name.</p>
                );
              })()}
            </div>
          ) : config.email.mode === 'saved' ? (savedList ? <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">Saved email list<select aria-label="Saved email list" className={input} value={savedList.id} onChange={e => pickSavedEmails(e.target.value, config.quantity)}>{savedEmailLists.map(list => <option key={list.id} value={list.id}>{list.name} ({list.items.length})</option>)}</select></label>
              {!jigMode && <label className="block space-y-1 text-xs">Quantity<input aria-label="Email quantity" className={input} type="number" min="1" max="50" value={Number.isNaN(config.quantity) ? '' : config.quantity} onChange={e => pickSavedEmails(savedList.id, Number(e.target.value))} /></label>}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">{unusedSaved.length} of {savedList.items.length} emails in this list are not used in {group?.name || 'this group'} yet.{jigMode ? ` ${savedEmails.length} will be used for ${config.quantity} profiles${savedEmails.length < config.quantity ? '; you choose what happens to the rest before generating' : ''}.` : ''}{savedEmails.length ? ' These will be used:' : ''}</p>
            {savedEmails.length > 0 && <p className="rounded-lg bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-slate-800/70 dark:text-slate-300">{savedEmails.slice(0, 5).join(', ')}{savedEmails.length > 5 ? `, … and ${savedEmails.length - 5} more` : ''}</p>}
          </> : <p className="rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">No saved emails yet. Add a list in Saved Library → Saved Emails, then choose it here.</p>) : config.email.mode === 'paste' ? <><label className="block space-y-1 text-xs">Emails<textarea aria-label="Emails" rows={7} className={input} value={config.email.text} onChange={e => section('email', { ...config.email, mode: 'paste', text: e.target.value })} /></label><p className="text-xs">{jigMode ? (() => { const n = parseQuickEmails(config.email.text).length, q = config.quantity; return `${n} email${n === 1 ? '' : 's'} for ${q} profiles${n < q ? '. You choose what happens to the rest before generating.' : n > q ? `. Only the first ${q} are used.` : '.'}`; })() : `${config.quantity} profiles requested. Names and payment eligibility will be checked again if this list changes.`}</p>{(jigMode ? emailListErrors(parseQuickEmails(config.email.text)) : validateQuickEmails(config.email.text).errors).map(message => <p key={message} className="text-xs text-red-600 dark:text-red-400">{message}</p>)}</> : jigMode ? <p className="text-xs text-slate-500 dark:text-slate-400">{config.quantity} profiles from your addresses, each with its own synthetic email.</p> : <label className="block space-y-1 text-xs">Quantity<input aria-label="Email quantity" className={input} type="number" min="1" max="50" value={Number.isNaN(config.quantity) ? '' : config.quantity} onChange={e => section('quantity', Number(e.target.value))} /></label>}
        </>}
        {step === 2 && <CreationNameControls names={config.names} onChange={names=>section('names',names)} addresses={jigSettings?.addresses} lists={savedLists} quantity={config.quantity} plan={namePlan} scope={nameScope} onScope={setNameScope} addressId={nameAddressId} onAddress={setNameAddressId}/> }
        {step === 3 && jigSettings && jigPlan && <AddressJigPicker savedAddresses={savedAddresses} settings={jigSettings} plan={jigPlan} onChange={next => {
          setConfig(c => {
            const updated = updateConfiguration(c, { section: 'addressJigs', value: next });
            const hasAssignedCards = next.addresses.some(a => savedAddressCardIds(a.cardAssignment).length > 0);
            if (!paymentModeTouched.current && hasAssignedCards && updated.payment.mode === 'later') {
              return { ...updated, payment: { ...updated.payment, mode: 'address' }, billing: { ...updated.billing, mode: 'card', shippingFallback: false } };
            }
            return updated;
          });
          setError([]);
        }} />}
        {step === 3 && !jigMode && <>
          <div className="grid gap-3 sm:grid-cols-2"><Choice title="Random Shipping" active={config.shipping.mode === 'random'} onClick={() => section('shipping', { ...config.shipping, mode: 'random' })}>Synthetic test addresses and fictional phone numbers. Delivery is unverified.</Choice><Choice title="Custom Shipping" active={config.shipping.mode === 'custom'} onClick={() => section('shipping', { ...config.shipping, mode: 'custom' })}>Keep the street and any existing unit; generate secondary-address variants.</Choice></div>
          {config.shipping.mode === 'custom' && <>
            {!!savedAddresses.length && <label className="block text-xs">Load saved address<select aria-label="Load saved address" className={input} defaultValue="" onChange={e => { const a = savedAddresses.find(a => a.id === e.target.value); if (a) { shippingZipOwnership.current = { kind: 'manual' }; section('shipping', { ...config.shipping, address1: a.address1, address2: a.address2 || '', city: a.city, state: a.state, zip: a.zip, country: a.country, phone: a.phone, addressType: a.addressJigOptions?.addressType ?? 'auto', addressJigOptions: a.addressJigOptions }); } }}><option value="">Choose from Saved Library</option>{savedAddresses.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>}
            <AddressJigSettings value={config.shipping.addressJigOptions??{}} onChange={addressJigOptions=>section('shipping',{...config.shipping,addressJigOptions,addressType:addressJigOptions.addressType??'auto'})}/>
            <ShippingConfigurationFields zipOwnership={shippingZipOwnership} value={config.shipping} onChange={s => section('shipping', { ...config.shipping, ...s })} />
            {phoneAreaCode(config.shipping.phone) && <div role="radiogroup" aria-label="Phone number on each profile" className="space-y-1.5 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">
              <span className="font-medium">Phone number on each profile</span>
              <label className="flex items-center gap-2"><input type="radio" name="phone-mode" checked={config.shipping.phoneMode !== 'jig'} onChange={() => section('shipping', { ...config.shipping, phoneMode: 'keep' })} />Keep {formatPhoneInput(config.shipping.phone, config.shipping.country)} on every profile</label>
              <label className="flex items-center gap-2"><input type="radio" name="phone-mode" checked={config.shipping.phoneMode === 'jig'} onChange={() => section('shipping', { ...config.shipping, phoneMode: 'jig' })} />Keep area code ({phoneAreaCode(config.shipping.phone)}) and jig the other 7 digits for each profile</label>
              {config.shipping.phoneMode === 'jig' && <p className="pl-5 text-[11px] text-slate-500 dark:text-slate-400">Billing keeps your real number. Jigged numbers are random and not verified.</p>}
            </div>}
            <label className="block space-y-1 text-xs">Shipping address type<select aria-label="Shipping address type" className={input} value={config.shipping.addressType} onChange={e => { const nextType = e.target.value as ShippingFields['addressType']; section('shipping', { ...config.shipping, addressType: nextType, addressJigOptions: { ...config.shipping.addressJigOptions, addressType: nextType === 'auto' ? undefined : nextType } }); }}><option value="auto">Suggested: {detectAddressType(config.shipping.address1, config.shipping.address2) === 'house' ? 'House' : 'Apartment / Unit'}</option><option value="house">House</option><option value="apartment">Apartment / Unit</option></select></label>
            {addressCapacity}
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{customAddressPlan?.distinctAvailable??0} supported representations available. Existing apartment identity and number are preserved. Optional house secondary details are hypothetical, not confirmed delivery information. Unused formats are used first, then reused to fill the requested profiles. Delivery is unverified. {shippingFormats.diagnostics.join(' ')}</p>
          </>}
        </>}
        {step === 4 && <>
          <div className={`grid grid-cols-2 gap-2 ${jigMode ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            {jigMode && <Choice compact title="Address-Specific Assignment" active={config.payment.mode === 'address'} onClick={() => choosePaymentMode('address')} />}
            <Choice compact title="Use Saved Cards" active={config.payment.mode === 'saved'} onClick={() => choosePaymentMode('saved')} />
            <Choice compact title="Enter a New Card" active={config.payment.mode === 'add'} onClick={() => choosePaymentMode('add')} />
            <Choice compact title="Assign Later" active={config.payment.mode === 'later'} onClick={() => choosePaymentMode('later')} />
          </div>
          {config.payment.mode === 'address' && <div className="space-y-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">Choose an address, then check its cards. Counts apply to this batch; each card keeps its saved billing.</p>
            <AddressCardAssignmentPanel addresses={config.addressJigs?.addresses ?? []} cards={cards} profiles={groupProfiles} allProfiles={profiles} profileCount={id => jigPlan?.addresses.find(row => row.address.id === id)?.planned ?? config.addressJigs!.perAddress} onChange={(id, cardAssignment) => section('addressJigs', { ...config.addressJigs!, addresses: config.addressJigs!.addresses.map(old => old.id === id ? { ...old, cardAssignment } : old) })} />
            <button type="button" className={button} onClick={() => { const live = useProfileStore.getState(); live.withPersistenceTransaction(() => { for (const a of config.addressJigs?.addresses ?? []) { const original = live.savedAddresses.find(old => old.id === a.id); if (original) live.updateSavedAddress(a.id, { ...original, cardAssignment: a.cardAssignment }); } }); live.showToast('Saved address-card defaults. Existing profiles were not changed.'); }}>Save these address-card defaults</button>
          </div>}
          {config.payment.mode === 'add' && (config.payment.newCard
            ? <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><span><strong>{config.payment.newCard.nickname}</strong> · {config.payment.newCard.cardholderName} · {config.payment.newCard.billing ? 'billing included' : 'no billing'} · not saved to Card Vault</span><button className={button} onClick={() => setConfig(c => ({ ...c, payment: { ...c.payment, newCard: undefined } }))}>Enter a different card</button></div>
            : <PaymentReferenceEditor onCancel={() => choosePaymentMode('later')} onSaved={applyNewCard} />)}
          {config.payment.mode === 'saved' && (cards.length ? <div className="space-y-2">
            <div className="flex items-center justify-between text-xs"><span className="font-medium">Card Vault · {config.payment.cardIds.length} of {cards.length} selected</span><button type="button" className="font-medium text-indigo-600 dark:text-indigo-400" onClick={() => setSavedCards(config.payment.cardIds.length === cards.length ? [] : cards.map(c => c.id))}>{config.payment.cardIds.length === cards.length ? 'Clear all' : 'Select all'}</button></div>
            <div className="max-h-60 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-700">{cards.map(c => <label key={c.id} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800">
              <input type="checkbox" aria-label={`Use ${c.nickname}`} checked={config.payment.cardIds.includes(c.id)} onChange={() => toggleSavedCard(c.id)} />
              <span className="min-w-0 flex-1 truncate"><strong>{c.nickname}</strong> · {c.brand} •••• {c.last4} · {c.cardholderName || 'No cardholder'}</span>
              {(() => { const use = cardUse(c.id); return <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${use.inGroup ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`} title={`Used by ${use.total} profile${use.total === 1 ? '' : 's'} across all groups`}>{use.inGroup ? `Used ${use.inGroup}× in ${group?.name || 'group'}` : 'Unused in group'}{use.total > use.inGroup ? ` · ${use.total} total` : ''}</span>; })()}
              <span className={c.billing ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>{c.billing ? 'Billing saved' : 'No billing'}</span>
            </label>)}</div>
            {rotation && <p className="text-xs text-slate-500 dark:text-slate-400">{rotation}</p>}
          </div> : <p className="text-xs text-slate-500 dark:text-slate-400">No cards saved yet. Choose Enter a New Card, or add cards in Card Vault.</p>)}
        </>}
        {step === 5 && config.payment.mode === 'address' && <div className="space-y-2 text-xs">
          <p>Address-specific assignments use each card’s authoritative billing. Shipping names, phones and addresses remain separate. Missing billing stays visible as Incomplete and requires review.</p>
          {selectedCards.map(card => <p key={card.id}><strong>{card.nickname}</strong>: {card.billing ? 'Saved billing will load in Preview.' : 'No saved billing — Complete save is blocked until billing is reviewed.'}</p>)}
        </div>}
        {step === 5 && config.payment.mode !== 'address' && <>
          <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">Billing must match the card. Incorrect billing details can cause verification failures or payment declines.</p>
          {selectedCards.length
            ? <div className="grid gap-3 sm:grid-cols-3"><Choice title="Use Card Billing" active={config.billing.mode === 'card'} onClick={() => section('billing', { ...config.billing, mode: 'card' })}>Each profile uses the billing saved with its card.</Choice><Choice title="Use Shipping Address" active={config.billing.mode === 'shipping'} onClick={() => section('billing', { ...config.billing, mode: 'shipping' })}>Each profile's own address under the cardholder's name. Not recommended unless it's the card's real billing address.</Choice><Choice title="Enter Billing Details" active={config.billing.mode === 'custom'} onClick={() => section('billing', customBillingFrom(config, selectedCards.length === 1 ? selectedCards[0] : undefined))}>{selectedCards.length > 1 ? 'Available with one card only.' : 'Type the cardholder billing address.'}</Choice></div>
            : <div className="grid gap-3 sm:grid-cols-2"><Choice title="Use Shipping Address" active={config.billing.mode === 'shipping'} onClick={() => section('billing', { ...config.billing, mode: 'shipping' })}>For profiles without a card yet.</Choice><Choice title="Actual Billing Details" active={config.billing.mode === 'custom'} onClick={() => section('billing', { ...config.billing, mode: 'custom' })}>Billing details stay unchanged across recipient variations.</Choice></div>}
          {config.billing.mode === 'card' && <ul className="space-y-1 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">{selectedCards.map(c => <li key={c.id}><strong>{c.nickname}</strong>: {c.billing ? `${c.cardholderName} · ${[c.billing.address1, c.billing.address2].filter(Boolean).join(' ')}, ${c.billing.city}, ${c.billing.state} ${c.billing.zip}` : config.billing.shippingFallback ? <span className="text-slate-500 dark:text-slate-400">No saved billing · uses each profile's address under {c.cardholderName || 'the cardholder'}</span> : <span className="text-amber-600 dark:text-amber-400">No saved billing. Add it in Card Vault, deselect this card, or use the shipping address below.</span>}</li>)}</ul>}
          {config.billing.mode === 'card' && selectedCards.some(c => !c.billing) && <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><input type="checkbox" className="mt-0.5" checked={!!config.billing.shippingFallback} onChange={e => section('billing', { ...config.billing, shippingFallback: e.target.checked })} /><span><span className="font-semibold">For cards without saved billing, use each profile's shipping address.</span> Not recommended unless that is the card's real billing address. The original address you saved is used, not the jigged version, under the cardholder's name.</span></label>}
          {config.billing.mode === 'shipping' && selectedCards.length > 0 && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><span className="font-semibold">Not recommended unless each profile's address is its card's real billing address.</span> Billing uses the original address you saved, not the jigged version, under the cardholder's name. A mismatch can cause declines.</p>}
          {config.billing.mode === 'custom' &&<><div className="grid gap-4 sm:grid-cols-2">{(['firstName', 'lastName'] as const).map(key => <label key={key} className="space-y-1 text-xs">Billing {key === 'firstName' ? 'first' : 'last'} name<input aria-label={`Billing ${key === 'firstName' ? 'first' : 'last'} name`} className={input} value={config.billing[key]} onChange={e => section('billing', { ...config.billing, [key]: e.target.value })} /></label>)}</div><ShippingConfigurationFields prefix="Billing" value={config.billing} onChange={b => section('billing', { ...config.billing, ...b })} /></>}
        </>}
        {step === 6 && <>{addressCapacity}<p className="text-xs text-slate-500 dark:text-slate-400">Review the settings below. Generate Profiles opens an editable draft preview; you choose what gets saved.</p><div className="grid gap-3 sm:grid-cols-2">{[...summaries].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([target, title, summary]) => <div key={title} className="flex min-w-0 items-start justify-between gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="min-w-0"><h4 className="text-xs font-semibold">{title}</h4><p className="mt-1 break-words text-xs leading-relaxed text-slate-500 dark:text-slate-400">{summary}</p></div><button disabled={busy} className={`${button} shrink-0`} onClick={() => edit(target)} aria-label={`Edit ${title}`}>Edit</button></div>)}</div></>}
        {!!warnings.length && !error.length && <div role="status" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">{warnings.map((message, i) => <p key={i}>{message}</p>)}</div>}
        {!!error.length && <div role="alert" className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error.map((message, i) => <p key={i}>{message}</p>)}</div>}
      </div>
      <footer className="flex items-center justify-between gap-3 border-t border-slate-100 px-6 py-4 dark:border-slate-800">
        <button className={button} disabled={busy} onClick={back}><span className="inline-flex items-center gap-2"><ArrowLeft className="h-3 w-3" />{step === order[0] ? 'Cancel' : returnToReview ? 'Back to Review' : 'Back'}</span></button>
        <span className="text-xs text-slate-500">{(step !== 0 || jigMode) && <>{group?.name} · {jigMode&&config.names.allowPartial?`${previewQuantity} of ${config.quantity} planned`:jigPlan ? jigPlan.total : Number.isNaN(config.quantity) ? "—" : config.quantity} profiles</>}</span>
        {step === 'address-shortage' ? <button className={primary} disabled={busy} onClick={()=>{setError([]);setStep('advanced-warning');}}>Use advanced jigging</button> : step === 'advanced-warning' ? <button className={primary} disabled={busy} onClick={()=>finishPendingGeneration(false)}>{busy?'Generating...':`Review ${standardAvailable} available profiles`}</button> : step === 'random-quantity' ? <button className={primary} onClick={confirmRandom}>Generate</button> : step === 'random-confirmation' ? <button className={primary} disabled={busy} onClick={createRandom}><Sparkles className="h-4 w-4" />{busy ? 'Creating…' : 'Proceed'}</button> : resourceDecision ? <button className={primary} disabled={busy} onClick={generate}><Sparkles className="h-4 w-4" />{busy ? 'Generating…' : `Generate ${previewQuantity} profiles`}</button> : step === 6 ? <button className={primary} disabled={busy} onClick={generate}><Sparkles className="h-4 w-4" />{busy ? 'Generating…' : 'Generate Profiles'}</button> : <button className={primary} onClick={next}>{returnToReview || step === 5 ? 'Review Settings' : 'Continue'}</button>}
      </footer>
    </div>
  </div>;
}
