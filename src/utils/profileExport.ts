import type { Group, Profile, Template } from '../types';
import { AYCD_BLANK_PROFILE, AYCD_TEMPLATE } from '../data/templates';
import { exportProfilesToCsv, profileToRow, type ExportCardDetails, type ExportContext } from './csvHandler';
import { assertBillingIdentity } from './profileIdentity';
import { assertUniqueGeneratedAddresses } from './propertyAddress';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export function readPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) =>
    node && typeof node === 'object' && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined, value);
}

function writeOwnValue(node: Record<string, JsonValue>, key: string, value: JsonValue) {
  // Imported column names are data. Define the property without invoking inherited setters.
  Object.defineProperty(node, key, { value, enumerable: true, configurable: true, writable: true });
}

function writePath(target: Record<string, JsonValue>, path: string, value: JsonValue) {
  const keys = path.split('.');
  let node = target;
  for (const key of keys.slice(0, -1)) {
    let child = Object.hasOwn(node, key) ? node[key] : undefined;
    if (!child || typeof child !== 'object' || Array.isArray(child)) {
      child = {};
      writeOwnValue(node, key, child);
    }
    node = child;
  }
  writeOwnValue(node, keys[keys.length - 1], value);
}
/** Text from the template becomes the bot's native type: true/false, a number, or text. */
function nativeValue(text: string, example: unknown): JsonValue {
  if (typeof example === 'boolean') return /^(true|1|yes|y|on)$/i.test(text.trim());
  if (typeof example === 'number') { const n = Number(text); return text.trim() !== '' && Number.isFinite(n) ? n : example; }
  return text;
}

/** One profile as a bot's JSON record, following the template's shape and native value types. */
export function profileToRecord(profile: Profile, template: Template, card?: ExportCardDetails, context: ExportContext = {}): Record<string, JsonValue> {
  assertBillingIdentity(profile);
  const values = profileToRow(profile, template, card, context);
  const record = structuredClone(template.jsonShape ?? {}) as Record<string, JsonValue>;
  for (const column of template.columns) {
    if (!template.mappings[column]) continue;
    writePath(record, column, nativeValue(values[column], readPath(template.jsonShape, column)));
  }
  return record;
}

/** Kept for the AYCD tests and callers that predate the generic JSON templates. */
export const profileToAycd = (profile: Profile, card?: ExportCardDetails) => profileToRecord(profile, AYCD_TEMPLATE, card) as unknown as typeof AYCD_BLANK_PROFILE;

/** IDs, timestamps and group names for one export. Profiles exported together share a batch ID. */
export function exportContexts(profiles: readonly Profile[], groups: readonly Group[] = []): Map<string, ExportContext> {
  const batchId = crypto.randomUUID();
  const timestamp = String(Date.now());
  const names = new Map(groups.map(g => [g.id, g.name]));
  return new Map(profiles.map(p => [p.id, { uuid: crypto.randomUUID(), batchId, timestamp, groupName: names.get(p.groupId) ?? '' }]));
}

/** Records in the file's root form: a list, or an object keyed by each record's ID. */
export function jsonRoot(records: Record<string, JsonValue>[], template: Template): JsonValue {
  if (template.jsonRoot !== 'keyed') return records;
  return Object.fromEntries(records.map((record, i) => [String(readPath(record, template.jsonKey || 'id') || `profile-${i + 1}`), record]));
}

export function exportProfiles(profiles: Profile[], template: Template, cards?: ReadonlyMap<string, ExportCardDetails>, groups: readonly Group[] = []): string {
  assertUniqueGeneratedAddresses(profiles, [], { allowConfirmedManualDuplicates: true });
  const contexts = exportContexts(profiles, groups);
  return template.format === 'json'
    ? JSON.stringify(jsonRoot(profiles.map(profile => profileToRecord(profile, template, cards?.get(profile.id), contexts.get(profile.id))), template), null, 2)
    : exportProfilesToCsv(profiles, template, cards, contexts);
}

export const exportExtension = (template: Template) => template.format === 'json' ? 'json' : 'csv';
export const exportMimeType = (template: Template) => template.format === 'json'
  ? 'application/json;charset=utf-8;'
  : 'text/csv;charset=utf-8;';
const fileSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'template';

/** A blank file in the bot's format: CSV headers only, or one empty JSON record. */
export function exportTemplateFile(template: Template) {
  const blank = structuredClone(template.jsonShape ?? {}) as Record<string, JsonValue>;
  return {
    content: template.format === 'json'
      ? JSON.stringify(template.jsonRoot === 'keyed' ? { 'profile-id': blank } : [blank], null, 2) + '\n'
      : exportProfilesToCsv([], template),
    filename: `${fileSlug(template.name)}-template.${exportExtension(template)}`,
    mimeType: exportMimeType(template)
  };
}

export function downloadFile(content: string | Blob, filename: string, mimeType: string): void {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Open the native desktop Save As folder picker when available, or fall back to browser download. */
export async function saveExportFile(
  content: string | Blob,
  filename: string,
  mimeType: string,
  title = 'Export profiles'
): Promise<{ canceled: boolean; filename?: string; filePath?: string }> {
  const saver = typeof window !== 'undefined' ? window.desktopApp?.saveExportFile : undefined;
  if (typeof saver === 'function') {
    const payload = content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : content;
    const res = await saver({ content: payload, defaultFilename: filename, title });
    if (res?.error) throw new Error(res.error);
    if (res?.value?.canceled) return { canceled: true };
    return { canceled: false, filename: res?.value?.filename || filename, filePath: res?.value?.filePath };
  }
  downloadFile(content, filename, mimeType);
  return { canceled: false, filename };
}

/** Compact multi-profile export failure messages so toasts stay short and readable. */
export function summarizeExportIssues(entries: ReadonlyArray<{ label: string; reason: string }>, maxShown = 3): string {
  if (!entries.length) return 'No ready profiles to export.';
  const shown = entries.slice(0, maxShown).map(e => `${e.label}: ${e.reason}`).join(' · ');
  const rest = entries.length - maxShown;
  return rest > 0 ? `${shown} (+${rest} more profile${rest === 1 ? '' : 's'}).` : shown;
}
