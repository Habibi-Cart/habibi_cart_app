import {ProfileNotesEditor} from './ProfileNotesEditor';
import {billingNameCorrection} from '../../utils/profileQuickEdits';
import {compactProfileActions} from './profileUiActions';
import { GroupEmblem, ProfileStatusBadge } from './ProfilePresentation';
import { CopyFieldButton } from './CopyFieldButton';
import { useContextMenu } from '../common/ContextMenu';
import { profileMenuItems } from './profileActions';
import { MoreHorizontal } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { CvvField } from '../cards/CvvField';
import { CardPickerFilters } from '../cards/CardPickerFilters';
import { filterPickerCards, type CardPickerFilter } from '../../utils/cardPicker';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Dices,
  Sparkles,
  Lock,
  Unlock,
  RotateCcw,
  Trash2,
  CreditCard,
  User,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  CheckCircle2,
  AlertTriangle,
  Zap, MapPin, StickyNote
} from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import { Profile, AddressJigOptions, CoreIdentity } from '../../types';
import {
  generateRandomFirstName,
  generateRandomLastName,
  generateRandomEmail,
  generateRandomPhone,
  generateRandomAddress} from '../../data/sampleData';
import { normalizeName, normalizeEmail, formatPhoneNumber } from '../../utils/nameNormalizer';
import { formatComponentAddress as formatAddress } from '../../utils/componentAddressGeneration';
import { AddressJigSettings } from './AddressJigSettings';
import { AddressToolsModal } from './AddressToolsModal';
import { generateUnverifiedPhone, prepareProfileSave, randomizeDraftAddress, recheckCardAssignment } from '../../utils/profileWorkflow';
import { createProfilePeerWarnings } from '../../utils/profilePeerWarnings';
import { captureCoreIdentity, preserveCoreIdentity, cardBillingFields, paymentFields } from '../../utils/profileIdentity';
import { billingContactConflicts, mergeProfileUpdates } from '../../utils/profileUpdates';
import { cancelAddressCorrection, confirmedCorrectionBilling, confirmManualAddressCorrection, manualAddressWarning, preserveAddressReview } from '../../utils/manualAddressCorrection';
import { captureCardReview, linkedCardIssues } from '../../utils/cardConsistency';
import { validateProfile } from '../../utils/validator';
import {
  gmailDotCapacity,
  jigFirstName,
  jigLastName,
  jigName,
  jigEmail,
  jigPhone
} from '../../utils/jigEngine';
import { areaCodeForState, formatPhoneInput, jigPhoneKeepingArea, northAmericanPhoneDigits, randomPhoneInArea } from '../../utils/phoneNumbers';
import { fiveDigitZip, lookupZipLocation, preloadZipLocations } from '../../data/zipLookup';
import { useGenerationPreference } from '../bulk/useGenerationPreference';
import { followsGroupNumbering, groupProfileName, jigProfileAddress } from '../../utils/profileCreation';
import { parseAccounts } from '../../utils/quickGeneration';

type NameSource = 'custom' | 'email' | 'fullName' | 'group';
/** Address-jig details a jig result carries, so the next jig continues from it. */
const ADDRESS_JIG_FIELDS = ['addressRepresentation','addressJigMode', 'addressJigBand', 'addressJigSlot', 'addressJigSourceKey', 'addressJigPropertyType', 'addressJigUnitId', 'addressAdvancedConfirmed', 'addressVarianceRequired', 'addressManualCorrection', 'sourceAddressId', 'addressReview'] as const;

type SingleProfileProps = {initialPanelTab?:string;panelProfileId?:string;onDismiss?:()=>void;onDirtyChange?:(dirty:boolean)=>void};
/** Keep the large editor and its library subscriptions unmounted until it is visible. */
export const SingleProfileModal = React.memo(function SingleProfileModal(props: SingleProfileProps) {
  const visible = useProfileStore(state => !!props.panelProfileId || state.singleModalOpen);
  return visible ? <SingleProfileForm {...props} /> : null;
});

