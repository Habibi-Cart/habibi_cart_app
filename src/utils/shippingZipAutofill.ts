/** Wizard-only provenance. Never stored on profiles or inferred from ZIP equality alone. */
export type ZipAutofillState = { kind: 'untouched' } | { kind: 'automatic'; zip: string } | { kind: 'manual' };

/** Fixed-width digit strings have the same lexical and numerical order; keep them strings. */
export function defaultLocalityZip(matches: readonly string[]): string | undefined {
  return matches.filter(zip => /^\d{5}$/.test(zip)).slice().sort()[0];
}

export function nextSuggestedZip(value: { city: string; state: string; country: string; zip: string }, ownership: ZipAutofillState, matches: readonly string[]): string | undefined {
  if (value.country.trim().toUpperCase() !== 'US' || !value.city.trim() || !value.state.trim() || ownership.kind === 'manual') return;
  if (ownership.kind === 'automatic' ? value.zip !== ownership.zip : !!value.zip.trim()) return;
  const suggested = defaultLocalityZip(matches);
  // A missing locality must not leave a prior automatic ZIP looking like a match.
  if (!suggested) return ownership.kind === 'automatic' ? '' : undefined;
  return suggested === value.zip ? undefined : suggested;
}
