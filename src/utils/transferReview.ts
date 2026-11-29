import { addressReviewIssues } from './manualAddressCorrection';
import type { CardReference, Profile, Template } from '../types';
import { completionReasons } from './profileWorkflow';
import { parseCsvFile, profileToRow } from './csvHandler';
import { profileToRecord, readPath } from './profileExport';
import { billingIdentityIssues } from './profileIdentity';
import { GENERATED_FIELDS, expressionFields } from './templateExpressions';
import { shapePaths } from '../data/templates';
import { billingExportConflicts } from './profileUpdates';
import { addressCardAssignmentIssues } from './addressCardAssignments';
import { linkedCardIssues } from './cardConsistency';

export function reviewExport(profiles:Profile[],includeIncomplete=false,cards?:readonly CardReference[]) {
  const conflicts = new Map(profiles.map(profile => [profile.id, [...addressReviewIssues(profile), ...addressCardAssignmentIssues(profile), ...linkedCardIssues(profile, cards), ...billingExportConflicts(profile, cards?.find(card => card.id === profile.cardId))]]));
  const omitted=profiles.map(profile=>({profile,reasons:[...new Set([...completionReasons(profile), ...conflicts.get(profile.id)!])]})).filter(v=>v.profile.status==='incomplete'||v.reasons.length);
  const excluded=new Set(omitted.map(v=>v.profile.id));
  // Including unfinished records never bypasses primary billing validation.
  return {profiles:profiles.filter(p => !p.generationError && !conflicts.get(p.id)!.length && !billingIdentityIssues(p).some(i => i.severity === 'error') && (includeIncomplete || !excluded.has(p.id))),omitted};
}

const PAYMENT_FIELDS = new Set(['cardNumber', 'cardNumberLast4', 'cvv', 'cvvNote', 'expirationMonth', 'expirationYear', 'cardType', 'nameOnCard']);
/** Card details are decrypted only in the real file and IDs are fresh each export, so those columns are not compared. */
const comparable = (template: Template, column: string) => {
  const fields = expressionFields(template.mappings[column] || '');
  return !fields.some(field => PAYMENT_FIELDS.has(field) || GENERATED_FIELDS.has(field));
};

/** Re-read an export and confirm it holds exactly the selected profiles in the template's layout. */
export function verifyExport(output: string, profiles: Profile[], template: Template) {
  if (template.format === 'json') {
    const root: unknown = JSON.parse(output);
    const rows = template.jsonRoot === 'keyed' && root && typeof root === 'object' && !Array.isArray(root) ? Object.values(root) : root;
    if (!Array.isArray(rows) || rows.length !== profiles.length) throw new Error('Export verification failed: profile count differs from the selected data.');
    profiles.forEach((profile, index) => {
      const expected = profileToRecord(profile, template);
      const actual = rows[index];
      if (!actual || typeof actual !== 'object' || JSON.stringify(shapePaths(actual)) !== JSON.stringify(shapePaths(expected))) throw new Error('Export verification failed: JSON structure differs from the selected template.');
      for (const path of shapePaths(expected)) {
        const want = readPath(expected, path), got = readPath(actual, path);
        if (typeof want !== typeof got || (comparable(template, path) && got !== want)) throw new Error('Export verification failed: JSON values differ from the selected data.');
      }
    });
    return;
  }
  const parsed = parseCsvFile(output);
  if (parsed.rows.length !== profiles.length || JSON.stringify(parsed.headers) !== JSON.stringify(template.columns)) throw new Error('Export verification failed: row count or headers differ from the selected data.');
  profiles.forEach((profile, index) => {
    const expected = profileToRow(profile, template);
    for (const column of template.columns) if (comparable(template, column) && parsed.rows[index][column] !== expected[column]) throw new Error(`Export verification failed at row ${index + 1}. Review the selected template.`);
  });
}
