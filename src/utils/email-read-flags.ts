// Local display preferences only. These never modify the provider mailbox.
export type ReadFlags = [string, boolean][];
export function parseReadFlags(value: unknown): ReadFlags {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is [string,boolean] => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && row[0].length > 0 && row[0].length <= 1024 && typeof row[1] === 'boolean').slice(-500);
}
export function updateReadFlags(flags: ReadFlags, messageId: string, read: boolean): ReadFlags {
  return parseReadFlags([...flags.filter(([id]) => id !== messageId), [messageId, read]]);
}
export function displayedReadFlag(flags: ReadFlags, messageId: string, providerRead: boolean): boolean {
  return flags.find(([id])=>id===messageId)?.[1] ?? providerRead;
}
