import { addressReviewIssues } from './manualAddressCorrection';
import type { CardReference, Group, Profile, Template } from '../types';
import {
  DEFAULT_TEMPLATE,
  MAX_IMPORT_ROWS,
  type ExportCardDetails
} from './csvHandler';
import { downloadFile, exportProfiles } from './profileExport';
import { assertBillingIdentity, bindPaymentCard } from './profileIdentity';
import { assertUniqueGeneratedAddresses } from './propertyAddress';
import { expressionFields } from './templateExpressions';
import { resolveImportMapping, rowToImportedProfile, type ImportedProfile, type ImportMapping } from './profileImport';
import { billingExportConflicts } from './profileUpdates';
import { addressCardAssignmentIssues } from './addressCardAssignments';
import { cardFingerprint, linkedCardIssues } from './cardConsistency';

type CardBridge = Pick<
  NonNullable<Window['desktopApp']>,
  | 'decryptCardNumber'
  | 'decryptCardCvv'
  | 'encryptCardNumber'
  | 'encryptCardCvv'
>;
const desktopBridge = () =>
  typeof window !== 'undefined' ? window.desktopApp : undefined;

/** Whether a template exports the full card number. */
const needsCardNumber = (template: Template) => template.columns.some(
  (column) =>
    expressionFields(template.mappings[column] || '').includes('cardNumber') ||
    (column === 'Card Number' &&
      template.mappings[column] === 'cardNumberLast4')
);

/** Profiles whose card is saved only as its last 4 digits, when the template needs the full number. */
export function referenceOnlyCards(profiles: readonly Profile[], template: Template, vault: readonly CardReference[]): Profile[] {
  if (!needsCardNumber(template)) return [];
  const vaultById = new Map(vault.map(card => [card.id, card]));
  return profiles.filter(p => {
    const linked = p.cardId ? vaultById.get(p.cardId) : undefined;
    const encrypted = linked ? linked.encryptedCardNumber : p.encryptedCardNumber;
    return Boolean(p.cardId || p.cardNumberLast4 || encrypted) && !encrypted;
  });
}

/** The question asked before exporting profiles whose full card number is not saved. */
export function referenceOnlyWarning(profiles: readonly Profile[]): string {
  const n = profiles.length;
  const names = profiles.slice(0, 3).map(p => p.profileName).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
  return `${n} profile${n === 1 ? ' has' : 's have'} only the last 4 digits of the card saved (${names}), so the Card Number will show only those digits (like ****1234) for ${n === 1 ? 'it' : 'them'} in this export. Add the full numbers in Card Vault to include them.\n\nExport anyway?`;
}

/**
 * Plaintext exists only for the explicit export action, never in the profile store. With allowCardReferences,
 * a card saved only as its last 4 digits exports as ****1234 instead of stopping the export.
 */