const SingleProfileForm: React.FC<SingleProfileProps> = ({panelProfileId,onDismiss,onDirtyChange,initialPanelTab}) => {
  const embedded=!!panelProfileId;
  const editorTabIcons={Details:User,Addresses:MapPin,Payment:CreditCard,Settings:SlidersHorizontal,Notes:StickyNote};
  const [panelTab,setPanelTab]=useState(initialPanelTab==='Shipping'?'Addresses':initialPanelTab==='Billing'?'Payment':initialPanelTab||'Details');
  const [notes,setNotes]=useState<NonNullable<Profile['notes']>>([]),[notePending,setNotePending]=useState(false);
  const [draftStatus,setDraftStatus]=useState<'complete'|'incomplete'>('complete');
  const [cardStatusRequested, setCardStatusRequested] = useState(false);
  const panelContext=useContextMenu();
  const [nameJigStyle, setNameJigStyle] = useGenerationPreference('nameJigStyle');
  const {
    singleModalOpen,
    setSingleModalOpen,
    editingProfileId: storedEditingProfileId,
    profiles,
    groups,
    cards,
    savedAddresses,
    savedLists,
    stagePreview, filterGroupId,
    updateProfile,
    showToast
  } = useProfileStore(useShallow(s => ({ singleModalOpen: s.singleModalOpen, setSingleModalOpen: s.setSingleModalOpen, editingProfileId: s.editingProfileId, profiles: s.profiles, groups: s.groups, cards: s.cards, savedAddresses: s.savedAddresses, savedLists: s.savedLists, stagePreview: s.stagePreview, filterGroupId: s.filterGroupId, updateProfile: s.updateProfile, showToast: s.showToast })));

  const editingProfileId=panelProfileId || storedEditingProfileId;
  const editingProfile = editingProfileId ? profiles.find(p => p.id === editingProfileId) : null;

  // Form State
  const [matchProfileNameToEmail, setMatchProfileNameToEmail] = useState(false);
  const [matchProfileNameToFullName, setMatchProfileNameToFullName] = useState(false);
  const [matchProfileNameToGroup, setMatchProfileNameToGroup] = useState(false);
  const [draftIdentity, setDraftIdentity] = useState<CoreIdentity>();
  const [forcedFallback, setForcedFallback] = useState(false);
  const [addressOptions, setAddressOptions] = useState<AddressJigOptions>({});
  const [baseAddress, setBaseAddress] = useState<Profile['baseAddress']>();
  const [addressJigMeta, setAddressJigMeta] = useState<Partial<Profile>>({});
  const [addressDescription, setAddressDescription] = useState<string>();
  const [addressTier, setAddressTier] = useState<Profile['addressJigTier']>();
  const [allowSyntheticDescriptors, setAllowSyntheticDescriptors] = useState(false);
  const [unverifiedFields, setUnverifiedFields] = useState<NonNullable<Profile['unverifiedFields']>>([]);
  const [syntheticAddressDescriptor, setSyntheticAddressDescriptor] = useState(false);
  const [shippingAddressType, setShippingAddressType] = useState<'house' | 'apartment' | undefined>();
  const [profileName, setProfileName] = useState('');
  const [groupId, setGroupId] = useState('');
  const [onlyOneCheckout, setOnlyOneCheckout] = useState(true);

  const [email, setEmail] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [password, setPassword] = useState('');

  const [shippingFirstName, setShippingFirstName] = useState('');
  const [shippingLastName, setShippingLastName] = useState('');
  const [shippingName, setShippingName] = useState('');
  const [shippingNameOverridden, setShippingNameOverridden] = useState(false);
  const [shippingPhone, setShippingPhone] = useState('');
  const [shippingAddress1, setShippingAddress1] = useState('');
  const [shippingAddress2, setShippingAddress2] = useState('');
  const [shippingCity, setShippingCity] = useState('');
  const [shippingState, setShippingState] = useState('');
  const [shippingZip, setShippingZip] = useState('');
  const [shippingCountry, setShippingCountry] = useState('US');

  const [billingSameAsShipping, setBillingSameAsShipping] = useState(true);
  const [billingFirstName, setBillingFirstName] = useState('');
  const [billingLastName, setBillingLastName] = useState('');
  const [billingName, setBillingName] = useState('');
  const [billingPhone, setBillingPhone] = useState('');
  const [billingAddress1, setBillingAddress1] = useState('');
  const [billingAddress2, setBillingAddress2] = useState('');
  const [billingCity, setBillingCity] = useState('');
  const [billingState, setBillingState] = useState('');
  const [billingZip, setBillingZip] = useState('');
  const [billingCountry, setBillingCountry] = useState('US');

  const [selectedCardId, setSelectedCardId] = useState<string>('');
  const [cardFilter, setCardFilter] = useState<CardPickerFilter>({ query: '', usage: 'all' });
  const cardUsageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of profiles) {
      if (p.groupId === groupId && p.id !== editingProfileId && p.cardId) {
        counts.set(p.cardId, (counts.get(p.cardId) || 0) + 1);
      }
    }
    return counts;
  }, [profiles, groupId, editingProfileId]);
  const usedCards = useMemo(() => new Set(cardUsageCounts.keys()), [cardUsageCounts]);
  const shownCards = filterPickerCards(cards, cardFilter, usedCards);
  const [cardReview, setCardReview] = useState<Profile['cardReview']>();
  const [cardNickname, setCardNickname] = useState('');
  const [cardType, setCardType] = useState('Visa');
  const [nameOnCard, setNameOnCard] = useState('');
  const [matchCardNameToShipping, setMatchCardNameToShipping] = useState(false);
  const [cardNumberLast4, setCardNumberLast4] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [encryptedCardNumber, setEncryptedCardNumber] = useState<string | undefined>();
  const [showCardNumber, setShowCardNumber] = useState(false);
  const [cardError, setCardError] = useState('');
  const [showManualValidation,setShowManualValidation]=useState(false);
  const [savingCard, setSavingCard] = useState(false);
  const [revealingCard, setRevealingCard] = useState(false);
  const cardRequest = useRef(0);
  const addressBaseline = useRef<Profile | undefined>(undefined);
  const paymentEdited = useRef(false);
  const nonNoteEdits=useRef(false);
  const approvedBillingFix=useRef<Partial<Profile>|undefined>(undefined);
  const billingContactEdited=useRef(new Set<string>());
  const billingContactKeys=['billingName','billingFirstName','billingLastName','billingPhone']as const;
  const closeProfile = () => { cardRequest.current++; if(embedded)onDismiss?.();else setSingleModalOpen(false); setCardNumber(''); setCardCvv(''); setShowCardNumber(false); };

  const [expirationMonth, setExpirationMonth] = useState('08');
  const [expirationYear, setExpirationYear] = useState('2028');
  const [cvvNote, setCvvNote] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [encryptedCardCvv, setEncryptedCardCvv] = useState<string | undefined>();

  // Lock states for fields
  const [lockedFields, setLockedFields] = useState<Record<string, boolean>>({});

  // Field undo history stack: fieldKey -> previousValues[]
  const [fieldHistory, setFieldHistory] = useState<Record<string, string[]>>({});

  // Collapsible sections
  const [openSections, setOpenSections] = useState({
    profile: true,
    contact: true,
    shipping: true,
    billing: false,
    payment: true
  });

  // Address Tools modal popup
  const [addressToolsOpen, setAddressToolsOpen] = useState(false);

  // Gender preference for first name randomizer
  const [nameGender, setNameGender] = useState<'mixed' | 'masculine' | 'feminine' | 'neutral'>('mixed');

  // Load existing profile on edit
  useEffect(() => {
    paymentEdited.current = false;
    nonNoteEdits.current=false;approvedBillingFix.current=undefined;
    billingContactEdited.current.clear();
    setNotes(editingProfile?.notes??[]);setNotePending(false);
    setDraftStatus(editingProfile?.status==='incomplete'?'incomplete':'complete');
    setCardStatusRequested(false);
    addressBaseline.current = editingProfile ? structuredClone(editingProfile) : undefined;
    setCardReview(editingProfile?.cardReview);
    cardRequest.current++; setCardNumber(''); setShowCardNumber(false); setCardError(''); setRevealingCard(false);
    if (editingProfile) {
      setProfileName(editingProfile.profileName || '');
      setMatchProfileNameToEmail(editingProfile.matchProfileNameToEmail || false);
      setMatchProfileNameToFullName(!editingProfile.matchProfileNameToEmail && !!editingProfile.matchProfileNameToFullName);
      const savedGroup = groups.find(g => g.id === editingProfile.groupId);
      setMatchProfileNameToGroup(!editingProfile.matchProfileNameToEmail && !editingProfile.matchProfileNameToFullName && !!savedGroup && followsGroupNumbering(editingProfile.profileName, savedGroup));
      setAddressJigMeta({});
      setAddressOptions(editingProfile.addressJigOptions || {});
      setBaseAddress(editingProfile.baseAddress);
      setAddressDescription(editingProfile.addressJigDescription); setAddressTier(editingProfile.addressJigTier);
      setShippingAddressType(editingProfile.addressJigOptions?.addressType ?? editingProfile.shippingAddressType);
      setAllowSyntheticDescriptors(!!editingProfile.allowSyntheticDescriptors);
      setSyntheticAddressDescriptor(!!editingProfile.syntheticAddressDescriptor);
      setUnverifiedFields(editingProfile.unverifiedFields || []);
      setGroupId(editingProfile.groupId || (groups[0]?.id || ''));
      setOnlyOneCheckout(editingProfile.onlyOneCheckout ?? true);
      setEmail(editingProfile.email || '');
      setAccountEmail(editingProfile.accountEmail || '');
      setPassword(editingProfile.password || '');
      setShippingFirstName(editingProfile.shippingFirstName || '');
      setShippingLastName(editingProfile.shippingLastName || '');
      setShippingName(editingProfile.shippingName || '');
      setShippingNameOverridden(!!editingProfile.shippingName && editingProfile.shippingName !== `${editingProfile.shippingFirstName} ${editingProfile.shippingLastName}`.trim());
      setShippingPhone(editingProfile.shippingPhone || '');
      setShippingAddress1(editingProfile.shippingAddress1 || '');
      setShippingAddress2(editingProfile.shippingAddress2 || '');
      setShippingCity(editingProfile.shippingCity || '');
      setShippingState(editingProfile.shippingState || '');
      setShippingZip(editingProfile.shippingZip || '');
      setShippingCountry(editingProfile.shippingCountry ?? '');
      setBillingSameAsShipping(editingProfile.billingSameAsShipping ?? true);
      setDraftIdentity(editingProfile.coreIdentity); setForcedFallback(editingProfile.generationTier === 'fallback_overflow' && !!editingProfile.fallbackPermitted);
      setBillingFirstName(editingProfile.billingFirstName || '');
      setBillingLastName(editingProfile.billingLastName || '');
      setBillingName(editingProfile.billingName || '');
      setBillingPhone(editingProfile.billingPhone || '');
      setBillingAddress1(editingProfile.billingAddress1 || '');
      setBillingAddress2(editingProfile.billingAddress2 || '');
      setBillingCity(editingProfile.billingCity || '');
      setBillingState(editingProfile.billingState || '');
      setBillingZip(editingProfile.billingZip || '');
      setBillingCountry(editingProfile.billingCountry || 'US');
      setSelectedCardId(editingProfile.cardId || '');
      setCardNickname(editingProfile.cardNickname || '');
      setCardType(editingProfile.cardType || 'Visa');
      setNameOnCard(editingProfile.nameOnCard || '');
      setMatchCardNameToShipping(false);
      setCardNumberLast4(editingProfile.cardNumberLast4 || '');
      setEncryptedCardNumber(editingProfile.cardId ? cards.find(c => c.id === editingProfile.cardId)?.encryptedCardNumber : editingProfile.encryptedCardNumber);
      setExpirationMonth(editingProfile.expirationMonth || '08');
      setExpirationYear(editingProfile.expirationYear || '2028');
      setCvvNote(editingProfile.cvvNote || '');
      setEncryptedCardCvv(editingProfile.cardId ? cards.find(c => c.id === editingProfile.cardId)?.encryptedCardCvv : editingProfile.encryptedCardCvv);
    } else {
      setDraftIdentity(undefined); setForcedFallback(false);
      // New profile defaults
      const defaultGroup = groups.some(g => g.id === filterGroupId) ? filterGroupId : groups[0]?.id || '';
      setGroupId(defaultGroup);
      setMatchProfileNameToEmail(false);
      setMatchProfileNameToFullName(false);
      setMatchProfileNameToGroup(false);
      setAddressJigMeta({});
      setAddressOptions({}); setBaseAddress(undefined); setAddressDescription(undefined); setAddressTier(undefined);
      setShippingAddressType('house');
      setAllowSyntheticDescriptors(false);
      setSyntheticAddressDescriptor(false);
      setUnverifiedFields([]);
      setProfileName(`PROFILE-${Math.floor(100 + Math.random() * 900)}`);
      setOnlyOneCheckout(true);
      setEmail('');
      setAccountEmail('');
      setPassword('');
      setShippingFirstName('');
      setShippingLastName('');
      setShippingName('');
      setShippingNameOverridden(false);
      setShippingPhone('');
      setShippingAddress1('');
      setShippingAddress2('');
      setShippingCity('');
      setShippingState('');
      setShippingZip('');
      setShippingCountry('US');
      setBillingSameAsShipping(true);
      setBillingFirstName('');
      setBillingLastName('');
      setBillingName('');
      setBillingPhone('');
      setBillingAddress1('');
      setBillingAddress2('');
      setBillingCity('');
      setBillingState('');
      setBillingZip('');
      setBillingCountry('US');
      setSelectedCardId('');
      setCardNickname('');
      setCardType('Visa');
      setNameOnCard('');
      setMatchCardNameToShipping(false);
      setCardNumberLast4('');
      setEncryptedCardNumber(undefined); setEncryptedCardCvv(undefined);
      setExpirationMonth('08');
      setExpirationYear('2028');
      setCvvNote('');
    }
    setFieldHistory({});
    setLockedFields({});
  }, [editingProfile, singleModalOpen, groups]);

  // Sync shipping name when first or last changes, and auto-match card name if enabled
  useEffect(() => {
    let currentFullName = shippingName;
    if (!shippingNameOverridden) {
      currentFullName = `${shippingFirstName} ${shippingLastName}`.trim();
      setShippingName(currentFullName);
    }

  }, [shippingFirstName, shippingLastName, shippingNameOverridden, matchCardNameToShipping, shippingName]);

  // Sync card details if card is selected from vault
  const handleSelectCard = (cardId: string) => {
    setCardStatusRequested(true);
    nonNoteEdits.current=true;
    paymentEdited.current = true;
    cardRequest.current++; setCardNumber(''); setShowCardNumber(false); setCardError(''); setRevealingCard(false);
    setSelectedCardId(cardId);
    setCardCvv('');
    if (!cardId) {
      setCardReview(undefined);
      setCardNickname(''); setEncryptedCardNumber(undefined); setEncryptedCardCvv(undefined); setCardNumberLast4('');
      return;
    }
    const card = cards.find(c => c.id === cardId);
    if (card) {
      setCardReview(captureCardReview(card.id, card));
      setCardNickname(card.nickname);
      setCardType(card.brand);
      setNameOnCard(card.cardholderName);
      setCardNumberLast4(card.last4);
      setEncryptedCardNumber(card.encryptedCardNumber);
      setEncryptedCardCvv(card.encryptedCardCvv);
      setExpirationMonth(card.expirationMonth);
      setExpirationYear(card.expirationYear);
      setCvvNote(`REF-${card.last4}`);
      // Billing saved with the card loads together with it.
      const billing = cardBillingFields(card);
      if (billing.billingName) {
        ['billingName','billingFirstName','billingLastName'].forEach(key=>billingContactEdited.current.add(key));
        if(billing.billingPhone)billingContactEdited.current.add('billingPhone');
        setBillingSameAsShipping(false);
        setBillingName(billing.billingName); setBillingFirstName(billing.billingFirstName || ''); setBillingLastName(billing.billingLastName || '');
        if (billing.billingPhone) setBillingPhone(billing.billingPhone);
        setBillingAddress1(billing.billingAddress1 || ''); setBillingAddress2(billing.billingAddress2 || '');
        setBillingCity(billing.billingCity || ''); setBillingState(billing.billingState || '');
        setBillingZip(billing.billingZip || ''); setBillingCountry(billing.billingCountry || 'US');
        setDraftIdentity(previous => previous && { ...previous, firstName: billing.billingFirstName || '', lastName: billing.billingLastName || '', billingName: billing.billingName!, phone: billing.billingPhone || previous.phone });
        setOpenSections(prev => ({ ...prev, billing: true }));
      }
    }
  };

  // Field undo recorder
  const recordFieldChange = (fieldKey: string, currentValue: string) => {
    nonNoteEdits.current=true;
    setFieldHistory(prev => ({
      ...prev,
      [fieldKey]: [...(prev[fieldKey] || []), currentValue]
    }));
  };

  const undoFieldChange = (fieldKey: string, setter: (val: string) => void) => {
    const history = fieldHistory[fieldKey];
    if (!history || history.length === 0) return;
    const previous = history[history.length - 1];
    setter(previous);
    setFieldHistory(prev => ({
      ...prev,
      [fieldKey]: prev[fieldKey].slice(0, -1)
    }));
  };

  const toggleLock = (fieldKey: string) => {
    nonNoteEdits.current=true;
    setLockedFields(prev => ({ ...prev, [fieldKey]: !prev[fieldKey] }));
  };

  // Section toggle
  const toggleSection = (section: keyof typeof openSections) => {
    setOpenSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const resolvedAddressOptions = useMemo(()=>({...addressOptions,addressType:shippingAddressType,allowSyntheticDescriptors}),[addressOptions,shippingAddressType,allowSyntheticDescriptors]);

  const fullNameValue = [shippingFirstName, shippingLastName].filter(Boolean).join(' ').trim();
  const selectedGroup = groups.find(g => g.id === groupId);
  // Group name + number: keeps a name that already follows it, otherwise the next number in the group.
  const groupNumberedName = selectedGroup ? groupProfileName(selectedGroup, { id: editingProfileId || 'draft', groupId: editingProfile?.groupId || '', profileName: editingProfile?.profileName || '' }, profiles) : profileName;
  const syncedProfileName = matchProfileNameToEmail ? email || profileName : matchProfileNameToFullName ? fullNameValue || profileName : matchProfileNameToGroup ? groupNumberedName : profileName;
  const nameSource: NameSource = matchProfileNameToEmail ? 'email' : matchProfileNameToFullName ? 'fullName' : matchProfileNameToGroup ? 'group' : 'custom';
  const setNameSource = (source: NameSource) => {
    nonNoteEdits.current=true;
    if (source === 'custom') setProfileName(syncedProfileName);
    setMatchProfileNameToEmail(source === 'email');
    setMatchProfileNameToFullName(source === 'fullName');
    setMatchProfileNameToGroup(source === 'group');
  };

  const hasCard = !!(selectedCardId || cardNumberLast4 || encryptedCardNumber || cardNumber.replace(/\D/g, ''));
  // The email in the form is this profile's primary email; changing it here is an explicit edit.
  const primaryIdentity = draftIdentity && { ...draftIdentity, email: email.trim() };

  // Validation
  const currentProfileData: Profile = {
    ...editingProfile,
    ...addressJigMeta,
    coreIdentity: primaryIdentity,
    generationTier: forcedFallback ? 'fallback_overflow' : editingProfile?.generationTier,
    fallbackPermitted: forcedFallback || editingProfile?.fallbackPermitted,
    fallbackReason: forcedFallback ? 'forced' : editingProfile?.fallbackReason,
    id: editingProfileId || 'draft',
    profileName: syncedProfileName,
    ...(notes.length||editingProfile?.notes?{notes}:{}),
    matchProfileNameToEmail,
    matchProfileNameToFullName,
    shippingAddressType,
    allowSyntheticDescriptors,
    syntheticAddressDescriptor,
    addressJigOptions: resolvedAddressOptions,
    baseAddress, addressJigDescription:addressDescription, addressJigTier:addressTier,
    lockedFields: [...new Set([...(editingProfile?.lockedFields ?? ['name','email','phone'] as const), ...(lockedFields.email ? ['email' as const] : []), ...(lockedFields.shippingFirstName || lockedFields.shippingLastName ? ['name' as const] : [])])],
    uniqueFields: editingProfile?.uniqueFields ?? ['email','address'],
    unverifiedFields: [...new Set([...unverifiedFields, ...(syntheticAddressDescriptor ? ['address' as const] : [])])],
    groupId,
    onlyOneCheckout,
    email: email.trim(),
    accountEmail,
    password,
    shippingFirstName,
    shippingLastName,
    shippingName,
    shippingPhone,
    shippingAddress1,
    shippingAddress2,
    shippingCity,
    shippingState,
    shippingZip,
    shippingCountry,
    billingSameAsShipping,
    billingFirstName,
    billingLastName,
    billingName,
    billingPhone,
    billingAddress1,
    billingAddress2,
    billingCity,
    billingState,
    billingZip,
    billingCountry,
    cardId: selectedCardId || undefined,
    cardReview: paymentEdited.current && !selectedCardId ? undefined : cardReview,
    addressCardAssignment: paymentEdited.current ? undefined : editingProfile?.addressCardAssignment,
    cardNickname,
    // The form's default card type and expiry are only placeholders until a card is entered.
    cardType: hasCard ? cardType : undefined,
    nameOnCard,
    matchCardNameToShipping,
    cardNumberLast4,
    encryptedCardNumber,
    encryptedCardCvv,
    expirationMonth: hasCard ? expirationMonth : undefined,
    expirationYear: hasCard ? expirationYear : undefined,
    cvvNote,
    createdAt: editingProfile?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const editBillingContact = (changes: Partial<Profile>) => {
    nonNoteEdits.current=true;
    if(['billingName','billingFirstName','billingLastName'].some(key=>Object.hasOwn(changes,key)))['billingName','billingFirstName','billingLastName'].forEach(key=>billingContactEdited.current.add(key));
    if(Object.hasOwn(changes,'billingPhone'))billingContactEdited.current.add('billingPhone');
    const edited = mergeProfileUpdates(currentProfileData, changes);
    setBillingName(changes.billingName ?? edited.billingName ?? '');
    setBillingFirstName(edited.billingFirstName || '');
    setBillingLastName(edited.billingLastName || '');
    if(Object.hasOwn(changes,'billingPhone'))setBillingPhone(edited.billingPhone || '');
    setDraftIdentity(edited.coreIdentity);
  };

  const applyAddressResult = (result: Profile) => {
    nonNoteEdits.current=true;
    setDraftIdentity(result.coreIdentity);
    setBaseAddress(result.baseAddress); setSyntheticAddressDescriptor(!!result.syntheticAddressDescriptor);
    setAddressDescription(result.addressJigDescription); setAddressTier(result.addressJigTier);
    setUnverifiedFields(result.unverifiedFields || []); setShippingAddress1(result.shippingAddress1); setShippingAddress2(result.shippingAddress2 || '');
    // A made-up address is replaced as a whole, so the city, state and ZIP can change too.
    setShippingCity(result.shippingCity); setShippingState(result.shippingState); setShippingZip(result.shippingZip); setShippingCountry(result.shippingCountry);
    setAddressJigMeta(Object.fromEntries(ADDRESS_JIG_FIELDS.map(key => [key, result[key]])));
    if (result.generationTier === 'fallback_overflow') setForcedFallback(true);
  };
  // Form defaults and live vault values must not silently repair existing payment inconsistencies.
  const unchangedPayment = editingProfile && !paymentEdited.current
    ? Object.fromEntries(paymentFields.map(key => [key, editingProfile[key]])) : undefined;
  if (unchangedPayment) Object.assign(currentProfileData, unchangedPayment);
  const preserveExistingBillingContact=!!editingProfile&&(!!editingProfile.coreIdentity||billingContactEdited.current.size>0);
  if(preserveExistingBillingContact)for(const key of billingContactKeys)if(!billingContactEdited.current.has(key)){if(Object.hasOwn(editingProfile,key))currentProfileData[key]=editingProfile[key];else delete currentProfileData[key];}
  const saveIdentity = captureCoreIdentity(currentProfileData);
  saveIdentity.payment = unchangedPayment
    ? { ...(editingProfile!.coreIdentity?.payment ?? unchangedPayment) }
    : { ...captureCoreIdentity({ ...currentProfileData, coreIdentity: undefined }).payment, nameOnCard: currentProfileData.nameOnCard };
  if(editingProfile&&email.trim()!==editingProfile.email)saveIdentity.email=email.trim();
  const validationProfile = { ...currentProfileData, coreIdentity: saveIdentity };
  // Older records may store only the combined billing name. The temporary validation snapshot
  // must use the same inferred parts, without persisting them or masking an existing disagreement.
  if (editingProfile && !editingProfile.coreIdentity && !primaryIdentity && billingName.trim()) {
    validationProfile.billingFirstName ||= saveIdentity.firstName;
    validationProfile.billingLastName ||= saveIdentity.lastName;
  }
  const rawChecked = validateProfile(validationProfile, profiles, cards);
  const cardConflicts = billingContactConflicts(currentProfileData, cards.find(card => card.id === selectedCardId), editingProfile || undefined);
  const checked = cardConflicts.length
    ? { ...rawChecked, status: 'error' as const, issues: [...rawChecked.issues, ...cardConflicts.map(message => ({ field: 'billing', message, severity: 'error' as const }))] }
    : rawChecked;
  // Values repeated inside the destination group are listed here; they never block saving.
  const peerWarnings = useMemo(() => createProfilePeerWarnings(profiles, groupId, editingProfileId || 'draft'), [profiles, groupId, editingProfileId]);
  const repeats = editingProfileId ? peerWarnings(currentProfileData) : [];
  const validation = repeats.length ? { ...checked, status: checked.status === 'error' ? 'error' as const : 'warning' as const, issues: [...checked.issues, ...repeats.map(message => ({ field: 'repeated', message, severity: 'warning' as const }))] } : checked;
  const cardAssignmentCheck = cardStatusRequested ? recheckCardAssignment(editingProfile ?? validationProfile, validationProfile, cards, profiles) : undefined;
  const displayedStatus = cardAssignmentCheck?.status ?? draftStatus;
  const displayedIncompleteReasons = cardAssignmentCheck?.incompleteReasons ?? editingProfile?.incompleteReasons;

  // Save handler
  const toggleCardNumber = async () => {
    if (showCardNumber) { setShowCardNumber(false); return; }
    if (cardNumber || !encryptedCardNumber) { setShowCardNumber(true); return; }
    const request = cardRequest.current;
    setRevealingCard(true); setCardError('');
    try {
      const result = await window.desktopApp?.decryptCardNumber(encryptedCardNumber);
      if (request !== cardRequest.current) return;
      if (!result?.value) throw new Error(result?.error || 'Open the desktop app to unlock the saved number.');
      setCardNumber(result.value); setShowCardNumber(true);
    } catch (error) { if (request === cardRequest.current) setCardError((error as Error).message); }
    finally { if (request === cardRequest.current) setRevealingCard(false); }
  };

  const handleSave = async (incomplete = false, deferReview = false, addressChoice?: 'restore') => {
    setShowManualValidation(true);
    if (savingCard || revealingCard) return;
    if(notePending){setCardError('Add or update your unfinished note before saving the profile, or cancel the note.');return;}
    setCardError(''); setSavingCard(true);
    try {
      // Notes and explicitly approved name-only fixes use validated patches, never a whole-form rebaseline.
      if(!addressChoice&&editingProfile&&!nonNoteEdits.current&&(approvedBillingFix.current||JSON.stringify(notes)!==JSON.stringify(editingProfile.notes??[]))&&(incomplete||currentProfileData.addressReview?.state!=='pending')){
        const failure=updateProfile(editingProfile.id,{...approvedBillingFix.current,...(JSON.stringify(notes)!==JSON.stringify(editingProfile.notes??[])?{notes}:{}),status:incomplete?'incomplete':'complete'});
        if(failure)throw new Error(failure);
        showToast('Saved');closeProfile();return;
      }
      let addressData = preserveAddressReview(editingProfile || addressBaseline.current, currentProfileData);
      const warning = manualAddressWarning(addressBaseline.current, addressData);
      if (addressChoice === 'restore' && addressBaseline.current) {
        addressData = cancelAddressCorrection(addressBaseline.current, addressData);
        applyAddressResult(addressData);
        setShippingAddressType(addressData.shippingAddressType);
        setAddressOptions(addressData.addressJigOptions || {});
        addressBaseline.current = addressData;
      } else if (warning && !(incomplete && (deferReview || currentProfileData.addressReview?.state === 'pending'))) {
        if (!window.confirm(warning)) {
          if (addressBaseline.current) {
            const restored=cancelAddressCorrection(addressBaseline.current,addressData);
            applyAddressResult(restored);
            setShippingAddressType(restored.shippingAddressType);
            setAddressOptions(restored.addressJigOptions || {});
          }
          return;
        }
        addressData = confirmManualAddressCorrection(addressBaseline.current, addressData);
        addressBaseline.current = addressData;
        applyAddressResult(addressData); setAddressOptions(addressData.addressJigOptions || {}); setShippingAddressType(addressData.shippingAddressType);
        setBillingSameAsShipping(addressData.billingSameAsShipping);
        setBillingAddress1(addressData.billingAddress1 || ''); setBillingAddress2(addressData.billingAddress2 || '');
        setBillingCity(addressData.billingCity || ''); setBillingState(addressData.billingState || '');
        setBillingZip(addressData.billingZip || ''); setBillingCountry(addressData.billingCountry || '');
      }
      const digits = cardNumber.replace(/\D/g, '');
      const payment: Partial<Profile> = {};
      if (digits && !unchangedPayment) {
        if (digits.length === 4) { payment.encryptedCardNumber = undefined; }
        else {
          if (!window.desktopApp) throw new Error('Open the desktop app to save a full card number.');
          const result = await window.desktopApp.encryptCardNumber(digits);
          if (!result.value) throw new Error(result.error || 'Could not save the card number.');
          payment.encryptedCardNumber = result.value;
        }
        payment.cardNumberLast4 = digits.slice(-4);
      }
      // A linked vault card keeps its own encrypted CVV; only a typed code is encrypted here.
      if (cardCvv && !selectedCardId) {
        if (!/^\d{3,4}$/.test(cardCvv)) throw new Error('CVV must have 3 or 4 digits.');
        if (!window.desktopApp) throw new Error('Open the desktop app to save a CVV.');
        const result = await window.desktopApp.encryptCardCvv(cardCvv);
        if (!result.value) throw new Error(result.error || 'Could not save the CVV.');
        payment.encryptedCardCvv = result.value;
      }
      const draft = { ...addressData, ...payment };
      const identity = { ...saveIdentity, payment: unchangedPayment ? saveIdentity.payment : { ...captureCoreIdentity({ ...draft, coreIdentity: undefined }).payment, nameOnCard: draft.nameOnCard } };
      const data = { ...preserveCoreIdentity({ ...draft, status: incomplete ? 'incomplete' as const : 'complete' as const, generationTier: forcedFallback ? 'fallback_overflow' : draft.generationTier ?? 'base_jig' }, identity), ...unchangedPayment, ...(preserveExistingBillingContact?Object.fromEntries(billingContactKeys.map(key=>[key,currentProfileData[key]])):{}), ...confirmedCorrectionBilling(draft) };
      const assigned = paymentEdited.current ? recheckCardAssignment(editingProfile ?? data, data, useProfileStore.getState().cards, profiles) : data;
      const checked = prepareProfileSave({ ...assigned, status: incomplete ? 'incomplete' : assigned.status }, useProfileStore.getState().cards, editingProfile || undefined);
      if (!incomplete && cardConflicts.length) throw new Error(cardConflicts.join(' '));
      if (checked.errors.length) throw new Error(`${checked.errors.join(' ')} Save as Incomplete to keep unfinished work.`);
      if (editingProfileId) {
        const error = updateProfile(editingProfileId, checked.profile);
        if (error) throw new Error(error);
      } else if (incomplete || addressData.addressManualCorrection) stagePreview([checked.profile], groupId, 'new', false);
      else stagePreview([randomizeDraftAddress(checked.profile, profiles)], groupId);

      if(editingProfileId)showToast('Saved');
      closeProfile();
    } catch (error) { setCardError((error as Error).message); setOpenSections(prev => ({ ...prev, payment: true })); }
    finally { setSavingCard(false); }
  };

  const forceFallback = () => {
    nonNoteEdits.current=true;
    setDraftIdentity(previous => previous ?? captureCoreIdentity(currentProfileData));
    setForcedFallback(true);
  };

  if (!singleModalOpen && !embedded) return null;

  return (
    <div role={embedded?'region':'dialog'} aria-modal={embedded?undefined:true} aria-label={embedded?'Selected profile editor':editingProfileId ? 'Edit Profile' : 'Add One Profile'} className={embedded?'hc-editor hc-panel':'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4'} data-panel-tab={embedded?panelTab:undefined} data-manual-tab={!embedded?panelTab:undefined} onChangeCapture={e=>{const target=e.target;if(target instanceof Element&&!target.closest('.hc-notes')&&target.getAttribute('aria-label')!=='Profile Status')nonNoteEdits.current=true;if(embedded)onDirtyChange?.(true);}}>
      <div className={(embedded?'hc-editor-inner ':'hc-manual-profile-dialog ')+"flex flex-col h-[92vh] w-full max-w-4xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden animate-in fade-in zoom-in-95 duration-150"}>
        {embedded && editingProfile && <><header className="hc-editor-header"><GroupEmblem group={groups.find(g=>g.id===groupId)} large/><div><h2>{syncedProfileName}</h2><ProfileStatusBadge profile={{...editingProfile,status:displayedStatus}}/></div><button className="hc-icon" aria-label="Selected profile actions" onClick={e=>panelContext.open(e,compactProfileActions(profileMenuItems(editingProfile,profiles)))}><MoreHorizontal size={21}/></button></header><nav className="hc-editor-tabs" role="tablist" aria-label="Profile details tabs" onKeyDown={e=>{const names=['Details','Addresses','Payment','Settings','Notes'];if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const i=names.indexOf(panelTab),n=e.key==='Home'?0:e.key==='End'?4:(i+(e.key==='ArrowRight'?1:4))%5;setPanelTab(names[n]);e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[n]?.focus();}}}>{['Details','Addresses','Payment','Settings','Notes'].map(t=><button key={t} type="button" role="tab" tabIndex={panelTab===t?0:-1} aria-selected={panelTab===t} onClick={()=>setPanelTab(t)}>{React.createElement(editorTabIcons[t as keyof typeof editorTabIcons],{size:15})}{t==='Addresses'?'Shipping':t==='Payment'?'Billing':t}</button>)}</nav></>}
        {/* Titlebar Header */}
        {!embedded&&<div className="hc-modal-titlebar hc-manual-profile-heading flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-6 py-4 bg-slate-50/50 dark:bg-slate-800/50">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/60 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400">
              <User className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingProfileId ? `Edit Profile: ${syncedProfileName}` : 'Add One Profile'}
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{editingProfileId ? 'Update fields & formatting' : 'Enter profile details and review before saving'}</span>
                <span>·</span>
                <span className={!cardError && validation.status === 'valid' ? 'text-emerald-600 dark:text-emerald-400 font-medium' : validation.status === 'warning' ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-rose-600 dark:text-rose-400 font-medium'}>
                  {cardError ? 'Needs attention · see error below' : validation.status === 'valid' ? '✓ Ready to Save' : !editingProfileId&&!showManualValidation?'Complete required fields':`${validation.issues.length} item(s) need attention`}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={closeProfile} disabled={savingCard}
              className="rounded-lg p-1.5 text-slate-400 dark:text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 hover:text-slate-700 dark:hover:text-slate-300 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>}
        {!embedded&&<nav className="hc-editor-tabs hc-manual-tabs" role="tablist" aria-label="Manual entry sections" onKeyDown={event=>{const options=["Details","Addresses","Payment","Notes"];if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;event.preventDefault();const i=options.indexOf(panelTab),next=event.key==="Home"?0:event.key==="End"?3:(i+(event.key==="ArrowRight"?1:3))%4;setPanelTab(options[next]);event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();}}>{(['Details','Addresses','Payment','Notes'] as const).map(t=><button key={t} type="button" role="tab" tabIndex={panelTab===t?0:-1} aria-selected={panelTab===t} onClick={()=>setPanelTab(t)}>{React.createElement(editorTabIcons[t],{size:15})}{t==='Addresses'?'Shipping':t==='Payment'?'Billing':t}</button>)}</nav>}

        {cardError && <p role="alert" className="hc-notice mx-6 my-2 max-h-24 shrink-0 overflow-y-auto">{cardError}</p>}
        {currentProfileData.addressReview?.state === 'pending' && <div role="status" aria-label="Pending address review" className="mx-6 my-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"><p className="min-w-40 flex-1"><strong>Address review required.</strong> Review the change, or restore the approved address, before exporting.</p><button type="button" disabled={savingCard || revealingCard} onClick={() => handleSave(false)} className="rounded-lg border border-amber-400 px-3 py-2 font-semibold">Review and save address</button><button type="button" disabled={savingCard || revealingCard} onClick={() => handleSave(false, false, 'restore')} className="rounded-lg border border-amber-300 px-3 py-2">Restore approved address</button></div>}
        {/* Scrollable Form Body */}
        <div className="hc-editor-body flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {embedded && displayedStatus==='incomplete' && !!displayedIncompleteReasons?.length && <div className="hc-notice hc-draft-reasons"><strong>Incomplete:</strong><span>{displayedIncompleteReasons!.join('; ')}</span></div>}
          {/* Validation banner if issues */}
          {validation.issues.length > 0 && (embedded || !!editingProfileId || showManualValidation) && (
            <div className={`p-3.5 rounded-xl border text-[13px] space-y-1 ${
              validation.status === 'error'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-400'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400'
            }`}>
              <div className="flex items-center gap-2 font-medium">
                {validation.status === 'error' ? (
                  <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                <span>Problems to review ({validation.issues.length}):</span>
              </div>
              <ul className="list-disc list-inside space-y-0.5 text-zinc-600 dark:text-slate-300 pl-1">
                {validation.issues.slice(0, 3).map((issue, idx) => (
                  <li key={idx}>
                    <strong className="text-zinc-700 dark:text-slate-300 capitalize">{issue.field}:</strong> {issue.message}
                  </li>
                ))}
                {validation.issues.length > 3 && (
                  <li>...and {validation.issues.length - 3} more issues</li>
                )}
              </ul>
            </div>
          )}

          {(()=>{const fix=billingNameCorrection(currentProfileData,cards);return fix.changes?<button className="hc-button" type="button" onClick={()=>{if(window.confirm('Set billing name to the linked cardholder "'+fix.name+'"? Only the profile billing-name fields will change. Save the profile to apply.')){const otherEdits=nonNoteEdits.current;editBillingContact(fix.changes!);nonNoteEdits.current=otherEdits;approvedBillingFix.current=fix.changes;onDirtyChange?.(true);}}}>Fix Warning</button>:null;})()}
          {embedded && panelTab==='Details' && <>
<section className="hc-details-section"><h3>Profile Information</h3><div className="hc-details-grid">
<label>Profile Name<input aria-label="Profile Name" value={syncedProfileName} onChange={e=>{setNameSource('custom');setProfileName(e.target.value);}}/></label>
<label>Group<select aria-label="Profile Group" value={groupId} onChange={e=>setGroupId(e.target.value)}>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
<label>Status<select aria-label="Profile Status" value={displayedStatus} onChange={e=>{setCardStatusRequested(false);setDraftStatus(e.target.value as typeof draftStatus);}}><option value="complete">Active</option><option value="incomplete">Incomplete</option></select></label></div></section>
<section className="hc-details-section"><h3>Contact Information</h3><div className="hc-details-grid">
<label>First Name<input aria-label="First Name" value={shippingFirstName} onChange={e=>setShippingFirstName(e.target.value)}/></label>
<label>Last Name<input aria-label="Last Name" value={shippingLastName} onChange={e=>setShippingLastName(e.target.value)}/></label>
<label>Shipping Name<input aria-label="Shipping Name" value={shippingName} onChange={e=>{setShippingNameOverridden(true);setShippingName(e.target.value);}}/></label>
<label>Billing Name<input aria-label="Billing Name" value={billingName} onChange={e=>editBillingContact({billingName:e.target.value})}/></label>
<label>Email<span className="hc-input-copy"><input aria-label="Email" value={email} onChange={e=>setEmail(e.target.value)}/><CopyFieldButton value={email} label="email"/></span></label>
<label>Phone<span className="hc-input-copy"><input aria-label="Phone" value={shippingPhone} onChange={e=>setShippingPhone(e.target.value)}/><CopyFieldButton value={shippingPhone} label="phone"/></span></label>
<label>Account email<input aria-label="Account email" value={accountEmail} onChange={e=>setAccountEmail(e.target.value)}/></label><label>Account password<input aria-label="Account password" type="password" autoComplete="off" value={password} onChange={e=>setPassword(e.target.value)}/></label>
</div></section></>}
{embedded&&panelTab==='Settings'&&<section className="hc-settings"><h3>Profile options</h3><label><input type="checkbox" checked={onlyOneCheckout} onChange={e=>setOnlyOneCheckout(e.target.checked)}/>Only One Checkout</label><label>Profile name source<select aria-label="Profile name source" value={nameSource} onChange={e=>setNameSource(e.target.value as NameSource)}><option value="custom">Type a name</option><option value="email">Use email</option><option value="fullName">Use full name</option><option value="group">Group name + #</option></select></label><label>Name tool gender<select value={nameGender} onChange={e=>setNameGender(e.target.value as typeof nameGender)}>{['mixed','masculine','feminine','neutral'].map(g=><option key={g}>{g}</option>)}</select></label><p>Address information is in Shipping. Payment references are in Billing.</p>{!!currentProfileData.unverifiedFields?.length&&<details><summary>Generation information</summary><p>Generated fields: {currentProfileData.unverifiedFields.join(', ')}. These are provenance details, not external verification or completion failures.</p></details>}</section>}
<div hidden={panelTab!=='Notes'}><ProfileNotesEditor notes={notes} onChange={value=>{setNotes(value);onDirtyChange?.(true);}} onDirty={()=>onDirtyChange?.(true)} onPendingChange={setNotePending}/></div>
          {/* Section 1: Profile Information */}
          <div data-editor-section="profile" className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('profile')}
              className="w-full flex items-center justify-between px-5 py-3.5 bg-white dark:bg-slate-900 hover:bg-purple-50/50 dark:hover:bg-purple-950/50 transition-colors text-left"
            >
              <span className="text-sm font-semibold text-zinc-900 dark:text-slate-100">
                1. Profile Information
              </span>
              {openSections.profile ? <ChevronUp className="h-4 w-4 text-zinc-500 dark:text-slate-400" /> : <ChevronDown className="h-4 w-4 text-zinc-500 dark:text-slate-400" />}
            </button>

            {openSections.profile && (
              <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm border-t border-zinc-200/70 dark:border-slate-800/70">
                {/* Profile Name */}
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Profile Name</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={syncedProfileName}
                      disabled={nameSource !== 'custom' || lockedFields['profileName']}
                      onChange={e => setProfileName(e.target.value)}
                      placeholder="e.g. TARGET-001"
                      className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                    {/* Lock */}
                    <button
                      type="button"
                      title={lockedFields['profileName'] ? 'Unlock field' : 'Lock field'}
                      onClick={() => toggleLock('profileName')}
                      className={`rounded border border-zinc-200 dark:border-slate-800 p-2 transition-colors ${
                        lockedFields['profileName'] ? 'bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400' : 'bg-zinc-100/70 dark:bg-slate-800/70 text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
                      }`}
                    >
                      {lockedFields['profileName'] ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <div role="radiogroup" aria-label="Profile name source" className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-[11px] dark:bg-slate-800">
                    {([['custom', 'Type a name'], ['email', 'Use email'], ['fullName', 'Use full name'], ['group', 'Group name + #']] as const).map(([value, text]) => (
                      <button key={value} type="button" role="radio" aria-checked={nameSource === value} onClick={() => setNameSource(value)}
                        title={value === 'group' ? `Continues the group's numbering, e.g. ${selectedGroup ? groupNumberedName : 'Group1'}` : undefined}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${nameSource === value ? 'bg-white text-purple-700 shadow-2xs dark:bg-slate-900 dark:text-purple-400' : 'text-zinc-500 hover:text-zinc-800 dark:text-slate-400 dark:hover:text-slate-200'}`}>{text}</button>
                    ))}
                  </div>
                </div>

                {/* Group Selection */}
                <div className="space-y-1.5">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Profile Group</label>
                  <select
                    value={groupId}
                    onChange={e => setGroupId(e.target.value)}
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  >
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Only One Checkout */}
                <div className="md:col-span-3 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer text-[13px] text-zinc-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={onlyOneCheckout}
                      onChange={e => setOnlyOneCheckout(e.target.checked)}
                      className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                    />
                    <span>Only One Checkout (Retail bot restriction flag)</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Section 2: Contact Information */}
          <div data-editor-section="contact" className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('contact')}
              className="w-full flex items-center justify-between px-5 py-3.5 bg-white dark:bg-slate-900 hover:bg-purple-50/50 dark:hover:bg-purple-950/50 transition-colors text-left"
            >
              <span className="text-sm font-semibold text-zinc-900 dark:text-slate-100">
                2. Contact Information
              </span>
              {openSections.contact ? <ChevronUp className="h-4 w-4 text-zinc-500 dark:text-slate-400" /> : <ChevronDown className="h-4 w-4 text-zinc-500 dark:text-slate-400" />}
            </button>

            {openSections.contact && (
              <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm border-t border-zinc-200/70 dark:border-slate-800/70">
                {/* Email Address */}
                <div className="space-y-1.5 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Email Address</label>
                    {fieldHistory['email']?.length ? (
                      <button
                        type="button"
                        onClick={() => undoFieldChange('email', setEmail)}
                        className="text-xs text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 flex items-center gap-1"
                      >
                        <RotateCcw className="h-3 w-3" /> Undo
                      </button>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="email"
                      value={email}
                      disabled={lockedFields['email']}
                      onChange={e => { setEmail(e.target.value); setUnverifiedFields(previous => previous.filter(field => field !== 'email')); }}
                      placeholder="user@example.com"
                      className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                    {/* Dice */}
                    <button
                      type="button"
                      title="Generate sample email"
                      onClick={() => {
                        recordFieldChange('email', email);
                        forceFallback();
                        setEmail(generateRandomEmail(shippingFirstName, shippingLastName));
                        setUnverifiedFields(previous => [...new Set([...previous, 'email' as const])]);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                    >
                      <Dices className="h-3.5 w-3.5" />
                    </button>
                    {/* Jig Email */}
                    <button
                      type="button"
                      title="Jig email (Gmail dot trick or plus alias)"
                      onClick={() => {
                        // A Gmail alias is the same mailbox, so it stays a verified, primary email.
                        const dotCap = gmailDotCapacity(email);
                        const idx = dotCap > 0 ? Math.floor(Math.random() * dotCap) : Math.floor(Math.random() * 50);
                        const jigged = jigEmail(email, idx);
                        if (jigged === email) { showToast('Email jigging works on Gmail addresses (dots and +tags). Edit other emails directly.'); return; }
                        recordFieldChange('email', email);
                        setEmail(jigged);
                        if (accountEmail === email) setAccountEmail(jigged);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 p-2 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors"
                    >
                      <Zap className="h-3.5 w-3.5" />
                    </button>
                    {/* Sparkle (Normalize) */}
                    <button
                      type="button"
                      title="Normalize email (lowercase, trim)"
                      onClick={() => {
                        recordFieldChange('email', email);
                        setEmail(normalizeEmail(email));
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                    {/* Clear */}
                    <button
                      type="button"
                      title="Clear field"
                      onClick={() => {
                        recordFieldChange('email', email);
                        setEmail('');
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    {/* Lock */}
                    <button
                      type="button"
                      title={lockedFields['email'] ? 'Unlock field' : 'Lock field'}
                      onClick={() => toggleLock('email')}
                      className={`rounded border border-zinc-200 dark:border-slate-800 p-2 transition-colors ${
                        lockedFields['email'] ? 'bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400' : 'bg-zinc-100/70 dark:bg-slate-800/70 text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
                      }`}
                    >
                      {lockedFields['email'] ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Pick from saved email list */}
                <div className="space-y-1.5">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Load From Email List</label>
                  <select
                    onChange={e => {
                      // Saved entries may be email:password; the password fills the account password.
                      const [account] = parseAccounts(e.target.value);
                      if (account) {
                        recordFieldChange('email', email);
                        setEmail(account.email);
                        if (account.password) setPassword(account.password);
                        setUnverifiedFields(previous => previous.filter(field => field !== 'email'));
                      }
                    }}
                    defaultValue=""
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-[13px] text-zinc-700 dark:text-slate-300 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  >
                    <option value="">Select email...</option>
                    {savedLists
                      .filter(l => l.type === 'email')
                      .flatMap(l => l.items)
                      .map((item, idx) => {
                        const [account] = parseAccounts(item);
                        return account ? (
                          <option key={idx} value={item}>
                            {account.email}{account.password ? ' (with password)' : ''}
                          </option>
                        ) : null;
                      })}
                  </select>
                </div>

                {/* Account Email (Optional) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Account Email (if different)</label>
                    <button
                      type="button"
                      onClick={() => setAccountEmail(email)}
                      className="text-xs text-amber-600 dark:text-amber-400 hover:text-purple-700 dark:hover:text-purple-400"
                    >
                      Copy Profile Email
                    </button>
                  </div>
                  <input
                    type="email"
                    value={accountEmail}
                    onChange={e => setAccountEmail(e.target.value)}
                    placeholder="account@store.com"
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  />
                </div>

                {/* Password (Optional) */}
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Account Password (Optional)</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="Account password for checkout bot login"
                      className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                    <button
                      type="button"
                      title="Generate strong random password"
                      onClick={() => {
                        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#$';
                        let pass = '';
                        for (let i = 0; i < 14; i++) pass += chars.charAt(Math.floor(Math.random() * chars.length));
                        setPassword(pass);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                    >
                      <Dices className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Shipping Information */}
          <div data-editor-section="shipping" className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <div className="w-full flex items-center justify-between px-5 py-3.5 bg-white dark:bg-slate-900 hover:bg-purple-50/50 dark:hover:bg-purple-950/50 transition-colors text-left">
              <span className="text-sm font-semibold text-zinc-900 dark:text-slate-100">
                3. Shipping Information
              </span>
              <div className="flex items-center gap-3">
                {/* Pick from saved addresses */}
                {savedAddresses.length > 0 && (
                  <select
                    onChange={e => {
                      const addr = savedAddresses.find(a => a.id === e.target.value);
                      if (addr) {
                        setShippingFirstName(addr.firstName);
                        setShippingLastName(addr.lastName);
                        setShippingPhone(addr.phone);
                        setSyntheticAddressDescriptor(false);
                        setShippingAddress1(addr.address1);
                        setShippingAddress2(addr.address2 || '');
                        setShippingCity(addr.city);
                        setShippingState(addr.state);
                        setShippingZip(addr.zip);
                        setShippingCountry(addr.country);
                        setBaseAddress(undefined); setAddressDescription(undefined); setAddressTier(undefined);
                        setAddressOptions(addr.addressJigOptions || {});
                        setShippingAddressType(addr.addressJigOptions?.addressType);
                        setAllowSyntheticDescriptors(!!addr.addressJigOptions?.allowSyntheticDescriptors);
                      }
                    }}
                    defaultValue=""
                    className="rounded border border-zinc-300 dark:border-slate-700 bg-zinc-100 dark:bg-slate-800 px-2 py-1 text-[13px] text-amber-600 dark:text-amber-400 focus:outline-none"
                  >
                    <option value="">Load Saved Address...</option>
                    {savedAddresses.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.label} ({a.city}, {a.state})
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  title="Randomize entire address"
                  onClick={() => {
                    forceFallback();
                    const sample = generateRandomAddress();
                    setShippingAddress1(sample.address1);
                    setShippingAddress2(sample.address2 || '');
                    setShippingCity(sample.city);
                    setShippingState(sample.state);
                    setShippingZip(sample.zip);
                    setShippingCountry(sample.country);
                  }}
                  className="text-[13px] text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-400 flex items-center gap-1"
                >
                  <Dices className="h-3.5 w-3.5" /> Random Address
                </button>

                <button
                  type="button"
                  onClick={() => toggleSection('shipping')}
                  className="text-zinc-500 dark:text-slate-400 hover:text-zinc-700 dark:hover:text-slate-300"
                >
                  {openSections.shipping ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {openSections.shipping && (
              <div className="p-4 space-y-4 text-sm border-t border-zinc-200/70 dark:border-slate-800/70">
                {/* Name Controls */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* First Name */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">First Name</label>
                      <div className="flex items-center gap-2">
                        {/* Gender selector */}
                        <select
                          value={nameGender}
                          onChange={e => setNameGender(e.target.value as any)}
                          className="text-xs bg-transparent text-zinc-500 dark:text-slate-400 border-none p-0 focus:ring-0 cursor-pointer"
                        >
                          <option value="mixed" className="bg-white dark:bg-slate-900 text-zinc-700 dark:text-slate-300">Mixed</option>
                          <option value="masculine" className="bg-white dark:bg-slate-900 text-zinc-700 dark:text-slate-300">Masc</option>
                          <option value="feminine" className="bg-white dark:bg-slate-900 text-zinc-700 dark:text-slate-300">Fem</option>
                          <option value="neutral" className="bg-white dark:bg-slate-900 text-zinc-700 dark:text-slate-300">Neutral</option>
                        </select>
                        <select
                          aria-label="Name jig style"
                          value={nameJigStyle}
                          onChange={e => setNameJigStyle(e.target.value as 'smart' | 'family' | 'initial')}
                          className="rounded border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 text-[11px] text-zinc-700 dark:text-slate-300 focus:outline-none"
                          title="Name jig style for first-name and full-name Jig buttons"
                        >
                          <option value="smart">Nicknames + Initial</option>
                          <option value="family">Nicknames Only</option>
                          <option value="initial">Same Initial Only</option>
                        </select>
                        {fieldHistory['shippingFirstName']?.length ? (
                          <button
                            type="button"
                            onClick={() => undoFieldChange('shippingFirstName', setShippingFirstName)}
                            className="text-xs text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 flex items-center gap-1"
                          >
                            <RotateCcw className="h-3 w-3" /> Undo
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={shippingFirstName}
                        disabled={lockedFields['shippingFirstName']}
                        onChange={e => setShippingFirstName(e.target.value)}
                        placeholder="John"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                      />
                      {/* Dice */}
                      <button
                        type="button"
                        title="Generate sample first name"
                        onClick={() => {
                          recordFieldChange('shippingFirstName', shippingFirstName);
                          forceFallback();
                          setShippingFirstName(generateRandomFirstName(nameGender));
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Dices className="h-3.5 w-3.5" />
                      </button>
                      {/* Jig First Name */}
                      <button
                        type="button"
                        title="Jig first name (nickname/spelling, or same-initial swap)"
                        onClick={() => {
                          // Only this screen's padlock applies; the profile's "keep" setting guards automatic fixes.
                          if (lockedFields.shippingFirstName) return;
                          const newFirst = jigFirstName(shippingFirstName, undefined, nameJigStyle);
                          if (!newFirst || newFirst === shippingFirstName) { showToast(shippingFirstName ? `No other form of "${shippingFirstName}" is available.` : 'Enter a first name to jig.'); return; }
                          recordFieldChange('shippingFirstName', shippingFirstName);
                          setShippingFirstName(newFirst);
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 p-2 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors"
                      >
                        <Zap className="h-3.5 w-3.5" />
                      </button>
                      {/* Sparkle (Normalize) */}
                      <button
                        type="button"
                        title="Normalize casing and whitespace"
                        onClick={() => {
                          recordFieldChange('shippingFirstName', shippingFirstName);
                          setShippingFirstName(normalizeName(shippingFirstName));
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                      </button>
                      {/* Clear */}
                      <button
                        type="button"
                        title="Clear field"
                        onClick={() => {
                          recordFieldChange('shippingFirstName', shippingFirstName);
                          setShippingFirstName('');
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      {/* Lock */}
                      <button
                        type="button"
                        title={lockedFields['shippingFirstName'] ? 'Unlock field' : 'Lock field'}
                        onClick={() => toggleLock('shippingFirstName')}
                        className={`rounded border border-zinc-200 dark:border-slate-800 p-2 transition-colors ${
                          lockedFields['shippingFirstName'] ? 'bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400' : 'bg-zinc-100/70 dark:bg-slate-800/70 text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
                        }`}
                      >
                        {lockedFields['shippingFirstName'] ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Last Name */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Last Name</label>
                      {fieldHistory['shippingLastName']?.length ? (
                        <button
                          type="button"
                          onClick={() => undoFieldChange('shippingLastName', setShippingLastName)}
                          className="text-xs text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 flex items-center gap-1"
                        >
                          <RotateCcw className="h-3 w-3" /> Undo
                        </button>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={shippingLastName}
                        disabled={lockedFields['shippingLastName']}
                        onChange={e => setShippingLastName(e.target.value)}
                        placeholder="Smith"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                      />
                      {/* Dice */}
                      <button
                        type="button"
                        title="Generate sample last name"
                        onClick={() => {
                          recordFieldChange('shippingLastName', shippingLastName);
                          forceFallback();
                          setShippingLastName(generateRandomLastName());
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Dices className="h-3.5 w-3.5" />
                      </button>
                      {/* Jig Last Name */}
                      <button
                        type="button"
                        title="Jig last name (swap to a same-initial surname)"
                        onClick={() => {
                          if (lockedFields.shippingLastName) return;
                          const newLast = jigLastName(shippingLastName);
                          if (!newLast || newLast === shippingLastName) { showToast(shippingLastName ? `No other form of "${shippingLastName}" is available.` : 'Enter a last name to jig.'); return; }
                          recordFieldChange('shippingLastName', shippingLastName);
                          setShippingLastName(newLast);
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 p-2 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors"
                      >
                        <Zap className="h-3.5 w-3.5" />
                      </button>
                      {/* Sparkle (Normalize) */}
                      <button
                        type="button"
                        title="Normalize casing"
                        onClick={() => {
                          recordFieldChange('shippingLastName', shippingLastName);
                          setShippingLastName(normalizeName(shippingLastName));
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                      </button>
                      {/* Clear */}
                      <button
                        type="button"
                        title="Clear field"
                        onClick={() => {
                          recordFieldChange('shippingLastName', shippingLastName);
                          setShippingLastName('');
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      {/* Lock */}
                      <button
                        type="button"
                        title={lockedFields['shippingLastName'] ? 'Unlock field' : 'Lock field'}
                        onClick={() => toggleLock('shippingLastName')}
                        className={`rounded border border-zinc-200 dark:border-slate-800 p-2 transition-colors ${
                          lockedFields['shippingLastName'] ? 'bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400' : 'bg-zinc-100/70 dark:bg-slate-800/70 text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
                        }`}
                      >
                        {lockedFields['shippingLastName'] ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Combined Full Name (with manual override indicator and Jig button) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Combined Shipping Full Name</label>
                      {shippingNameOverridden && (
                        <span className="text-xs text-amber-600 dark:text-amber-400">Manual override active</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={shippingName}
                        onChange={e => {
                          setShippingName(e.target.value);
                          setShippingNameOverridden(true);
                        }}
                        placeholder="John Smith"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                      />
                      <button
                        type="button"
                        title="Jig full name (varies both names; real billing identity preserved)"
                        onClick={() => {
                          // Jig the first and last name fields themselves, so exports carry the new name.
                          const parts = shippingName.trim().split(/\s+/);
                          const f = shippingFirstName || parts[0] || '';
                          const l = shippingLastName || parts.slice(1).join(' ');
                          if (!f && !l) { showToast('Enter a name to jig.'); return; }
                          const jigged = jigName(f, l, undefined, nameJigStyle);
                          const nextFirst = lockedFields.shippingFirstName ? f : jigged.firstName || f;
                          const nextLast = lockedFields.shippingLastName ? l : jigged.lastName || l;
                          if (nextFirst === f && nextLast === l) { showToast('No other form of this name is available.'); return; }
                          recordFieldChange('shippingFirstName', shippingFirstName);
                          recordFieldChange('shippingLastName', shippingLastName);
                          setShippingFirstName(nextFirst); setShippingLastName(nextLast); setShippingNameOverridden(false);
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 px-2.5 py-1.5 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors flex items-center gap-1 text-[13px] font-medium"
                      >
                        <Zap className="h-3.5 w-3.5" />
                        <span>Jig</span>
                      </button>
                    </div>
                  </div>

                  {/* Phone */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Shipping Phone</label>
                      {fieldHistory['shippingPhone']?.length ? (
                        <button
                          type="button"
                          onClick={() => undoFieldChange('shippingPhone', setShippingPhone)}
                          className="text-xs text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 flex items-center gap-1"
                        >
                          <RotateCcw className="h-3 w-3" /> Undo
                        </button>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={shippingPhone}
                        onChange={e => { setShippingPhone(e.target.value); setUnverifiedFields(previous => previous.filter(field => field !== 'phone')); }}
                        placeholder="(555) 555-5555"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                      />
                      {/* Dice */}
                      <button
                        type="button"
                        title="Generate sample US phone"
                        onClick={() => {
                          recordFieldChange('shippingPhone', shippingPhone);
                          forceFallback();
                          setShippingPhone(generateUnverifiedPhone(generateRandomPhone()) || '');
                          setUnverifiedFields(previous => [...new Set([...previous, 'phone' as const])]);
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Dices className="h-3.5 w-3.5" />
                      </button>
                      {/* Jig Phone */}
                      <button
                        type="button"
                        title="Jig shipping phone (keeps area code, randomizes last 7 digits)"
                        onClick={() => {
                          recordFieldChange('shippingPhone', shippingPhone);
                          const used = new Set(profiles.filter(x => x.id !== editingProfileId).map(x => northAmericanPhoneDigits(x.shippingPhone)).filter((d): d is string => d !== undefined));
                          try {
                            if (northAmericanPhoneDigits(shippingPhone)) {
                              setShippingPhone(jigPhoneKeepingArea(shippingPhone, shippingCountry || 'US', Math.random, used));
                              setUnverifiedFields(previous => [...new Set([...previous, 'phone' as const])]);
                            } else if (!shippingPhone.trim()) {
                              const area = areaCodeForState(shippingState || 'NY');
                              setShippingPhone(formatPhoneInput(randomPhoneInArea(area, Math.random, used), shippingCountry || 'US'));
                              setUnverifiedFields(previous => [...new Set([...previous, 'phone' as const])]);
                            } else {
                              setShippingPhone(jigPhone(shippingPhone, Math.floor(Math.random() * 4)));
                            }
                          } catch {
                            setShippingPhone(jigPhone(shippingPhone || '(212) 555-0143', Math.floor(Math.random() * 4)));
                          }
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 p-2 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors"
                      >
                        <Zap className="h-3.5 w-3.5" />
                      </button>
                      {/* Sparkle (Format US phone) */}
                      <button
                        type="button"
                        title="Format to (XXX) XXX-XXXX"
                        onClick={() => {
                          recordFieldChange('shippingPhone', shippingPhone);
                          setShippingPhone(formatPhoneNumber(shippingPhone));
                        }}
                        className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                <AddressJigSettings value={{...addressOptions,addressType:shippingAddressType,allowSyntheticDescriptors}} onChange={next=>{setAddressOptions(next);setShippingAddressType(next.addressType);setAllowSyntheticDescriptors(!!next.allowSyntheticDescriptors);}}/>
                {/* Shipping Address Line 1 with ADVANCED JIG & FORMAT TOOLS */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Shipping Address Line 1</label>
                    {fieldHistory['shippingAddress1']?.length ? (
                      <button
                        type="button"
                        onClick={() => undoFieldChange('shippingAddress1', setShippingAddress1)}
                        className="text-xs text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 flex items-center gap-1"
                      >
                        <RotateCcw className="h-3 w-3" /> Undo
                      </button>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={shippingAddress1}
                      onChange={e => setShippingAddress1(e.target.value)}
                      placeholder="123 Main St"
                      className="flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                    {/* Dice */}
                    <button
                      type="button"
                      title="Sample street address"
                      onClick={() => {
                        recordFieldChange('shippingAddress1', shippingAddress1);
                        forceFallback();
                    const sample = generateRandomAddress();
                        setShippingAddress1(sample.address1);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                    >
                      <Dices className="h-3.5 w-3.5" />
                    </button>
                    {/* Address Jig Button */}
                    <button
                      type="button"
                      title="Choose a randomized address formatting variant"
                      onClick={() => {
                        // An explicit jig: the profile's "keep" setting only guards automatic duplicate fixes.
                        const result = jigProfileAddress(currentProfileData, profiles);
                        if (result === currentProfileData) { showToast('No unused address variation is left for this address. Edit it directly.'); return; }
                        recordFieldChange('shippingAddress1', shippingAddress1);
                        recordFieldChange('shippingAddress2', shippingAddress2);
                        applyAddressResult(result);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-purple-50 dark:bg-purple-950/40 px-2.5 py-1.5 text-purple-600 dark:text-purple-400 hover:bg-purple-100 dark:hover:bg-purple-950/40 transition-colors flex items-center gap-1 text-[13px] font-semibold"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      <span>Jig</span>
                    </button>
                    {/* Sparkle (Quick Standardize) */}
                    <button
                      type="button"
                      title="Quick format address (e.g. Street -> St)"
                      onClick={() => {
                        recordFieldChange('shippingAddress1', shippingAddress1);
                        recordFieldChange('shippingAddress2', shippingAddress2);
                        const formatted = formatAddress(shippingAddress1, shippingAddress2);
                        if (formatted.limitation) showToast(formatted.limitation);
                        setShippingAddress1(formatted.formattedAddress1);
                        setShippingAddress2(formatted.formattedAddress2);
                      }}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100/70 dark:bg-slate-800/70 p-2 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-purple-700 dark:hover:text-purple-400 transition-colors"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                    {/* Advanced Address Tools Popup with 16+ Jigs */}
                    <button
                      type="button"
                      title="Open Jig & Standardization Tools (Choose from 16+ Jigs)"
                      onClick={() => setAddressToolsOpen(true)}
                      className="rounded border border-zinc-200 dark:border-slate-800 bg-zinc-100 dark:bg-slate-800 px-2.5 py-1.5 text-zinc-800 dark:text-slate-100 hover:bg-zinc-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1 text-[13px] font-medium"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span>Tools</span>
                    </button>
                  </div>
                </div>

                {/* Address Line 2 */}
                <div className="space-y-1.5">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Shipping Address Line 2 (Apt, Suite, Unit, Fl)</label>
                  <input
                    type="text"
                    value={shippingAddress2}
                    onChange={e => setShippingAddress2(e.target.value)}
                    placeholder="Apt 4B / Ste 200"
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  />
                </div>

                {/* City, State, Zip, Country */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">City</label>
                    <input
                      type="text"
                      value={shippingCity}
                      onChange={e => setShippingCity(e.target.value)}
                      placeholder="New York"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">State</label>
                    <input
                      type="text"
                      value={shippingState}
                      maxLength={2}
                      onChange={e => setShippingState(e.target.value.toUpperCase())}
                      placeholder="NY"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm uppercase text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Post Code / ZIP</label>
                    <input
                      type="text"
                      value={shippingZip}
                      onFocus={preloadZipLocations}
                      onChange={e => {
                        const next = e.target.value;
                        setShippingZip(next);
                        if (shippingCountry.toUpperCase() === 'US' && fiveDigitZip(next)) lookupZipLocation(next).then(loc => { if (loc) { setShippingCity(loc.city); setShippingState(loc.state); } });
                      }}
                      placeholder="Fills city & state"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Country</label>
                    <input
                      type="text"
                      value={shippingCountry}
                      onChange={e => setShippingCountry(e.target.value)}
                      placeholder="US"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 placeholder-zinc-400 dark:placeholder-slate-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section 4: Billing Information */}
          <div data-editor-section="billing" className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 bg-zinc-50 dark:bg-slate-800 hover:bg-white dark:hover:bg-slate-900 transition-colors">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={billingSameAsShipping}
                  onChange={e => setBillingSameAsShipping(e.target.checked)}
                  className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                />
                <span className="text-sm font-semibold text-zinc-900 dark:text-slate-100">
                  Billing Same as Shipping
                </span>
              </label>

              {!billingSameAsShipping && (
                <button
                  type="button"
                  onClick={() => toggleSection('billing')}
                  className="text-zinc-500 dark:text-slate-400 hover:text-zinc-700 dark:hover:text-slate-300"
                >
                  {openSections.billing ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </button>
              )}
            </div>

            {!billingSameAsShipping && (
              <div className="p-4 space-y-4 text-sm border-t border-zinc-200/70 dark:border-slate-800/70">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Billing Name</label>
                    <input
                      type="text"
                      value={billingName}
                      onChange={e => editBillingContact({ billingName: e.target.value })}
                      placeholder="Jane Doe"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Billing Phone</label>
                    <input
                      type="text"
                      value={billingPhone}
                      onChange={e => editBillingContact({ billingPhone: e.target.value })}
                      placeholder="(555) 555-5555"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Billing Address Line 1</label>
                  <input
                    type="text"
                    value={billingAddress1}
                    onChange={e => setBillingAddress1(e.target.value)}
                    placeholder="456 Other Rd"
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">City</label>
                    <input
                      type="text"
                      value={billingCity}
                      onChange={e => setBillingCity(e.target.value)}
                      placeholder="Chicago"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">State</label>
                    <input
                      type="text"
                      value={billingState}
                      maxLength={2}
                      onChange={e => setBillingState(e.target.value.toUpperCase())}
                      placeholder="IL"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">ZIP</label>
                    <input
                      type="text"
                      value={billingZip}
                      onChange={e => setBillingZip(e.target.value)}
                      placeholder="60601"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Country</label>
                    <input
                      type="text"
                      value={billingCountry}
                      onChange={e => setBillingCountry(e.target.value)}
                      placeholder="US"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section 5: Payment Method */}
          <div data-editor-section="payment" onChangeCapture={() => { paymentEdited.current = true; }} className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('payment')}
              className="w-full flex items-center justify-between px-5 py-3.5 bg-white dark:bg-slate-900 hover:bg-purple-50/50 dark:hover:bg-purple-950/50 transition-colors text-left"
            >
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                <span className="text-sm font-semibold text-zinc-900 dark:text-slate-100">
                  5. Payment Card & Card Vault Assignment
                </span>
              </div>
              {openSections.payment ? <ChevronUp className="h-4 w-4 text-zinc-500 dark:text-slate-400" /> : <ChevronDown className="h-4 w-4 text-zinc-500 dark:text-slate-400" />}
            </button>

            {openSections.payment && (
              <div className="p-4 space-y-4 text-sm border-t border-zinc-200/70 dark:border-slate-800/70">
                {/* Pick saved card */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Select From Card Vault</label>
                    <span className="text-xs text-zinc-500 dark:text-slate-400">Encrypted saved cards</span>
                  </div>
                  <CardPickerFilters value={cardFilter} onChange={setCardFilter} />
                  <select
                    aria-label="Saved payment card"
                    value={selectedCardId}
                    onChange={e => handleSelectCard(e.target.value)}
                    className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                  >
                    <option value="">No Card Vault Link (Manual entry or unassigned)</option>
                    {selectedCardId && !shownCards.some(c => c.id === selectedCardId) && cards.some(c => c.id === selectedCardId) && <option value={selectedCardId}>{cards.find(c => c.id === selectedCardId)!.nickname} · Selected (outside filters)</option>}
                    {shownCards.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.brand} •••• {c.last4} — {c.nickname} ({c.cardholderName}) Exp: {c.expirationMonth}/{c.expirationYear}{(() => { const used = cardUsageCounts.get(c.id) || 0; return used ? ` · used ${used}× in group` : ''; })()}
                      </option>
                    ))}
                  </select>
                  {!shownCards.length && <p className="text-xs text-slate-500 dark:text-slate-400">No cards match these filters. Your selected card stays assigned.</p>}
                  {linkedCardIssues(currentProfileData, cards).length > 0 && (selectedCardId && cards.some(c => c.id === selectedCardId)
                    ? <button type="button" className="text-xs text-indigo-600 dark:text-indigo-400" onClick={() => handleSelectCard(selectedCardId)}>Refresh card and saved billing for review</button>
                    : !selectedCardId && cardReview ? <button type="button" className="text-xs text-indigo-600 dark:text-indigo-400" onClick={() => handleSelectCard('')}>Confirm no card</button> : null)}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Card Brand / Type</label>
                    <select
                      value={cardType}
                      onChange={e => setCardType(e.target.value)}
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    >
                      <option value="Visa">Visa</option>
                      <option value="Mastercard">Mastercard</option>
                      <option value="Amex">American Express</option>
                      <option value="Discover">Discover</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Name on Card</label>
                      <span className="text-xs text-zinc-500 dark:text-slate-400">Primary payment identity</span>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        value={nameOnCard}
                        readOnly={!!selectedCardId}
                        onChange={e => {
                          setNameOnCard(e.target.value);
                          if (matchCardNameToShipping && e.target.value !== (shippingName || `${shippingFirstName} ${shippingLastName}`.trim())) {
                            setMatchCardNameToShipping(false);
                          }
                        }}
                        placeholder="John Smith"
                        className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                      />
                      {matchCardNameToShipping && (
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-purple-700 dark:text-purple-400 bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 px-1.5 py-0.5 rounded pointer-events-none">
                          ✓ Matched
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="profile-card-number" className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Card Number</label>
                    <div className="flex gap-2">
                      <input id="profile-card-number" type={showCardNumber ? 'text' : 'password'} inputMode="numeric" autoComplete="off" maxLength={25}
                        value={cardNumber} disabled={savingCard || revealingCard}
                        onChange={e => { setCardNumber(e.target.value.replace(/[^0-9 -]/g, '')); setSelectedCardId(''); setCardNickname(''); }}
                        placeholder={cardNumberLast4 ? `Saved ending in ${cardNumberLast4} · leave blank to keep` : 'Full number or last 4 digits'}
                        className="min-w-0 flex-1 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:outline-none" />
                      <button type="button" disabled={savingCard || revealingCard} onClick={toggleCardNumber} className="text-[13px] text-purple-700 dark:text-purple-400">{revealingCard ? 'Loading…' : showCardNumber ? 'Hide' : 'Show'}</button>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-slate-400">Full numbers are saved encrypted.</p>

                  </div>
                </div>

                <div className="grid grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Exp Month</label>
                    <input
                      type="text"
                      maxLength={2}
                      value={expirationMonth}
                      onChange={e => setExpirationMonth(e.target.value)}
                      placeholder="08"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[13px] font-medium text-zinc-600 dark:text-slate-300">Exp Year</label>
                    <input
                      type="text"
                      maxLength={4}
                      value={expirationYear}
                      onChange={e => setExpirationYear(e.target.value)}
                      placeholder="2028"
                      className="w-full rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 px-3 py-2 text-sm text-zinc-900 dark:text-slate-100 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30 focus:outline-none"
                    />
                  </div>

                  <CvvField value={cardCvv} encrypted={encryptedCardCvv} onChange={(value, typed) => { setCardCvv(value); if (typed) { setSelectedCardId(''); setCardNickname(''); } }} disabled={savingCard} onError={setCardError} />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="hc-editor-footer flex items-center justify-between border-t border-zinc-200 dark:border-slate-800 px-6 py-4 bg-white/80 dark:bg-slate-900/80">
          <div className="text-[13px] text-zinc-600 dark:text-slate-300">
            {validation.issues.length === 0 ? (
              <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4" /> All required fields valid
              </span>
            ) : (
              <span>Review warnings or proceed to save</span>
            )}
          </div>

          <div className="flex items-center gap-3">
            {<button
              type="button"
              onClick={closeProfile} disabled={savingCard}
              className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 rounded-xl transition-colors"
            >
              Cancel
            </button>}
            {manualAddressWarning(addressBaseline.current, currentProfileData) && <button type="button" disabled={savingCard || revealingCard} onClick={() => handleSave(true, true)} className="px-3 py-2 text-xs text-amber-800 dark:text-amber-300 rounded-xl border border-amber-300">Save pending as Incomplete</button>}
            <button type="button" disabled={savingCard || revealingCard} onClick={() => handleSave(true)} className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 rounded-xl border border-slate-200 dark:border-slate-700">Save as Incomplete</button>
            <button
              type="button"
              onClick={() => handleSave(embedded && displayedStatus==='incomplete' && currentProfileData.addressReview?.state !== 'pending')}
              disabled={savingCard || revealingCard}
              className="px-5 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-xs transition-colors disabled:opacity-50"
            >
              {embedded?'Save Changes':editingProfileId ? editingProfile?.status === 'incomplete' ? 'Save as Complete' : 'Save Changes' : 'Preview & Save Profile'}
            </button>
          </div>
        </div>
      </div>

      {embedded && panelContext.menu}
      {/* Address Tools Popup */}
      <AddressToolsModal
        jigSettings={resolvedAddressOptions}
        addressType={shippingAddressType}
        allowSyntheticDescriptors={allowSyntheticDescriptors}
        isOpen={addressToolsOpen}
        onClose={() => setAddressToolsOpen(false)}
        originalAddress1={shippingAddress1}
        originalAddress2={shippingAddress2}
        onApply={(addr1, addr2, synthetic, candidate) => {
          setBaseAddress(baseAddress ?? {address1:shippingAddress1,address2:shippingAddress2});
          setAddressDescription(candidate?.description); setAddressTier(candidate?.tier);
          if (candidate?.tier === 'additional') { forceFallback(); setUnverifiedFields(v=>[...new Set([...v,'address' as const])]); } else setDraftIdentity(previous => previous ?? captureCoreIdentity(currentProfileData));
          if (synthetic) setSyntheticAddressDescriptor(true);
          recordFieldChange('shippingAddress1', shippingAddress1);
          recordFieldChange('shippingAddress2', shippingAddress2);
          setShippingAddress1(addr1);
          setShippingAddress2(addr2);
        }}
      />
    </div>
  );
};
