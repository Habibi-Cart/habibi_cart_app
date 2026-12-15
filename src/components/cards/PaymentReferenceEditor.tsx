import { useState } from 'react';
import { useProfileStore } from '../../store/useProfileStore';
import type { CardReference } from '../../types';
import { CvvField } from './CvvField';
import { ShippingConfigurationFields } from '../profiles/ProfileCreationWizard';
import { buildCardFromForm, cardExpiryWarning, emptyCardForm, expiryYearOptions, isValidCardNumber, type CardFormValues } from '../../utils/cardForm';

/** Enter a new card during profile creation, optionally saving it to Card Vault for later use. */
export function PaymentReferenceEditor({ onSaved, onCancel }: { onSaved: (card: CardReference, savedToVault: boolean) => void; onCancel: () => void }) {
  const [values, setValues] = useState<CardFormValues>(() => ({ ...emptyCardForm(), addBilling: true }));
  const [saveToVault, setSaveToVault] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof CardFormValues>(key: K, value: CardFormValues[K]) => { setValues(v => ({ ...v, [key]: value })); setError(''); };
  const input = 'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900';
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (!/^(?=.*\p{L})[\p{L}\p{M} .'’-]+$/u.test(values.cardholderName.trim())) throw new Error('Enter the cardholder name.');
      const draft = await buildCardFromForm(values);
      const card = saveToVault ? useProfileStore.getState().addCard(draft) : { ...draft, id: `unsaved-${crypto.randomUUID()}`, createdAt: new Date().toISOString() };
      onSaved(card, saveToVault);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="space-y-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs">Cardholder name<input className={input} aria-label="New card cardholder name" value={values.cardholderName} onChange={e => set('cardholderName', e.target.value)} /></label>
      <label className="text-xs">Nickname (optional)<input className={input} aria-label="New card nickname" placeholder="e.g. Privacy #1" value={values.nickname} onChange={e => set('nickname', e.target.value)} /></label>
      <label className="text-xs sm:col-span-2">Card number<input className={`${input} font-mono`} aria-label="Card Number" type="password" inputMode="numeric" autoComplete="off" maxLength={23} placeholder="Full number (or last 4 digits as a reference)" value={values.cardNumber} onChange={e => set('cardNumber', e.target.value.replace(/[^0-9 -]/g, ''))} />{values.cardNumber.replace(/\D/g, '').length >= 12 && !isValidCardNumber(values.cardNumber) && <span className="mt-1 block text-[11px] text-amber-600 dark:text-amber-400">Card number fails check-digit validation. Double-check the digits.</span>}</label>
      <label className="text-xs">Brand<select aria-label="New card brand" className={input} value={values.brand} onChange={e => set('brand', e.target.value as CardReference['brand'])}>{['Visa', 'Mastercard', 'Amex', 'Discover', 'Other'].map(b => <option key={b}>{b}</option>)}</select></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs">Exp month<select aria-label="New card expiration month" className={input} value={values.expirationMonth} onChange={e => set('expirationMonth', e.target.value)}>{Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(m => <option key={m}>{m}</option>)}</select></label>
        <label className="text-xs">Exp year<select aria-label="New card expiration year" className={input} value={values.expirationYear} onChange={e => set('expirationYear', e.target.value)}>{expiryYearOptions(values.expirationYear).map(y => <option key={y}>{y}</option>)}</select></label>
      </div>
      {cardExpiryWarning(values.expirationMonth, values.expirationYear) && <p className="sm:col-span-2 text-[11px] text-amber-700 dark:text-amber-400">{cardExpiryWarning(values.expirationMonth, values.expirationYear)}</p>}
      <CvvField value={values.cvv} onChange={value => set('cvv', value)} disabled={busy} onError={setError} />
    </div>
    <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={values.addBilling} onChange={e => set('addBilling', e.target.checked)} />Billing address for this card</label>
      {values.addBilling && <ShippingConfigurationFields prefix="New card billing" value={values.billing} onChange={b => set('billing', b)} />}
    </div>
    <label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={saveToVault} onChange={e => setSaveToVault(e.target.checked)} />Save to Card Vault for future use</label>
    {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    <div className="flex justify-end gap-2">
      <button type="button" className="rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-700" onClick={onCancel}>Cancel</button>
      <button type="button" disabled={busy} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={submit}>{busy ? 'Encrypting…' : saveToVault ? 'Save card & use it' : 'Use this card'}</button>
    </div>
  </div>;
}
