import { useState } from 'react';
import { Check, CreditCard, Search } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import type { OrderAssignment } from '../../types/orders';
import { withOrderCard } from '../../utils/order-assignments';
import { OrderModal } from './OrderModal';

export function OrderCardAssignment({ previous, orderLabel, busy, error, onClose, onSave }: {
  previous?: OrderAssignment; orderLabel: string; busy: boolean; error: string;
  onClose: () => void; onSave: (assignment: OrderAssignment) => Promise<void>;
}) {
  const cards = useProfileStore(state => state.cards);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(previous?.cardId ?? '');
  const card = cards.find(item => item.id === selected);
  const visible = cards.filter(item => [item.nickname, item.cardholderName, item.brand, item.last4].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <OrderModal title="Assign saved card" subtitle={orderLabel} busy={busy} onClose={onClose}
    secondary={previous && (previous.cardId || previous.cardLast4) ? <button className="ord-button" disabled={busy} onClick={() => void onSave(withOrderCard(previous, null))}>Remove card</button> : undefined}
    footer={<button className="ord-button ord-primary" disabled={busy || !card} onClick={() => card && void onSave(withOrderCard(previous, card))}>Save card</button>}>
    <p className="ord-subdued">Choose a Card Vault card for this order. Your profile and recipient details stay saved.</p>
    <label className="ord-card-search"><Search size={16} aria-hidden="true"/><input className="ord-field" aria-label="Search saved cards" placeholder="Search name, cardholder or last four digits" value={search} onChange={event => setSearch(event.target.value)}/></label>
    <div className="ord-profile-results ord-card-options" role="group" aria-label="Saved cards">
      {visible.map(item => <button type="button" className={'ord-profile-option' + (selected === item.id ? ' is-selected' : '')} key={item.id} disabled={busy} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>
        <CreditCard size={20} aria-hidden="true"/><span><strong>{item.nickname || item.cardholderName || item.brand}</strong><small>{[item.cardholderName, item.brand, '•••• ' + item.last4].filter(Boolean).join(' · ')}</small></span>{selected === item.id && <Check size={17} aria-hidden="true"/>}
      </button>)}
      {!visible.length && <p className="ord-subdued">{cards.length ? 'No saved cards match your search.' : 'Add a card in Card Vault, then assign it here.'}</p>}
    </div>
    {error && <p className="ord-form-error" role="alert">{error}</p>}
  </OrderModal>;
}
