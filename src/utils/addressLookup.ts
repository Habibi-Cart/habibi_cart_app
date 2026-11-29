import { fiveDigitZip, lookupCityZips, lookupZipLocation } from '../data/zipLookup';

export type ZipKind = 'standard' | 'po_box' | 'unique' | 'military' | 'unknown';
export interface ClassifiedZip { zip: string; kind: ZipKind; evidenceUrl?: string; asOf?: string }
export interface LookupAddress { address1: string; address2: string; city: string; state: string; zip: string; country: string }
export interface ClassificationSource {
  label: string;
  lookup(zips: readonly string[], signal: AbortSignal): Promise<readonly ClassifiedZip[]>;
}
export interface StreetMatch { zip: string; streetMatched: boolean; unitMatched: boolean }
export interface StreetProvider {
  label: string;
  lookup(address: Readonly<LookupAddress>, signal: AbortSignal): Promise<StreetMatch | null>;
}
type Configuration = { classifications?: ClassificationSource | null; street?: StreetProvider | null; timeoutMs?: number };
type Status = 'ready' | 'not_configured' | 'unavailable' | 'timeout' | 'cancelled';
let configuration: Configuration = {};
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};

/** Suggestion intent only; this never changes address parsing or generation. */
export const isPoBoxAddress = (street: string) => /^\s*(?:p\.?\s*o\.?\s+box|post\s+office\s+box)\b/i.test(street);

/** No network adapter or credentials are installed here. Future adapters require separate authorization. */
async function bounded<T>(operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<{ status: Status; value?: T }> {
  if (signal?.aborted) return { status: 'cancelled' };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  const stop = new Promise<{ status: Status }>(resolve => {
    abort = () => { resolve({ status: 'cancelled' }); controller.abort(); };
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => { resolve({ status: 'timeout' }); controller.abort(); }, configuration.timeoutMs ?? 4000);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)).then(value => ({ status: 'ready' as const, value }), () => ({ status: 'unavailable' as const })), stop]);
  } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort); }
}

function options(candidates: ClassifiedZip[], address1: string) {
  const poBox = isPoBoxAddress(address1);
  const primary = candidates.filter(c => c.kind === 'standard' || c.kind === 'unknown' || (poBox && c.kind === 'po_box'));
  const rank = (c: ClassifiedZip) => c.kind === 'po_box' ? 0 : c.kind === 'standard' ? 1 : 2;
  primary.sort((a, b) => rank(a) - rank(b) || a.zip.localeCompare(b.zip));
  const other = candidates.filter(c => !primary.includes(c));
  // Filtering other types must never promote an unknown candidate into automatic selection.
  const automaticZip = primary.length === 1 && (primary[0].kind === 'standard' || (poBox && primary[0].kind === 'po_box')) ? primary[0].zip : undefined;
  return { primary, other, automaticZip, poBox };
}

export const addressLookup = {
  /** Application/bootstrap integration point; not persisted and not a user-supplied endpoint. */
  configure(next: Configuration = {}) {
    const previous = configuration;
    configuration = { ...next, timeoutMs: Math.max(10, Math.min(next.timeoutMs ?? 4000, 30000)) };
    return () => { configuration = previous; };
  },
  status() { return { classificationSource: configuration.classifications?.label ?? null, streetProvider: configuration.street?.label ?? null }; },
  async locality(address: LookupAddress, signal?: AbortSignal) {
    const [zips, location] = address.country.trim().toUpperCase() === 'US' ? await Promise.all([lookupCityZips(address.city, address.state), lookupZipLocation(address.zip)]) : [[], null];
    const currentZip = address.country.trim().toUpperCase() === 'US' ? fiveDigitZip(address.zip) : null;
    const requested = [...new Set([...zips, ...(currentZip ? [currentZip] : [])])];
    const source = configuration.classifications;
    const result = source && requested.length ? await bounded(s => source.lookup(requested, s), signal) : { status: (source ? 'ready' : 'not_configured') as Status, value: [] };
    const records = new Map<string, ClassifiedZip>();
    if (result.status === 'ready' && Array.isArray(result.value)) for (const record of result.value) {
      if (!record || !requested.includes(record.zip)) continue;
      const valid = ['standard', 'po_box', 'unique', 'military'].includes(record.kind) && typeof record.evidenceUrl === 'string' && /^https:\/\//.test(record.evidenceUrl) && validDate(record.asOf);
      records.set(record.zip, records.has(record.zip) || !valid ? { zip: record.zip, kind: 'unknown' } : { zip: record.zip, kind: record.kind, evidenceUrl: record.evidenceUrl, asOf: record.asOf });
    }
    const classified = (zip: string): ClassifiedZip => records.get(zip) ?? { zip, kind: 'unknown' };
    const candidates = zips.map(classified);
    return { location, candidates, current: currentZip ? classified(currentZip) : null, sourceStatus: result.status, sourceLabel: source?.label ?? null, ...options(candidates, address.address1) };
  },
  async street(address: LookupAddress, signal?: AbortSignal) {
    const provider = configuration.street;
    if (!provider) return { status: 'not_configured' as const, match: null, providerLabel: null };
    if (address.country.trim().toUpperCase() !== 'US' || !address.address1.trim() || !address.city.trim() || !address.state.trim()) return { status: 'incomplete' as const, match: null, providerLabel: provider.label };
    // Preserve the complete supplied street and real unit exactly; never synthesize a unit.
    const result = await bounded(s => provider.lookup(Object.freeze({ address1: address.address1, address2: address.address2, city: address.city, state: address.state, zip: address.zip, country: address.country }), s), signal);
    const match = result.value;
    const reliable = result.status === 'ready' && match?.streetMatched === true && match.unitMatched === true && typeof match.zip === 'string' && !!fiveDigitZip(match.zip);
    return { status: result.status === 'ready' && !reliable ? 'no_match' as const : result.status, match: reliable ? { zip: match!.zip } : null, providerLabel: provider.label };
  }
};

export type LocalityLookup = Awaited<ReturnType<typeof addressLookup.locality>>;
export type StreetLookup = Awaited<ReturnType<typeof addressLookup.street>>;
