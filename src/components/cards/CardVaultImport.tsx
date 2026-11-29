import { useState } from 'react';
import { useProfileStore } from '../../store/useProfileStore';
import type { CardReference } from '../../types';
import { cardCsvTemplate, maskedCard, readCardImport, reviewCardImport, type CardImportChoice, type CardImportEntry, type CardImportReview } from '../../utils/cardImport';
import { CsvImportDialog } from '../common/CsvImportDialog';

export function CardVaultImport({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = useState<readonly CardReference[]>([]);
  const [rows, setRows] = useState<CardImportReview[]>([]);
  const [choices, setChoices] = useState<Record<number, CardImportChoice>>({});
  const ready = rows.filter(row => row.status === 'ready');
  const duplicates = rows.filter(row => row.status === 'duplicate');
  const review = rows.filter(row => row.status === 'review');
  const selected = review.filter(({ entry }) => choices[entry.row] && choices[entry.row] !== 'skip');

  async function refreshReview(entries: CardImportEntry[], cards: readonly CardReference[]) {
    setRows(await reviewCardImport(entries, cards));
    setSnapshot(cards);
    setChoices({});
  }

  async function read(text: string) {
    const file = await readCardImport(text);
    await refreshReview(file.items, useProfileStore.getState().cards);
    return file;
  }

  async function save(entries: CardImportEntry[]) {
    const store = useProfileStore.getState();
    if (store.cards !== snapshot) {
      await refreshReview(entries, store.cards);
      return 'The saved cards changed while this preview was open. Review the updated matches before importing.';
    }
    const updates = selected.flatMap(({ entry, update }) => choices[entry.row] === 'update' && update ? [update] : []);
    if (new Set(updates.map(update => update.id)).size !== updates.length) {
      return 'Choose at most one update per saved card.';
    }
    const added = [...ready, ...selected.filter(({ entry }) => choices[entry.row] === 'separate')];
    store.withPersistenceTransaction(() => {
      for (const { id, changes } of updates) store.updateCard(id, changes);
      for (const { entry } of added) store.addCard(entry.card);
      const outcomes = [
        ...(added.length ? [`Imported ${added.length} ${added.length === 1 ? 'card' : 'cards'}`] : []),
        ...(updates.length ? [`Updated ${updates.length} ${updates.length === 1 ? 'card' : 'cards'}`] : [])
      ];
      store.showToast(outcomes.join(' · '));
    });
  }

  return <CsvImportDialog
    title="Import Cards"
    intro={<>Use one card per row. The desktop app encrypts card numbers and CVVs. A last-four reference can be saved in the browser.</>}
    templateName="HabibiCart_Card_Template.csv"
    template={cardCsvTemplate()}
    noun={['card', 'cards']}
    read={read}
    preview={{ count: ready.length + selected.length, content: <div className="space-y-3">
      {!!ready.length && <section aria-label="Cards ready to import">
        <h3 className="font-semibold text-emerald-700 dark:text-emerald-400">{ready.length} ready to import</h3>
        <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
          {ready.map(({ entry }) => <li key={entry.row}>Row {entry.row} · {maskedCard(entry.card)}</li>)}
        </ul>
      </section>}
      {!!duplicates.length && <details className="rounded-lg border border-slate-200 p-2 dark:border-slate-700">
        <summary className="cursor-pointer font-semibold">Duplicates skipped ({duplicates.length})</summary>
        <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto">
          {duplicates.map(({ entry, reason }) => <li key={entry.row}>Row {entry.row} · {maskedCard(entry.card)}. {reason}</li>)}
        </ul>
      </details>}
      {!!review.length && <section aria-label="Cards to review" className="space-y-2">
        <h3 className="font-semibold text-amber-800 dark:text-amber-300">Review ({review.length})</h3>
        <p>Review rows are skipped unless you choose an action. Updating a saved card may require linked profiles to be reviewed again.</p>
        <ul className="space-y-2">
          {review.map(({ entry, reason, matches, update }) => <li key={entry.row} className="space-y-1 rounded-lg border border-slate-200 p-2 dark:border-slate-700">
            <p className="font-semibold">Row {entry.row} · {maskedCard(entry.card)}</p>
            <p>{reason}</p>
            {matches?.map((match, index) => <p className="text-slate-600 dark:text-slate-300" key={index}>{match}</p>)}
            <select aria-label={`Action for row ${entry.row}`} value={choices[entry.row] ?? 'skip'}
              className="rounded-md border border-slate-200 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900"
              onChange={event => setChoices(current => ({ ...current, [entry.row]: event.target.value as CardImportChoice }))}>
              <option value="skip">Skip</option>
              <option value="separate">Import separately</option>
              {update && <option value="update">Update existing card</option>}
            </select>
          </li>)}
        </ul>
      </section>}
    </div> }}
    onImport={save}
    onClose={onClose}
  />;
}
