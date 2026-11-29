import { useState } from 'react';
import type { EmailAccount } from '../../types/desktop';
import { EmailDialog } from './EmailAccountEditor';
import { emailButton, type EmailApi } from './EmailAccountImport';

export function EmailAccountExport({ api, accounts, selectedIds, onClose, onExport }: {
  api: EmailApi; accounts: EmailAccount[]; selectedIds: string[]; onClose: () => void; onExport: (message: string) => void;
}) {
  const [scope, setScope] = useState<'selected' | 'all'>(selectedIds.length ? 'selected' : 'all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const count = scope === 'selected' ? selectedIds.length : accounts.length;

  async function save() {
    if (busy || !count) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.exportAccounts(scope === 'selected' ? { scope, ids: selectedIds } : { scope });
      if (result.error !== undefined) { setError(result.error); return; }
      if (result.value.cancelled) return;
      const { count, missingPasswords } = result.value;
      onExport(`Exported ${count} ${count === 1 ? 'account' : 'accounts'}.${missingPasswords
        ? ` ${missingPasswords} ${missingPasswords === 1 ? 'account has' : 'accounts have'} no saved password; those fields are blank.` : ''}`);
      onClose();
    } catch { setError('Could not export accounts. Try again.'); }
    finally { setBusy(false); }
  }

  return <EmailDialog title="Export accounts" onClose={() => { if (!busy) onClose(); }}>
    <div className="space-y-4 text-sm">
      <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-2 font-semibold">Accounts to export</legend>
        <label className="flex items-center gap-2"><input type="radio" name="export-scope" value="selected"
          checked={scope === 'selected'} disabled={!selectedIds.length} onChange={() => setScope('selected')} />
          Selected accounts ({selectedIds.length})</label>
        <label className="flex items-center gap-2"><input type="radio" name="export-scope" value="all"
          checked={scope === 'all'} onChange={() => setScope('all')} />All saved accounts ({accounts.length})</label>
      </fieldset>
      <div className="space-y-1">
        <p>One account per line, matching the import format:</p>
        <p>Outlook: <code>email:password:backup-email</code></p>
        <p>Gmail, iCloud, Custom IMAP: <code>email:app-password</code></p>
        <p>Missing saved passwords or backup addresses stay blank. Custom IMAP server settings must be entered separately when importing.</p>
      </div>
      <p>This text file includes saved passwords in plain text. Keep it private. OAuth tokens and proxy credentials are excluded.</p>
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={emailButton} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className={emailButton} disabled={busy || !count} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save text file'}
        </button>
      </div>
    </div>
  </EmailDialog>;
}
