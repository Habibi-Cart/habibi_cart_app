/** Independent shipping-name choices. Lists use row order, never wrap or generate replacements. */
export interface NameComponentControl {
  mode: 'keep' | 'generate' | 'set' | 'list'; value: string; list: string;
  /** Creation-only choices. Existing Bulk Edit and legacy callers may omit them. */
  generationMethod?: 'random' | 'smart'; reference?: string;
  gender?: 'mixed' | 'masculine' | 'feminine'; sameInitial?: boolean;
}
export interface NameControls { firstName: NameComponentControl; lastName: NameComponentControl }
export const emptyNameControls = (): NameControls => ({ firstName: { mode: 'keep', value: '', list: '' }, lastName: { mode: 'keep', value: '', list: '' } });
export const hasNameControls = (controls?: NameControls) => !!controls && (controls.firstName.mode !== 'keep' || controls.lastName.mode !== 'keep');
export const isValidNameComponent = (value: string) => /^(?=.*\p{L})[\p{L}\p{M} .'’\-]+$/u.test(value.trim());
export function nameList(text: string): string[] {
  if (!text.trim()) return [];
  const lines = text.replace(/\r/g, '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map(line => line.trim());
}
/** Shortage is structural: even an Incomplete save cannot invent a positional assignment. */
export function assertNameListCapacity(controls: NameControls | undefined, quantity: number): void {
  for (const key of ['firstName', 'lastName'] as const) {
    const control = controls?.[key];
    if (control?.mode === 'list' && nameList(control.list).length < quantity) throw new Error(`Shipping ${key === 'firstName' ? 'first' : 'last'} name list has ${nameList(control.list).length} entries for ${quantity} profiles. Add entries; names are never repeated automatically.`);
  }
}
export function applyNameControls<T extends { firstName: string; lastName: string }>(rows: readonly T[], controls?: NameControls): T[] {
  assertNameListCapacity(controls, rows.length);
  const lists = { firstName: nameList(controls?.firstName.list ?? ''), lastName: nameList(controls?.lastName.list ?? '') };
  return rows.map((row, index) => {
    const next = { ...row };
    for (const key of ['firstName', 'lastName'] as const) {
      const control = controls?.[key];
      if (control?.mode === 'set') next[key] = control.value.trim();
      else if (control?.mode === 'list') next[key] = lists[key][index];
    }
    return next;
  });
}
export function nameControlErrors(controls: NameControls | undefined, quantity: number): string[] {
  const errors: string[] = [];
  try { assertNameListCapacity(controls, quantity); } catch (e) { errors.push((e as Error).message); }
  for (const key of ['firstName', 'lastName'] as const) {
    const c = controls?.[key], label = `Shipping ${key === 'firstName' ? 'first' : 'last'} name`;
    if (c?.mode === 'set' && !isValidNameComponent(c.value)) errors.push(`${label} must contain letters and valid name punctuation.`);
    if (c?.mode === 'list') nameList(c.list).forEach((value, i) => { if (!isValidNameComponent(value)) errors.push(`${label} list entry ${i + 1} is empty or invalid.`); });
  }
  return errors;
}
