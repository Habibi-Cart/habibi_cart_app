export interface ZipLocation { city: string; state: string; }

// The ~937 KB crosswalk loads on demand (its own chunk), so it never weighs down
// the initial bundle. Cached after the first use.
let cache: Record<string, string> | null = null;
let pending: Promise<Record<string, string>> | null = null;
let reverseIndex: Map<string, string[]> | null = null;

const localityKey = (city: string, state: string) => `${city.trim().replace(/\s+/g, ' ').toLowerCase()}|${state.trim().toUpperCase()}`;

function load(): Promise<Record<string, string>> {
  if (cache) return Promise.resolve(cache);
  if (!pending) pending = import('./zipLocations.json').then(module => (cache = module.default)).catch(error => { pending = null; throw error; });
  return pending;
}

/** Five-digit prefix of a US ZIP, accepting ZIP+4 input like "07470-1234". */
export function fiveDigitZip(zip: string): string | null {
  const match = zip.trim().match(/^(\d{5})(?:-\d{4})?$/);
  return match ? match[1] : null;
}

/** Warm the dataset (e.g. when a ZIP field gains focus) so the first lookup is instant. */
export function preloadZipLocations(): void { void load().catch(() => undefined); }

/** Exact primary-city/state matches only; no aliases, street ranges or delivery guarantees. */
export async function lookupCityZips(city: string, state: string): Promise<string[]> {
  if (!city.trim() || !/^[a-z]{2}$/i.test(state.trim())) return [];
  const data = await load();
  if (!reverseIndex) {
    const index = new Map<string, string[]>();
    for (const zip of Object.keys(data).sort()) {
      const [primaryCity, region] = data[zip].split('|');
      const key = localityKey(primaryCity, region);
      const zips = index.get(key) ?? [];
      zips.push(zip); index.set(key, zips);
    }
    reverseIndex = index;
  }
  return [...(reverseIndex.get(localityKey(city, state)) ?? [])];
}

/** Resolve a US ZIP to its primary city and state, or null if unknown/non-US. */
export async function lookupZipLocation(zip: string): Promise<ZipLocation | null> {
  const key = fiveDigitZip(zip);
  if (!key) return null;
  const value = (await load())[key];
  if (!value) return null;
  const [city, state] = value.split('|');
  return { city, state };
}
