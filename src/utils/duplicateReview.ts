import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Profile } from '../types';
import { checkGroupDuplicates, DEFAULT_UNIQUE_FIELDS, DUPLICATE_LABELS } from './profileWorkflow';

const administrative = new Set(['id', 'profileName', 'createdAt', 'updatedAt']);
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
/** Conservative equality, including billing, payment tokens, associations and policy. No decryption or logging. */
function recordFingerprint(p: Profile): string {
  const record = Object.fromEntries(Object.entries(p).filter(([key]) => !administrative.has(key)));
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(canonical(record)))));
}

export function reviewGroupDuplicates(profiles: readonly Profile[], groupId: string) {
  const active = profiles.filter(p => p.groupId === groupId && p.status !== 'incomplete');
  const byId = new Map(active.map(p => [p.id, p]));
  const raw = checkGroupDuplicates(active, groupId, { normalizePhones: true });
  const fields = raw.exact.map(m => ({ ...m,
    requiredIds: m.profileIds.filter(id => (byId.get(id)!.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).includes(m.field)),
    sharedIds: m.profileIds.filter(id => !(byId.get(id)!.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).includes(m.field))
  }));
  const buckets = new Map<string, string[]>();
  for (const p of active) {
    const key = recordFingerprint(p); const ids = buckets.get(key) ?? []; ids.push(p.id); buckets.set(key, ids);
  }
  const whole = [...buckets.values()].filter(ids => ids.length > 1);
  // Identical records that explicitly allow every field to be shared are shown, never preselected.
  const suggested = whole.flatMap(ids => (byId.get(ids[0])!.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).length ? ids.slice(1) : []);
  return { whole, suggested, conflicts: fields.filter(m => m.requiredIds.length), shared: fields.filter(m => m.sharedIds.length), equivalent: raw.equivalent, possible: raw.possible };
}

export interface DuplicateDeletionReview {
  groupId: string;
  sources: Profile[];
  targets: { id: string; reason: string }[];
}

/** Field matches only enter a deletion review through an individual, explicit user selection. */
export function prepareDuplicateDeletion(profiles: readonly Profile[], groupId: string, requested?: readonly string[]): DuplicateDeletionReview {
  const sources = profiles.filter(p => p.groupId === groupId);
  const report = reviewGroupDuplicates(sources, groupId);
  const ids = [...new Set(requested ?? report.suggested)];
  const targets = ids.map(id => {
    const p = sources.find(p => p.id === id);
    if (!p || p.status === 'incomplete') throw new Error('Only completed profiles in this group can enter duplicate deletion review.');
    const identical = report.whole.some(bucket => bucket.includes(id));
    const fields = report.conflicts.filter(m => m.profileIds.includes(id)).map(m => DUPLICATE_LABELS[m.field]);
    if (!identical && !fields.length) throw new Error('This record no longer has a reported duplicate match. Refresh Check Dupes.');
    return { id, reason: identical ? 'All saved record fields match another record, excluding record ID, label and timestamps.' : `User-selected removal for shared ${fields.join(', ')}. A field match does not prove the whole record is a duplicate.` };
  });
  return { groupId, sources, targets };
}

/** Recheck the reviewed snapshot and scope immediately before the existing atomic delete action. */
export function confirmedDuplicateDeletion(review: DuplicateDeletionReview, selected: ReadonlySet<string>, current: readonly Profile[]): string[] {
  if (JSON.stringify(current.filter(p => p.groupId === review.groupId)) !== JSON.stringify(review.sources)) throw new Error('This group changed after review. Cancel and refresh Check Dupes before deleting.');
  const proposed = new Set(review.targets.map(t => t.id));
  if ([...selected].some(id => !proposed.has(id))) throw new Error('Deletion selection is outside the reviewed targets.');
  const ids = review.targets.filter(t => selected.has(t.id)).map(t => t.id);
  if (!ids.length) throw new Error('Select at least one reviewed record to delete.');
  const report = reviewGroupDuplicates(review.sources, review.groupId);
  for (const id of ids) {
    const related = report.whole.find(bucket => bucket.includes(id)) ?? [...new Set(report.conflicts.filter(m => m.profileIds.includes(id)).flatMap(m => m.profileIds))];
    if (!related.some(other => other !== id && !selected.has(other))) throw new Error('Keep at least one matching record. Deselect a deletion target.');
  }
  return ids;
}
