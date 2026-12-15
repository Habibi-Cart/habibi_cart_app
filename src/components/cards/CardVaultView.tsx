import React, { useState, useRef, useEffect } from 'react';
import {
  CreditCard,
  Plus,
  Edit2,
  Trash2,
  Users,
  ShieldCheck,
  X,
  Search,
  Eye,
  EyeOff,
  MapPin,
  Wifi,
  RotateCw,
  Upload,
  Phone, LayoutGrid, List, Columns3, Ellipsis, RotateCcw, AlertTriangle
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { CardReference } from '../../types';
import { CvvField } from './CvvField';
import { ShippingConfigurationFields } from '../profiles/ProfileCreationWizard';
import type { ShippingFields } from '../../utils/shippingValidation';
import {
  billingFields as billingFromCard,
  buildCardFromForm,
  cardExpiryWarning,
  defaultExpiryYear,
  emptyCardBilling as emptyBilling,
  expiryYearOptions,
  findDuplicateVaultCard,
  isCardExpired,
  isValidCardNumber,
  type CardDuplicateMatch
} from '../../utils/cardForm';
import { savedAddressCardIds } from '../../utils/addressCardAssignments';
import { CardVaultImport } from './CardVaultImport';
import { useContextMenu } from '../common/ContextMenu';
import { AccessibleDialog } from '../common/AccessibleDialog';

const billingOptions = [
  ['name', 'Billing name'], ['address', 'Billing address'], ['city', 'City / state / ZIP'], ['country', 'Country'], ['phone', 'Billing phone'],
] as const;
const vaultPreferenceKey = 'habibi-vault-display';
const cardSortOptions = ['newest', 'oldest', 'type', 'holder', 'nickname', 'last4'];
function readDisplayPreferences(): { view: 'cards' | 'list'; sort: string; columns: string[] } {
  const defaults = { view: 'cards' as const, sort: 'newest', columns: [] as string[] };
  try {
    const value = JSON.parse(localStorage.getItem(vaultPreferenceKey) ?? 'null');
    return {
      view: value?.view === 'list' ? 'list' : 'cards',
      sort: cardSortOptions.includes(value?.sort) ? value.sort : defaults.sort,
      columns: billingOptions.filter(([key]) => Array.isArray(value?.columns) && value.columns.includes(key)).map(([key]) => key),
    };
  } catch { return defaults; }
}
function cardGridPageSize() {
  // Mirror the grid's responsive column breakpoints, showing whole rows.
  const columns = window.innerWidth >= 1280 ? 4 : window.innerWidth >= 1024 ? 3 : window.innerWidth >= 768 ? 2 : 1;
  return columns * (window.innerHeight >= 830 ? 3 : 2);
}

export const CardVaultView: React.FC = () => {
  const {
    cards,
    profiles,
    savedAddresses,
    history,
    addCard,
    updateCard,
    deleteCard,
    undo,
    setAssignCardModalOpen,
    showToast
  } = useProfileStore(useShallow(s => ({
    cards: s.cards,
    profiles: s.profiles,
    savedAddresses: s.savedAddresses,
    history: s.history,
    addCard: s.addCard,
    updateCard: s.updateCard,
    deleteCard: s.deleteCard,
    undo: s.undo,
    setAssignCardModalOpen: s.setAssignCardModalOpen,
    showToast: s.showToast
  })));
  const [importOpen, setImportOpen] = useState(false);
  const [deletingCard, setDeletingCard] = useState<CardReference | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [initialDisplay] = useState(readDisplayPreferences);
  const [cardSort, setCardSort] = useState(initialDisplay.sort);
  const [vaultView, setVaultView] = useState<'cards'|'list'>(initialDisplay.view);
  const [cardBrand, setCardBrand] = useState('all');
  const [cardPage,setCardPage]=useState(1);
  const [gridPageSize,setGridPageSize]=useState(cardGridPageSize);
  useEffect(()=>{const update=()=>setGridPageSize(cardGridPageSize());window.addEventListener('resize',update);return()=>window.removeEventListener('resize',update);},[]);
  useEffect(()=>setCardPage(1),[searchQuery,cardSort,cardBrand,vaultView,gridPageSize]);
  const [billingColumns, setBillingColumns] = useState<string[]>(initialDisplay.columns);
  useEffect(() => {
    try { localStorage.setItem(vaultPreferenceKey, JSON.stringify({ view: vaultView, sort: cardSort, columns: billingColumns })); }
    catch { /* Display preferences are optional; card data is unaffected. */ }
  }, [vaultView, cardSort, billingColumns]);
  const [billingInfo, setBillingInfo] = useState<CardReference|null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const context = useContextMenu();
  const [editingCard, setEditingCard] = useState<CardReference | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [viewAssignmentsCardId, setViewAssignmentsCardId] = useState<string | null>(null);
  const [flippedIds, setFlippedIds] = useState<Set<string>>(new Set());
  const toggleFlip = (id: string) => setFlippedIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  // Form State
  const [nickname, setNickname] = useState('');
  const [cardholderName, setCardholderName] = useState('');
  const [brand, setBrand] = useState<'Visa' | 'Mastercard' | 'Amex' | 'Discover' | 'Other'>('Visa');
  const [cardNumber, setCardNumber] = useState('');
  const [cvv, setCvv] = useState('');
  const [cardNumberDirty, setCardNumberDirty] = useState(false);
  const [cvvDirty, setCvvDirty] = useState(false);
  const [duplicateMatch, setDuplicateMatch] = useState<CardDuplicateMatch | null>(null);
  const [showNumber, setShowNumber] = useState(false);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [expirationMonth, setExpirationMonth] = useState('08');
  const [expirationYear, setExpirationYear] = useState(() => defaultExpiryYear());
  const [notes, setNotes] = useState('');
  const [addBilling, setAddBilling] = useState(false);
  const [billing, setBilling] = useState<ShippingFields>(emptyBilling);

  const requestId = useRef(0);
  const revealedNumberRef = useRef('');
  const revealedCvvRef = useRef('');
  useEffect(() => () => {
    requestId.current++;
    revealedNumberRef.current = '';
    revealedCvvRef.current = '';
  }, []);

  const closeModal = () => {
    requestId.current++;
    revealedNumberRef.current = '';
    revealedCvvRef.current = '';
    setModalOpen(false);
    setCardNumber('');
    setCvv('');
    setCardNumberDirty(false);
    setCvvDirty(false);
    setDuplicateMatch(null);
    setShowNumber(false);
    setFormError('');
    setRevealing(false);
    setSaving(false);
  };

  const openAdd = () => {
    setEditingCard(null);
    setNickname('');
    setCardholderName('');
    setBrand('Visa');
    requestId.current++;
    revealedNumberRef.current = '';
    revealedCvvRef.current = '';
    setCardNumber('');
    setCvv('');
    setCardNumberDirty(false);
    setCvvDirty(false);
    setDuplicateMatch(null);
    setShowNumber(false);
    setFormError('');
    setRevealing(false);
    setExpirationMonth('08');
    setExpirationYear(defaultExpiryYear());
    setNotes('');
    setAddBilling(false);
    setBilling(emptyBilling);
    setModalOpen(true);
  };

  const openEdit = (card: CardReference) => {
    setEditingCard(card);
    setNickname(card.nickname);
    setCardholderName(card.cardholderName);
    setBrand(card.brand);
    requestId.current++;
    revealedNumberRef.current = '';
    revealedCvvRef.current = '';
    setCardNumber('');
    setCvv('');
    setCardNumberDirty(false);
    setCvvDirty(false);
    setDuplicateMatch(null);
    setShowNumber(false);
    setFormError('');
    setRevealing(false);
    setExpirationMonth(card.expirationMonth);
    setExpirationYear(card.expirationYear);
    setNotes(card.notes || '');
    setAddBilling(!!card.billing);
    setBilling(billingFromCard(card.billing));
    setModalOpen(true);
  };

  const toggleNumber = async () => {
    if (showNumber) {
      setShowNumber(false);
      return;
    }
    if (!cardNumber && editingCard?.encryptedCardNumber) {
      const currentRequest = requestId.current;
      setRevealing(true);
      setFormError('');
      try {
        const result = await window.desktopApp?.decryptCardNumber(editingCard.encryptedCardNumber);
        if (currentRequest !== requestId.current) return;
        if (!result?.value) throw new Error(result?.error || 'Could not unlock saved number.');
        revealedNumberRef.current = result.value.replace(/\D/g, '');
        setCardNumber(result.value);
        setCardNumberDirty(false);
        setShowNumber(true);
      } catch (error) {
        if (currentRequest === requestId.current) setFormError((error as Error).message);
      } finally {
        if (currentRequest === requestId.current) setRevealing(false);
      }
    } else {
      setShowNumber(true);
    }
  };

  const handleSave = async (allowDuplicate = false) => {
    if (saving || revealing) return;
    setFormError('');
    if (!nickname.trim()) {
      setFormError('Please enter a card nickname.');
      return;
    }
    const currentRequest = requestId.current;
    setSaving(true);
    try {
      const cardNumberUnchanged = !!editingCard && (
        !cardNumberDirty ||
        (!!revealedNumberRef.current && cardNumber.replace(/\D/g, '') === revealedNumberRef.current)
      );
      const cvvUnchanged = !!editingCard && (
        !cvvDirty ||
        (!!revealedCvvRef.current && cvv === revealedCvvRef.current)
      );
      const effectiveCardNumber = cardNumberUnchanged ? '' : cardNumber;
      const effectiveCvv = cvvUnchanged ? '' : cvv;
      const values = await buildCardFromForm(
        { nickname, cardholderName, brand, cardNumber: effectiveCardNumber, cvv: effectiveCvv, expirationMonth, expirationYear, notes, addBilling, billing },
        editingCard
      );
      if (currentRequest !== requestId.current) return;
      const shouldCheckDuplicate = !allowDuplicate && (!editingCard || effectiveCardNumber.replace(/\D/g, '').length > 0);
      if (shouldCheckDuplicate) {
        const duplicate = await findDuplicateVaultCard(values, cards, editingCard?.id);
        if (currentRequest !== requestId.current) return;
        if (duplicate) {
          setDuplicateMatch(duplicate);
          return;
        }
      }
      if (editingCard) updateCard(editingCard.id, values);
      else addCard(values);

      closeModal();
    } catch (error) {
      if (currentRequest === requestId.current) setFormError((error as Error).message);
    } finally {
      if (currentRequest === requestId.current) setSaving(false);
    }
  };

  // Brand card themes
  const getBrandCardStyle = (b: string) => {
    switch (b) {
      case 'Visa':
        return {
          gradient: 'from-slate-900 via-indigo-950 to-slate-900',
          accent: 'text-indigo-400',
          tag: 'VISA',
          border: 'border-indigo-500/20'
        };
      case 'Mastercard':
        return {
          gradient: 'from-zinc-900 via-neutral-900 to-stone-900',
          accent: 'text-amber-400',
          tag: 'MASTERCARD',
          border: 'border-amber-500/20'
        };
      case 'Amex':
        return {
          gradient: 'from-slate-900 via-teal-950 to-slate-900',
          accent: 'text-teal-300',
          tag: 'AMEX',
          border: 'border-teal-500/20'
        };
      case 'Discover':
        return {
          gradient: 'from-stone-900 via-orange-950 to-zinc-900',
          accent: 'text-orange-400',
          tag: 'DISCOVER',
          border: 'border-orange-500/20'
        };
      default:
        return {
          gradient: 'from-slate-900 via-slate-800 to-zinc-900',
          accent: 'text-slate-300',
          tag: 'CARD',
          border: 'border-slate-500/20'
        };
    }
  };

  const filteredCards = cards.filter(card => {
    if (cardBrand !== 'all' && card.brand !== cardBrand) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      card.nickname.toLowerCase().includes(q) ||
      card.cardholderName.toLowerCase().includes(q) ||
      card.brand.toLowerCase().includes(q) ||
      card.last4.includes(q)
    );
  }).sort((a, b) => {
    const text = (left: string, right: string) => left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
    const timestamp = (value: string) => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
    const comparison = cardSort === 'newest' ? timestamp(b.createdAt) - timestamp(a.createdAt)
      : cardSort === 'oldest' ? timestamp(a.createdAt) - timestamp(b.createdAt)
      : cardSort === 'type' ? text(a.brand, b.brand)
      : cardSort === 'holder' ? text(a.cardholderName, b.cardholderName)
      : cardSort === 'last4' ? text(a.last4, b.last4) : text(a.nickname, b.nickname);
    return comparison || text(a.nickname, b.nickname) || a.id.localeCompare(b.id);
  });

  const pageSize=vaultView==='list'?15:gridPageSize;
  const totalPages=Math.max(1,Math.ceil(filteredCards.length/pageSize));
  const visiblePage=Math.min(cardPage,totalPages);
  const displayedCards=filteredCards.slice((visiblePage-1)*pageSize,visiblePage*pageSize);
  useEffect(() => setCardPage(page => Math.min(page, totalPages)), [totalPages]);

  const billingValue = (card: CardReference, column: string) => column === 'name' ? card.cardholderName : column === 'address' ? [card.billing?.address1,card.billing?.address2].filter(Boolean).join(', ') : column === 'city' ? [card.billing?.city,card.billing?.state,card.billing?.zip].filter(Boolean).join(', ') : column === 'country' ? card.billing?.country : card.billing?.phone;
  const cardMenu = (event:React.MouseEvent,card:CardReference)=>context.open(event,[{ label:'View billing info',icon:MapPin,onSelect:()=>setBillingInfo(card) },{label:'Edit card',icon:Edit2,onSelect:()=>openEdit(card)},{label:'Delete card',icon:Trash2,danger:true,onSelect:()=>setDeletingCard(card)}]);
  const totalAssigned = profiles.filter(p => !!p.cardId).length;
  const expiredCount = cards.filter(c => isCardExpired(c.expirationMonth, c.expirationYear)).length;
  const deletingLinkedProfiles = deletingCard ? profiles.filter(p => p.cardId === deletingCard.id).length : 0;
  const deletingLinkedAddresses = deletingCard ? savedAddresses.filter(a => savedAddressCardIds(a.cardAssignment).includes(deletingCard.id)).length : 0;
  const confirmDeleteCard = () => {
    if (!deletingCard) return;
    const deleted = deletingCard;
    deleteCard(deleted.id);
    setDeletingCard(null);
    showToast(`Deleted "${deleted.nickname}". Use Undo to restore.`);
  };
  const modalExpiryWarning = cardExpiryWarning(expirationMonth, expirationYear);
  const numberDigits = cardNumber.replace(/\D/g, '');
  const showLuhnHint = (!editingCard || cardNumberDirty) && numberDigits.length >= 12 && !isValidCardNumber(numberDigits);

  return (
    <div className="hc-vault-workspace flex-1 min-h-0 flex flex-col overflow-y-auto p-5 gap-4">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="hc-vault-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100"><CreditCard size={23}/>Card Vault</h1>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/60">
              <ShieldCheck className="h-3 w-3" />
              {window.desktopApp ? 'OS Encrypted' : 'Card References'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {cards.length} saved cards · {totalAssigned} linked profiles{expiredCount > 0 ? <span className="text-amber-600 dark:text-amber-400 font-medium"> · {expiredCount} expired</span> : null} · {window.desktopApp ? 'On-device vault' : 'Card references'}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => { const desc = history[history.length - 1]?.description; undo(); showToast(desc ? `Undid: ${desc}` : 'Undid last change.'); }}
              title={`Undo: ${history[history.length - 1]?.description || 'last change'}`}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 shadow-2xs transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              <span>Undo</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setAssignCardModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 shadow-2xs transition-colors"
          >
            <Users className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Assign to Profiles</span>
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 shadow-2xs transition-colors"
          >
            <Upload className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Import</span>
          </button>

          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>Add Card</span>
          </button>
        </div>
      </div>

      {importOpen && <CardVaultImport onClose={() => setImportOpen(false)} />}

      {/* Search & Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-2xs">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search cards by nickname, brand, or last 4..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">Sort by
          <select aria-label="Sort cards" value={cardSort} onChange={event => setCardSort(event.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
            <option value="newest">Date added · Newest first</option><option value="oldest">Date added · Oldest first</option>
            <option value="type">Card type</option><option value="holder">Cardholder name</option>
            <option value="nickname">Nickname</option><option value="last4">Last four digits</option>
          </select>
        </label>
        <select className="hc-vault-select" aria-label="Card brand" value={cardBrand} onChange={e=>setCardBrand(e.target.value)}><option value="all">All brands</option>{['Visa','Mastercard','Amex','Discover','Other'].map(brand=><option key={brand}>{brand}</option>)}</select>
        {vaultView==='list'&&<button type="button" className="hc-button" onClick={()=>setColumnsOpen(true)}><Columns3 size={15}/>Columns</button>}
        <div className="hc-view-toggle" aria-label="Card view"><button type="button" aria-pressed={vaultView==='cards'} onClick={()=>setVaultView('cards')}><LayoutGrid size={15}/>Cards</button><button type="button" aria-pressed={vaultView==='list'} onClick={()=>setVaultView('list')}><List size={15}/>List</button></div>
        <div className="text-xs text-slate-400 dark:text-slate-500 pr-2">
          {filteredCards.length} matching / {cards.length} total
        </div>
      </div>

      {/* Cards Grid */}
      {filteredCards.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center bg-white/60 dark:bg-slate-900/60">
          <div className="h-12 w-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-500 dark:text-indigo-400 mx-auto flex items-center justify-center mb-3">
            <CreditCard className="h-6 w-6" />
          </div>
          <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {cards.length === 0 ? 'No cards in your vault yet' : 'No matching cards found'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
            {cards.length === 0
              ? 'Add your virtual cards (Privacy, Revolut, Eno, Amex) to auto-fill drop profiles.'
              : 'Try searching with a different card name, brand, or digits.'}
          </p>
          {cards.length === 0 && (
            <button
              type="button"
              onClick={openAdd}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 shadow-xs"
            >
              <Plus className="h-4 w-4" />
              Add Your First Card
            </button>
          )}
        </div>
      ) : vaultView==='list' ? (
        <div className="hc-vault-table-wrap"><table className="hc-vault-table" aria-label="Saved cards"><thead><tr>{['Card name','Cardholder','Brand','Card ending','Expiration'].map(label=><th key={label}>{label}</th>)}{billingOptions.filter(([key])=>billingColumns.includes(key)).map(([key,label])=><th key={key}>{label}</th>)}<th><span className="sr-only">Actions</span></th></tr></thead><tbody>{displayedCards.map(card=>{const expired=isCardExpired(card.expirationMonth,card.expirationYear);return <tr key={card.id} onContextMenu={e=>cardMenu(e,card)}><td><button type="button" className="font-semibold hover:underline" onClick={()=>setBillingInfo(card)}>{card.nickname}</button></td><td>{card.cardholderName||'—'}</td><td>{card.brand}</td><td className="font-mono">{card.last4?'•••• '+card.last4:'—'}</td><td><span className={expired?'text-amber-600 dark:text-amber-400 font-semibold':undefined}>{card.expirationMonth}/{card.expirationYear?.slice(-2)}</span>{expired&&<span className="ml-1.5 inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">Expired</span>}</td>{billingOptions.filter(([key])=>billingColumns.includes(key)).map(([key])=><td key={key}>{billingValue(card,key)||'—'}</td>)}<td><button type="button" className="hc-icon" aria-label={'Actions for '+card.nickname} onClick={e=>cardMenu(e,card)}><Ellipsis size={17}/></button></td></tr>;})}</tbody></table></div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {displayedCards.map(card => {
            const assignedProfiles = profiles.filter(p => p.cardId === card.id);
            const style = getBrandCardStyle(card.brand);
            const expired = isCardExpired(card.expirationMonth, card.expirationYear);

            const flipped = flippedIds.has(card.id);
            const face: React.CSSProperties = { backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' };
            const stop = (event: React.SyntheticEvent) => event.stopPropagation();
            const groupsUsing = new Set(assignedProfiles.map(p => p.groupId)).size;

            return (
              <div key={card.id} onContextMenu={e=>cardMenu(e,card)} className="hc-vault-card-shell">
              <div className="hc-vault-card-stage" style={{perspective:"1200px"}}>
              <div
                data-card-flipped={flipped}
                onClick={() => toggleFlip(card.id)}
                title={flipped ? 'Click to show the front' : 'Click to show billing'}
                className="relative h-full w-full cursor-pointer transition-transform duration-500 ease-out"
                style={{ transformStyle: 'preserve-3d', transform: flipped ? 'rotateY(180deg)' : undefined }}
              >
              <div
                aria-hidden={flipped}
                style={face}
                className={`hc-vault-card-front absolute inset-0 rounded-xl bg-gradient-to-br ${style.gradient} border ${style.border} shadow-sm text-white flex flex-col justify-between group`}
              >
                <div className="hc-vault-face-top"><div className="hc-vault-chip" aria-hidden="true"/><strong>{style.tag}</strong></div>
                <div className="hc-vault-face-number"><span>•••• •••• ••••</span> {card.last4 || '••••'}</div>
                <div className="hc-vault-face-bottom"><div><small>Cardholder</small><strong>{card.cardholderName || 'CARDHOLDER'}</strong></div><div><small>{expired ? 'Expired' : 'Expires'}</small><strong className={expired ? 'text-amber-300' : undefined}>{card.expirationMonth}/{card.expirationYear.slice(-2)}</strong></div><button type="button" title="Show billing (back of card)" aria-label={`Show billing for ${card.nickname}`} tabIndex={flipped?-1:0} onClick={event=>{stop(event);toggleFlip(card.id)}}><RotateCw size={13}/> Flip</button></div>

                {/* Inline Assigned Profiles Drawer */}
                {viewAssignmentsCardId === card.id && (
                  <div onClick={stop} className="absolute inset-0 z-20 cursor-default rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between text-xs shadow-xl animate-in fade-in zoom-in-95">
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                        Linked Profiles ({assignedProfiles.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setViewAssignmentsCardId(null)}
                        className="p-1 rounded-md text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto py-2 space-y-1 text-[11px]">
                      {assignedProfiles.length === 0 ? (
                        <p className="text-slate-400 dark:text-slate-500 italic pt-6 text-center">
                          No profiles currently linked to this card.
                        </p>
                      ) : (
                        assignedProfiles.map(p => (
                          <div key={p.id} className="flex items-center justify-between py-1.5 px-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-800">
                            <span className="font-medium text-slate-800 dark:text-slate-100 truncate max-w-[140px]">{p.profileName}</span>
                            <span className="text-slate-400 dark:text-slate-500 text-[10px] truncate max-w-[100px]">{p.shippingName}</span>
                          </div>
                        ))
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setViewAssignmentsCardId(null);
                        setAssignCardModalOpen(true, card.id);
                      }}
                      className="w-full py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/40 text-indigo-700 dark:text-indigo-400 font-medium text-center text-xs transition-colors"
                    >
                      Assign to More Profiles →
                    </button>
                  </div>
                )}
              </div>

              {/* Back face: billing saved with the card */}
              <div
                aria-hidden={!flipped}
                style={{ ...face, transform: 'rotateY(180deg)' }}
                className={`hc-vault-card-back absolute inset-0 flex flex-col overflow-hidden rounded-xl bg-gradient-to-br ${style.gradient} border ${style.border} text-white shadow-sm`}
              >
                <div className="mt-5 h-9 w-full bg-black/70" />
                <div className="flex flex-1 flex-col justify-between p-4 pt-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[9px] uppercase tracking-wider text-white/40">Billing address</div>
                      {card.billing ? (
                        <div className="text-[11px] leading-snug text-white/90">
                          <div className="truncate font-semibold">{card.cardholderName || 'Cardholder'}</div>
                          <div className="truncate">{[card.billing.address1, card.billing.address2].filter(Boolean).join(', ')}</div>
                          <div className="truncate">{card.billing.city}, {card.billing.state} {card.billing.zip} · {card.billing.country}</div>
                          {card.billing.phone && <div className="flex items-center gap-1 truncate text-white/70"><Phone className="h-2.5 w-2.5" />{card.billing.phone}</div>}
                        </div>
                      ) : (
                        <div className="space-y-1.5 text-[11px] text-white/70">
                          <p>No billing saved with this card.</p>
                          <button type="button" tabIndex={flipped ? 0 : -1} onClick={event => { stop(event); openEdit(card); }} className="rounded-md bg-white/15 px-2 py-1 font-medium text-white hover:bg-white/25">Add billing</button>
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 rounded-md bg-white/90 px-2 py-1 text-right font-mono text-[11px] italic text-slate-900" title={card.encryptedCardCvv ? 'CVV saved (encrypted)' : 'No CVV saved'}>
                      <div className="text-[8px] not-italic uppercase tracking-wider text-slate-500">CVV</div>
                      {card.encryptedCardCvv ? '•••' : '—'}
                    </div>
                  </div>
                  <div className="flex items-end justify-between border-t border-white/10 pt-2 text-[10px] text-white/60">
                    <span className="truncate">{card.notes || `${card.nickname} · •••• ${card.last4}`}</span>
                    <button type="button" aria-label={`Show front of ${card.nickname}`} tabIndex={flipped ? 0 : -1} onClick={event => { stop(event); toggleFlip(card.id); }} className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-white/70 hover:bg-white/10 hover:text-white">
                      <RotateCw className="h-3 w-3" />Front
                    </button>
                  </div>
                </div>
              </div>
              </div>
              </div>
              <div className="hc-vault-card-caption"><div className="hc-vault-caption-text"><strong>{card.nickname}</strong><small>{card.brand} · •••• {card.last4||'—'}{card.billing?' · Billing saved':''}{expired ? ' · Expired' : ''}</small><button type="button" className="hc-vault-linked" onClick={()=>{if(flipped)toggleFlip(card.id);setViewAssignmentsCardId(viewAssignmentsCardId===card.id?null:card.id)}}>{assignedProfiles.length} linked profile{assignedProfiles.length===1?'':'s'}{groupsUsing>1?' · '+groupsUsing+' groups':''}</button></div><button type="button" className="hc-icon" aria-label={'Actions for '+card.nickname} onClick={e=>cardMenu(e,card)}><Ellipsis size={16}/></button></div>
              </div>
            );
          })}
        </div>
      )}

      {context.menu}
      {filteredCards.length>0&&<div className="hc-vault-pagination"><span>Showing {(visiblePage-1)*pageSize+1}–{Math.min(visiblePage*pageSize,filteredCards.length)} of {filteredCards.length}</span><div><button className="hc-button" disabled={visiblePage===1} onClick={()=>setCardPage(visiblePage-1)}>Previous</button><span>Page {visiblePage} of {totalPages}</span><button className="hc-button" disabled={visiblePage===totalPages} onClick={()=>setCardPage(visiblePage+1)}>Next</button></div></div>}
      {billingInfo&&<AccessibleDialog label="Billing information" onClose={()=>setBillingInfo(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 p-5 w-full max-w-md space-y-3 max-h-[90vh] overflow-y-auto"><div className="flex justify-between items-center"><h2 className="font-semibold">Billing information · {billingInfo.nickname}</h2><button data-dialog-focus className="hc-icon" aria-label="Close billing information" onClick={()=>setBillingInfo(null)}><X size={18}/></button></div><dl className="space-y-2">{billingOptions.map(([key,label])=><div key={key} className="flex justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2 text-xs"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="text-right break-words">{billingValue(billingInfo,key)||'—'}</dd></div>)}</dl><button className="hc-button" onClick={()=>setBillingInfo(null)}>Close</button></div></AccessibleDialog>}
      {columnsOpen&&<AccessibleDialog label="Choose card columns" onClose={()=>setColumnsOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 p-5 w-full max-w-sm space-y-3 max-h-[90vh] overflow-y-auto"><h2 className="font-semibold">Choose billing columns</h2><p className="text-xs text-slate-500">Select additional billing fields to show in List view.</p>{billingOptions.map(([key,label])=><label key={key} className="flex items-center gap-2 text-sm"><input data-dialog-focus={key==='name'?'':undefined} type="checkbox" checked={billingColumns.includes(key)} onChange={e=>setBillingColumns(prev=>e.target.checked?[...prev,key]:prev.filter(v=>v!==key))}/>{label}</label>)}<button className="hc-button" onClick={()=>setColumnsOpen(false)}>Done</button></div></AccessibleDialog>}
      {deletingCard && (
        <AccessibleDialog label="Delete saved card" onClose={() => setDeletingCard(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-4 bg-slate-50/50 dark:bg-slate-800/50">
              <h3 className="font-semibold text-sm flex items-center gap-2 text-rose-600 dark:text-rose-400"><Trash2 className="h-4 w-4" />Delete saved card</h3>
              <button type="button" aria-label="Close" onClick={() => setDeletingCard(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-700/60"><X className="h-4 w-4" /></button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>Delete <strong className="text-slate-900 dark:text-slate-100">{deletingCard.nickname}</strong> ({deletingCard.brand} · •••• {deletingCard.last4 || '—'})?</p>
              {(deletingLinkedProfiles > 0 || deletingLinkedAddresses > 0) ? (
                <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-1 text-amber-800 dark:text-amber-300">
                  {deletingLinkedProfiles > 0 && <p><strong>{deletingLinkedProfiles} linked profile{deletingLinkedProfiles === 1 ? '' : 's'}</strong> will be unbound and marked Incomplete.</p>}
                  {deletingLinkedAddresses > 0 && <p><strong>{deletingLinkedAddresses} saved address default{deletingLinkedAddresses === 1 ? '' : 's'}</strong> reference this card and will mark it as unavailable.</p>}
                </div>
              ) : (
                <p className="text-slate-500 dark:text-slate-400">No profiles or saved address defaults are linked to this card.</p>
              )}
              <p className="text-[11px] text-slate-500 dark:text-slate-400">You can use Undo in Card Vault right after deleting to restore the card and its profile links.</p>
            </div>
            <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
              <button type="button" data-dialog-focus onClick={() => setDeletingCard(null)} className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60">Cancel</button>
              <button type="button" onClick={confirmDeleteCard} className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white shadow-xs">Delete Card</button>
            </div>
          </div>
        </AccessibleDialog>
      )}

      {/* Add / Edit Card Modal */}
      {modalOpen && (
        <AccessibleDialog label={editingCard ? 'Edit Payment Card' : 'Add Card to Vault'} onClose={closeModal} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden animate-in fade-in zoom-in-95">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-4 bg-slate-50/50 dark:bg-slate-800/50">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                  {editingCard ? 'Edit Payment Card' : 'Add Card to Vault'}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 hover:text-slate-700 dark:hover:text-slate-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {formError && (
                <div role="alert" className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-400 flex items-center gap-2">
                  <X className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  <span>{formError}</span>
                </div>
              )}
              {duplicateMatch && (
                <div role="status" className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <span>
                    {duplicateMatch.exact
                      ? `This exact card number is already saved as "${duplicateMatch.card.nickname}" (•••• ${duplicateMatch.card.last4}).`
                      : `A saved card ("${duplicateMatch.card.nickname}" · ${duplicateMatch.card.brand} •••• ${duplicateMatch.card.last4}, exp ${duplicateMatch.card.expirationMonth}/${duplicateMatch.card.expirationYear}) looks like a duplicate.`}{' '}
                    Click <strong>{editingCard ? 'Save Anyway' : 'Add Anyway'}</strong> to confirm or cancel.
                  </span>
                </div>
              )}

              {/* Live Preview Card */}
              <div className="rounded-xl bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 border border-indigo-500/20 p-4 text-white shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono font-bold tracking-widest text-indigo-400 uppercase">
                    {brand}
                  </span>
                  <Wifi className="h-3 w-3 rotate-90 text-white/40" />
                </div>
                <div className="my-3 font-mono text-base font-semibold tracking-widest text-white/95">
                  {cardNumber
                    ? (showNumber ? cardNumber : `•••• •••• •••• ${cardNumber.slice(-4)}`)
                    : (editingCard?.last4 ? `•••• •••• •••• ${editingCard.last4}` : '•••• •••• •••• ••••')}
                </div>
                <div className="flex items-end justify-between text-[11px] text-white/70">
                  <div className="truncate max-w-[160px]">{cardholderName || 'CARDHOLDER NAME'}</div>
                  <div className="font-mono">{expirationMonth}/{expirationYear.slice(-2)}</div>
                </div>
              </div>

              {/* Form Fields */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Nickname *</label>
                  <input
                    type="text"
                    value={nickname}
                    onChange={e => setNickname(e.target.value)}
                    placeholder="e.g. Privacy #1 or Chase Sapphire"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Brand</label>
                  <select
                    value={brand}
                    onChange={e => { setBrand(e.target.value as CardReference['brand']); setDuplicateMatch(null); }}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    <option value="Visa">Visa</option>
                    <option value="Mastercard">Mastercard</option>
                    <option value="Amex">American Express</option>
                    <option value="Discover">Discover</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-xs">Cardholder Name</label>
                <input
                  type="text"
                  value={cardholderName}
                  onChange={e => setCardholderName(e.target.value)}
                  placeholder="Full name as printed on card"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300 text-xs">
                    Card Number (or 4-digit reference)
                  </label>
                  {editingCard?.encryptedCardNumber && (
                    <button
                      type="button"
                      onClick={toggleNumber}
                      disabled={revealing}
                      className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-400 flex items-center gap-1"
                    >
                      {showNumber ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      <span>{showNumber ? 'Hide' : revealing ? 'Decrypting...' : 'Reveal saved'}</span>
                    </button>
                  )}
                </div>
                <input
                  type={showNumber ? 'text' : 'password'}
                  id="vault-card-number"
                  aria-label="Card Number"
                  autoComplete="off"
                  value={cardNumber}
                  onChange={e => { setCardNumber(e.target.value); setCardNumberDirty(true); setDuplicateMatch(null); }}
                  placeholder={editingCard?.last4 ? `Saved ending in ${editingCard.last4} (enter to replace)` : 'Full 16 digits or 4 digits reference'}
                  className="w-full px-3 py-1.5 font-mono text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                {showLuhnHint && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">Card number fails check-digit validation. Double-check the digits.</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Exp Month</label>
                  <select
                    value={expirationMonth}
                    onChange={e => { setExpirationMonth(e.target.value); setDuplicateMatch(null); }}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Exp Year</label>
                  <select
                    value={expirationYear}
                    onChange={e => { setExpirationYear(e.target.value); setDuplicateMatch(null); }}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    {expiryYearOptions(expirationYear).map(y => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>

              </div>
              {modalExpiryWarning && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>{modalExpiryWarning}</span>
                </div>
              )}
              <CvvField
                value={cvv}
                encrypted={editingCard?.encryptedCardCvv}
                onChange={(value, typed) => {
                  setCvv(value);
                  if (typed) setCvvDirty(true);
                  else {
                    revealedCvvRef.current = value;
                    setCvvDirty(false);
                  }
                }}
                disabled={saving}
                onError={setFormError}
              />

              {/* Billing saved with the card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <label className="flex items-center gap-2 px-3 py-2.5 bg-slate-50/60 dark:bg-slate-800/60 cursor-pointer text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <input type="checkbox" checked={addBilling} onChange={e => setAddBilling(e.target.checked)} />
                  <MapPin className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Add billing information
                </label>
                {addBilling && (
                  <div className="p-3 space-y-2 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Billing name is the cardholder name{cardholderName.trim() ? ` (${cardholderName.trim()})` : ''}. Profiles assigned this card load this billing automatically.
                    </p>
                    <ShippingConfigurationFields prefix="Billing" value={billing} onChange={setBilling} />
                  </div>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-xs">Notes (Optional)</label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="e.g. $100 limit, dedicated for Supreme"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
              <button
                type="button"
                onClick={closeModal}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSave(!!duplicateMatch)}
                disabled={saving}
                className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors disabled:opacity-50"
              >
                {saving ? 'Encrypting & Saving...' : duplicateMatch ? (editingCard ? 'Save Anyway' : 'Add Anyway') : editingCard ? 'Save Changes' : 'Add to Vault'}
              </button>
            </div>
          </div>
        </AccessibleDialog>
      )}

    </div>
  );
};
