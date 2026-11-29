import { useEffect, useRef, useState } from 'react';
import { fiveDigitZip, lookupCityZips, lookupZipLocation, type ZipLocation } from '../../data/zipLookup';
import { defaultLocalityZip } from '../../utils/shippingZipAutofill';
import type { ShippingFields } from '../../utils/shippingValidation';

type Locality = Pick<ShippingFields, 'city' | 'state' | 'zip' | 'country'>;
type Result = { key: string; zips: string[]; location: ZipLocation | null; failed: boolean };
const normalized = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const selectClass = 'block w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
const buttonClass = 'rounded-lg border border-slate-200 px-2 py-1 text-indigo-600 hover:bg-slate-50 dark:border-slate-700 dark:text-indigo-400 dark:hover:bg-slate-800';

/** All offline locality ZIPs are eligible here; no provider or ZIP-classification dependency. */
export function ShippingZipSuggestions({ value, onAccept }: { value: Locality; onAccept: (patch: Partial<Locality>) => void }) {
  const key = JSON.stringify([value.city, value.state, value.zip, value.country]);
  const latest = useRef({ key, value, onAccept }); latest.current = { key, value, onAccept };
  const [result, setResult] = useState<Result | null>(null);
  useEffect(() => {
    if (value.country.trim().toUpperCase() !== 'US') return;
    let active = true;
    Promise.all([lookupCityZips(value.city, value.state), lookupZipLocation(value.zip)]).then(([zips, location]) => {
      if (active) setResult({ key, zips, location, failed: false });
    }).catch(() => { if (active) setResult({ key, zips: [], location: null, failed: true }); });
    return () => { active = false; };
  }, [key]);
  if (value.country.trim().toUpperCase() !== 'US') return null;
  const ready = result?.key === key ? result : null;
  const suggested = defaultLocalityZip(ready?.zips ?? []);
  const selectedPrefix = fiveDigitZip(value.zip);
  const conflict = !!ready?.location && ((!!value.city.trim() && normalized(value.city) !== normalized(ready.location.city)) || (!!value.state.trim() && normalized(value.state) !== normalized(ready.location.state)));
  const accept = (patch: Partial<Locality>) => { if (latest.current.key === key) latest.current.onAccept(patch); };
  const selectZip = (zip: string) => {
    if (zip) accept({ zip: selectedPrefix === zip ? value.zip : zip });
  };
  return <div aria-label="Shipping locality suggestions" className="mt-2 space-y-2 text-[11px] font-normal leading-relaxed text-slate-500 dark:text-slate-400">
    <p>Offline locality suggestions only. Street, unit and deliverability are not verified.</p>
    {!ready ? <p role="status">Looking up bundled ZIP data...</p> : ready.failed ? <p role="status">Offline ZIP lookup is unavailable. You can enter all fields manually.</p> : <>
      {conflict && <p role="status" aria-label="Shipping locality warning" className="text-amber-700 dark:text-amber-300">This ZIP's bundled primary locality is {ready.location!.city}, {ready.location!.state}, which differs from your city/state. Other postal city aliases may be valid; review the suggestions or keep your manual values.</p>}
      {ready.location && (!value.city.trim() || !value.state.trim() || conflict) && <button type="button" className={buttonClass} onClick={() => accept({ city: ready.location!.city, state: ready.location!.state })}>Use {ready.location.city}, {ready.location.state}</button>}
      {suggested && <label className="block space-y-1">Suggested ZIP: {suggested}<select aria-label="Shipping ZIP suggestions" className={selectClass} value={selectedPrefix && ready.zips.includes(selectedPrefix) ? selectedPrefix : ''} onChange={e => selectZip(e.target.value)}><option value="">Choose a locality-based ZIP</option><optgroup label="Suggested ZIP"><option value={suggested}>{suggested}</option></optgroup>{ready.zips.length > 1 && <optgroup label="Other ZIPs">{ready.zips.filter(zip => zip !== suggested).map(zip => <option key={zip} value={zip}>{zip}</option>)}</optgroup>}</select></label>}
      {suggested && <p>The lowest matching five-digit ZIP is the default. You can select any match or type a ZIP manually.</p>}
      {value.city.trim() && value.state.trim() && !ready.zips.length && <p>No primary-locality match in the bundled data. Check spelling or keep entering the address manually.</p>}
      {fiveDigitZip(value.zip) && !ready.location && <p>This ZIP is not in the bundled data. It has not been verified or rejected by this lookup.</p>}
      {fiveDigitZip(value.zip) && value.zip.includes('-') && <p>Your ZIP+4 is retained. Selecting a different ZIP replaces its four-digit extension; you can always edit the full value manually.</p>}
    </>}
  </div>;
}