export async function exportProfilesWithCards(
  profiles: Profile[],
  template: Template = DEFAULT_TEMPLATE,
  vault: CardReference[] = [],
  bridge: CardBridge | undefined = desktopBridge(),
  groups: readonly Group[] = [],
  { allowCardReferences = false, readVault }: { allowCardReferences?: boolean; readVault?: () => readonly CardReference[] } = {}
): Promise<string> {
  assertUniqueGeneratedAddresses(profiles, [], { allowConfirmedManualDuplicates: true });
  const needsNumber = needsCardNumber(template);
  const needsCvv = template.columns.some(
    (column) =>
      expressionFields(template.mappings[column] || '').includes('cvv') ||
      (column === 'CVV' && template.mappings[column] === 'cvvNote')
  );
  const details = new Map<string, ExportCardDetails>();
  const currentVault = readVault?.() ?? vault;
  const vaultById = new Map(currentVault.map(card => [card.id, structuredClone(card)]));
  const problems = profiles.flatMap(p => [...addressCardAssignmentIssues(p), ...linkedCardIssues(p, currentVault), ...billingExportConflicts(p, vaultById.get(p.cardId || ''))].map(reason => `Profile "${p.profileName}": ${reason}`));
  if (problems.length) throw new Error(problems.join(' '));
  const reviewedCards = new Map([...new Set(profiles.flatMap(p => p.cardId ? [p.cardId] : []))].map(id => [id, cardFingerprint(vaultById.get(id)!)]));
  const cache = new Map<string, Promise<string>>();
  const unlock = (encrypted: string, kind: 'number' | 'cvv') => {
    const key = `${kind}:${encrypted}`;
    if (!cache.has(key))
      cache.set(
        key,
        (async () => {
          if (!bridge)
            throw new Error(
              'Open the desktop app to export saved full card details.'
            );
          const result = await (kind === 'number' ? bridge.decryptCardNumber(encrypted) : bridge.decryptCardCvv(encrypted));
          if (!result.value || result.error)
            throw new Error(
              'Could not unlock saved card details. Re-enter them in Card Vault on this computer account.'
            );
          if (
            !(kind === 'number' ? /^\d{12,19}$/ : /^\d{3,4}$/).test(
              result.value
            )
          )
            throw new Error(
              'Saved card details are invalid. Update them in Card Vault.'
            );
          return result.value;
        })()
      );
    return cache.get(key)!;
  };
  const resolved: Profile[] = [];
  for (const profile of profiles) {
    const reviewErrors=addressReviewIssues(profile);
    if(reviewErrors.length)throw new Error(reviewErrors.join(' '));
    const linked = profile.cardId ? vaultById.get(profile.cardId) : undefined;
    // Validate against the live vault owner before unlocking payment details.
    assertBillingIdentity(profile);
    const conflicts = billingExportConflicts(profile, linked);
    if (conflicts.length) throw new Error(`Profile "${profile.profileName}": ${conflicts.join(' ')}`);
    // Refresh live payment details without recapturing/normalizing imported billing contact text.
    const payment = linked ? bindPaymentCard(profile, linked, false).coreIdentity!.payment : undefined;
    const current = payment ? { ...profile, ...payment, coreIdentity: profile.coreIdentity ? { ...profile.coreIdentity, payment } : undefined } : profile;
    assertBillingIdentity(current);
    const encryptedNumber = linked
      ? linked.encryptedCardNumber
      : profile.encryptedCardNumber;
    const encryptedCvv = linked ? linked.encryptedCardCvv : profile.encryptedCardCvv;
    const hasCard = Boolean(profile.cardId || profile.cardNumberLast4 || encryptedNumber);
    const value = { cardNumber: '', cvv: '' };
    if (hasCard && needsNumber && (encryptedNumber || !allowCardReferences)) {
      if (!encryptedNumber)
        throw new Error(
          `Profile "${profile.profileName}" has only a card reference. Save its full card number in Card Vault before exporting.`
        );
      value.cardNumber = await unlock(encryptedNumber, 'number');
    }
    // A card without a saved CVV exports a blank CVV column rather than failing.
    if (hasCard && needsCvv && encryptedCvv)
      value.cvv = await unlock(encryptedCvv, 'cvv');
    details.set(profile.id, value);
    resolved.push(current);
  }
  const latestVault = readVault?.() ?? vault;
  const changed = profiles.filter(p => p.cardId && (!latestVault.some(card => card.id === p.cardId) || cardFingerprint(latestVault.find(card => card.id === p.cardId)!) !== reviewedCards.get(p.cardId)));
  if (changed.length) throw new Error(changed.map(p => `Profile "${p.profileName}": the linked Card Vault card changed during export. Refresh and review before exporting again.`).join(' '));
  return exportProfiles(resolved, template, details, groups);
}

export function downloadCsv(csv: string, filename: string): void {
  downloadFile(csv, filename, 'text/csv;charset=utf-8;');
}

/**
 * Rows become profiles through `mapping` (auto-detected from the headers when omitted). Full card
 * numbers and CVVs are encrypted before they reach the result; plaintext never leaves this function.
 */
export async function importProfileRows(
  rows: Record<string, string>[],
  groupId: string,
  bridge: CardBridge | undefined = desktopBridge(),
  mapping: ImportMapping = resolveImportMapping([...new Set(rows.flatMap(row => Object.keys(row)))])
): Promise<ImportedProfile[]> {
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new Error(`Too many rows to import (${MAX_IMPORT_ROWS.toLocaleString()} maximum).`);
  }
  const profiles: ImportedProfile[] = [];
  for (const [index, row] of rows.entries()) {
    const { profile, cardNumber: number, cvv } = rowToImportedProfile(row, mapping, index, groupId);
    let encryptedCardNumber: string | undefined;
    let encryptedCardCvv: string | undefined;

    const fullNumber = /^\d{12,19}$/.test(number);
    const fullCvv = /^\d{3,4}$/.test(cvv);
    if (number && !fullNumber && !/^(?:[*xX•]+)?\d{4}$/.test(number))
      throw new Error(
        `Row ${index + 1}: enter a full card number or a last-four reference.`
      );
    if (/^\d+$/.test(cvv) && !fullCvv)
      throw new Error(`Row ${index + 1}: CVV must have 3 or 4 digits.`);
    if (fullNumber || fullCvv) {
      if (!bridge)
        throw new Error(
          'Open the desktop app to import full card details securely.'
        );
      if (fullNumber) {
        const result = await bridge.encryptCardNumber(number);
        if (!result.value || result.error)
          throw new Error(
            `Row ${index + 1}: card number could not be saved. Check the number and try again.`
          );
        encryptedCardNumber = result.value;
      }
      if (fullCvv) {
        const result = await bridge.encryptCardCvv(cvv);
        if (!result.value || result.error)
          throw new Error(`Row ${index + 1}: CVV could not be saved.`);
        encryptedCardCvv = result.value;
      }
    }
    profiles.push({ ...profile, encryptedCardNumber, encryptedCardCvv });
  }
  return profiles;
}
