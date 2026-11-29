import { CalendarDays, Check, Clipboard, CreditCard, ExternalLink, FileText, ImagePlus, Layers, Mail, Package, Pencil, RefreshCw, Truck, UserRound, UserRoundPlus, Wallet, X, ChevronDown } from 'lucide-react';
import type { RefObject, MouseEvent } from 'react';
import type { EmailResult } from '../../types/desktop';
import type { OrderManualDetails, OrderMoney, OrderRecord, ParcelStatus } from '../../types/orders';
import { cohortDate, orderParcels } from '../../utils/order-reporting';
import { parcelDeliveryDisplay, shippingRecipient } from '../../utils/order-deliveries';
import { orderActivityDate } from '../../utils/order-list-filter';
import { orderSourceLabel, orderStatusLabel, parcelStatusLabels } from '../../utils/order-status';
export { parcelStatusLabels } from '../../utils/order-status';
import { ProductPhoto } from './ProductPhoto';
import { RetailerMark } from './RetailerMark';
import { useProfileStore } from '../../store/useProfileStore';

const statusLabels = { ordered: 'Ordered', shipped: 'Shipped', delivered: 'Delivered', canceled: 'Canceled', declined: 'Declined', pending_review: 'Review hold' };
const date = (value?: string) => value && !/\b\d{4}\b/.test(value) ? value.slice(0,100) : value && Number.isFinite(Date.parse(value))
  ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00' : value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Not recorded';
const money = (value?: OrderMoney) => value ? value.currency ? new Intl.NumberFormat(undefined, { style: 'currency', currency: value.currency }).format(value.cents / 100) : (value.cents / 100).toFixed(2) : '—';
async function unwrap<T>(request: Promise<EmailResult<T>>) { const result = await request; if (result.error) throw new Error(result.error); return result.value; }
function CarrierMark({ carrier }: { carrier?: string }) {
  return <span className="ord-carrier-mark" data-carrier={carrier} aria-hidden="true">
    {carrier === 'USPS' ? <img src="/assets/retailers/carrier-usps.ico" alt=""/>
      : carrier === 'UPS' ? <img src="/assets/retailers/carrier-ups.ico" alt=""/>
      : carrier === 'FedEx' ? <img src="/assets/retailers/carrier-fedex.ico" alt=""/> : <Truck size={23}/>}
  </span>;
}

function CopyableEmail({ email, label }: { email: string; label: string }) {
  const showToast = useProfileStore(state => state.showToast);
  return <p className="ord-email-copy"><span>{email}</span><button type="button" className="ord-icon-button" aria-label={'Copy ' + label} title={'Copy ' + label}
    onClick={() => void navigator.clipboard.writeText(email).then(() => showToast('Email copied')).catch(() => showToast('Could not copy email'))}><Clipboard size={13}/></button></p>;
}

export function OrderDetailPanel({ order, busy, onClose, onMenu, onEdit, onAssign, onAssignCard, onPhoto, onMark, onAction, shippingRef, evidenceRef }: {
  order: OrderRecord; busy: boolean; onClose: () => void; onMenu: (event: MouseEvent<HTMLButtonElement>) => void; onEdit: () => void; onAssign: () => void; onPhoto: (index: number) => void;
  onMark: (status: OrderManualDetails['shippingStatus']) => void; onAction: (task: () => Promise<unknown>) => Promise<void>;
  onAssignCard: () => void; shippingRef: RefObject<HTMLElement | null>; evidenceRef: RefObject<HTMLElement | null>;
}) {
  const api = window.desktopApp?.outlook;
  const showToast = useProfileStore(state => state.showToast);
  const parcels = orderParcels(order), assignment = order.assignment;
  const recipient = shippingRecipient(order, parcels.length === 1 ? parcels[0] : undefined);
  const failed = order.status === 'canceled' || order.status === 'declined';
  const amount = order.manualDetails?.amount ?? order.amount ?? order.reportedTotal;
  const quantity = order.products.reduce((sum, product) => sum + (product.quantity ?? 0), 0);
  const review = order.actionableIssues ?? order.issues;
  const steps: ParcelStatus[] = ['shipped', 'in_transit', 'out_for_delivery', 'delivered'];
  const statusLabel = orderStatusLabel(order);
  return <aside className="ord-drawer ord-detail" aria-label="Order details">
    <header className="ord-drawer-header"><div className="ord-detail-heading"><Package size={29} aria-hidden="true"/><div><h2>{order.status==='canceled'?'Cancellation details':order.status==='declined'?'Decline details':'Shipping details'}</h2><p className="ord-detail-subtitle"><RetailerMark retailer={order.retailer}/>{order.retailer} · {order.orderNumber ? 'Order #' + order.orderNumber : 'Checkout attempt'}</p></div></div><span className="ord-status" data-status={statusLabel === 'Delivery issue' ? 'canceled' : order.status}>{statusLabel}</span><button className="ord-icon-button" aria-label="Close order details" onClick={onClose}><X size={18}/></button></header>
    <div className="ord-drawer-body">
      <p className="ord-source-label ord-source-top"><Mail size={14}/>{orderSourceLabel(order)}</p>
      <div className="ord-detail-people ord-recipient-first">
        <section><h3><UserRound size={17}/>Ship to<button className="ord-icon-button ord-section-edit" aria-label="Edit recipient assignment" title="Edit recipient assignment" disabled={busy || !api} onClick={onAssign}><Pencil size={14}/></button></h3><strong>{recipient.name || 'Name unavailable'}</strong>{order.originalRecipient || assignment?.email ? <CopyableEmail email={order.originalRecipient || assignment!.email!} label="recipient email"/> : <p>Original email unavailable</p>}<p className="ord-address">{recipient.address || 'Shipping address unavailable'}</p>{assignment?.phone && <p>{assignment.phone}</p>}</section>
      </div>
      {(order.status === 'canceled' || order.status === 'declined' || order.cancellationReason) && <section className="ord-detail-section ord-reason"><h3>{order.status === 'declined' ? 'Decline reason' : 'Cancellation reason'}</h3><p>{order.cancellationReason || order.discordCancellationReason || 'Reason not provided'}</p><small>{order.cancellationReason ? 'From email' : order.discordCancellationReason ? 'Reported by Discord' : ''}</small></section>}
      {(parcels.length > 0 || !failed || !!order.manualDetails?.shippingStatus) && <section ref={shippingRef} className="ord-detail-section ord-detail-shipping" aria-label="Shipping">{!parcels.length && <h3><Truck size={19}/>Shipment<button className="ord-icon-button ord-section-edit" aria-label="Edit shipment" title="Edit shipment" disabled={busy || !api} onClick={onEdit}><Pencil size={14}/></button></h3>}
        {order.shippingStatusSource && <p className="ord-subdued">{order.shippingStatusSource === 'tracking' ? 'Shipped based on manually entered tracking.' : order.shippingStatusSource === 'manual' ? 'Marked ' + statusLabels[order.status].toLowerCase() + ' manually.' : order.shippingStatusSource === 'email' ? 'Latest status from the retailer email.' : 'Latest status from carrier tracking.'}</p>}
        {parcels.map((parcel, index) => {
          const status = parcel.status ?? (order.status === 'delivered' ? 'delivered' : order.status === 'shipped' ? 'shipped' : undefined);
          const step = status ? steps.indexOf(status) : -1;
          const timing = parcelDeliveryDisplay(order, parcel);
          const parcelRecipient = shippingRecipient(order, parcel);
          const differentRecipient = parcels.length > 1 && (parcelRecipient.name !== recipient.name || parcelRecipient.address !== recipient.address);
          return <div className="ord-shipment" key={parcel.tracking}>
            <div className="ord-shipment-top">
              <div className="ord-shipment-estimate"><CalendarDays size={19} aria-hidden="true"/><dl className="ord-shipment-facts"><div><dt>{timing?.label || 'Delivery estimate'}</dt><dd>{timing?.value || 'Not applicable'}{timing?.label === 'Estimated delivery' && parcel.expectedDeliverySource === 'manual' && <small>Manual estimate</small>}</dd></div></dl><button className="ord-icon-button" aria-label="Refresh tracking" title="Refresh tracking" disabled={busy || !api || !['UPS','USPS','FedEx'].includes(parcel.carrier ?? '')} onClick={() => void onAction(() => unwrap(api!.ordersRefreshTracking({ id: order.id, tracking: parcel.tracking, background: true })))}><RefreshCw size={16}/></button>{index===0&&<button className="ord-icon-button" aria-label="Edit shipment" title="Edit shipment" disabled={busy || !api} onClick={onEdit}><Pencil size={14}/></button>}</div>
              <div className="ord-parcel-identity"><CarrierMark carrier={parcel.carrier}/><div className="ord-tracking-code">{parcels.length > 1 && <small>Package {index + 1} · </small>}<strong>{parcel.carrier || 'Tracking'}:</strong><span>{parcel.tracking}</span><button className="ord-icon-button" title="Copy tracking number" aria-label={'Copy tracking ' + parcel.tracking} onClick={() => void navigator.clipboard.writeText(parcel.tracking).then(() => showToast('Tracking number copied')).catch(() => showToast('Could not copy tracking number'))}><Clipboard size={13}/></button></div><button className="ord-text-button ord-open-tracking" disabled={busy || !api || !['UPS','USPS','FedEx'].includes(parcel.carrier ?? '')} onClick={() => void onAction(() => unwrap(api!.ordersOpenTracking({ id: order.id, tracking: parcel.tracking })))}>Open tracking<ExternalLink size={12}/></button></div>
            </div>
            {differentRecipient && <p className="ord-subdued">Ship to: {[parcelRecipient.name, parcelRecipient.address].filter(Boolean).join(' · ') || 'Not recorded'}</p>}
            {status && (step < 0 || status === 'pre_transit') && <p className="ord-shipment-special" data-status={status}>{parcelStatusLabels[status]}</p>}
            {parcel.statusSource === 'manual' && <p className="ord-subdued">Status set manually</p>}
            {parcel.error && <p className="ord-tracking-error" role="status">{parcel.error}</p>}
            {parcel.notice && !parcel.error && <p className="ord-subdued" role="status">{parcel.notice}</p>}
            <ol className="ord-shipment-steps" aria-label="Shipment progress">{steps.map((value, number) => <li key={value} className={number < step ? 'is-reached is-complete' : number === step ? 'is-reached is-current' + (status === 'delivered' ? ' is-complete' : '') : ''} aria-current={number === step ? 'step' : undefined}><i>{(number < step || status === 'delivered') && <Check size={11} strokeWidth={3}/>}</i>{parcelStatusLabels[value]}</li>)}</ol>
            <div className="ord-shipment-meta"><span>{parcel.latestEvent || (parcel.lastChecked ? 'Last checked ' + new Date(parcel.lastChecked).toLocaleString() : 'Not checked yet')}</span></div>
            {parcel.latestEvent && parcel.lastChecked && <p className="ord-shipment-checked">Last checked {new Date(parcel.lastChecked).toLocaleString()}</p>}
          </div>;
        })}
        {!parcels.length && <p className="ord-subdued">No tracking number found yet.</p>}
        {!order.attempt && ['ordered','shipped'].includes(order.status) && <div className="ord-shipping-actions">{order.status === 'ordered' && <button className="ord-text-button" disabled={busy} onClick={() => onMark('shipped')}>Mark shipped</button>}<button className="ord-text-button" disabled={busy} onClick={() => onMark('delivered')}>Mark delivered</button></div>}
        {order.manualDetails?.shippingStatus && <button className="ord-text-button" disabled={busy} onClick={() => onMark(undefined)}>Clear manual shipping status</button>}
      </section>}
      <div className="ord-detail-people ord-payment-later">
        <section><h3><CreditCard size={17}/>Profile &amp; payment<button className="ord-icon-button ord-section-edit" aria-label="Edit profile assignment" title="Edit profile assignment" disabled={busy || !api} onClick={onAssign}><Pencil size={14}/></button></h3><strong className="ord-profile-name" title={assignment?.profileName}>{assignment?.profileName || (assignment ? 'Manual details' : 'Unassigned')}</strong>{assignment?.email && assignment.email !== assignment.profileName && <CopyableEmail email={assignment.email} label="profile email"/>}{assignment?.profileGroupName && <p>{assignment.profileGroupName}</p>}<div className="ord-payment-line"><p>{[assignment?.cardBrand, assignment?.cardNickname, assignment?.cardLast4 && '•••• ' + assignment.cardLast4].filter(Boolean).join(' · ') || 'Card unassigned'}</p><button className="ord-text-button" disabled={busy || !api} onClick={onAssignCard}><CreditCard size={14}/>{assignment?.cardId || assignment?.cardLast4 ? 'Change card' : 'Assign card'}</button></div></section>
      </div>
      <section className="ord-detail-section ord-detail-fold"><details><summary><Package size={16}/>Order totals &amp; items</summary><div className="ord-fold-content">      <dl className="ord-detail-metrics"><div><dt><Wallet aria-hidden="true"/>Order total{order.manualDetails?.amount ? ' · Manual' : ''}</dt><dd>{money(amount)}</dd></div><div><dt><Layers aria-hidden="true"/>Quantity</dt><dd>{quantity ? quantity.toLocaleString() + '×' : '—'}</dd></div><div><dt><CalendarDays aria-hidden="true"/>{failed ? (order.status === 'canceled' ? 'Canceled' : 'Declined') : 'Placed'}</dt><dd>{date(failed ? orderActivityDate(order) : cohortDate(order))}</dd></div></dl>
      {order.manualDetails?.amount && order.amount && <p className="ord-subdued">Original email total {money(order.amount)}</p>}
      <section className="ord-detail-section ord-detail-items"><h3><Package size={17}/>Items ({order.products.length})</h3>
        {order.products.length ? order.products.map((product, index) => <div className="ord-detail-product" key={index}>
          <button className="ord-photo-button" disabled={busy || !api} aria-label={'Change photo for ' + product.name} onClick={() => onPhoto(index)}><ProductPhoto src={product.photo} name={product.name}/><span><ImagePlus size={12}/>{product.photo ? 'Change' : 'Add photo'}</span></button>
          <div className="ord-detail-product-name"><h4>{product.name}</h4><small>{order.retailer}{product.sku ? ' · ' + product.sku : ''}</small>{product.unitPrice ? <small>{money(product.unitPrice)} each{product.priceSource === 'discord' ? ' · Reported by Discord' : product.priceSource === 'manual' ? ' · Manual' : ''}</small> : <button className="ord-text-button" disabled={busy || !api} onClick={onEdit}>Add item price</button>}{product.updates?.some(update => update.partial) && <small>Partial changes recorded · see source evidence</small>}</div><strong className="ord-quantity-badge">{product.quantity ?? '?'}×</strong>
          {product.lineTotal && <strong>{money(product.lineTotal)}</strong>}
        </div>) : <p className="ord-subdued">Product details have not been found yet.</p>}
      </section>
      </div></details></section>
      <section ref={evidenceRef} className="ord-detail-section ord-detail-fold"><details><summary><Mail size={16}/>Source evidence <small>{order.sources.length} {order.sources.length === 1 ? 'message' : 'messages'}</small></summary><div className="ord-fold-content">
        {order.sources.map(source => <details key={source.id} className="ord-source-message"><summary>{source.type === 'discord' ? 'Discord' : 'Email'} · {source.kind.replace('_', ' ')} · {date(source.receivedAt)}<span>{source.subject}</span></summary><p className="ord-subdued">{source.type === 'discord' ? 'Channel #' + source.channelName : 'Received in ' + source.accountEmail}</p><p className="ord-subdued">{source.type === 'discord' ? 'Saved order fields only; proxy and credential fields are discarded.' : 'Saved email text; attachments and remote images are not loaded.'}</p><pre>{source.text}</pre>{source.type === 'discord' && <button className="ord-button" disabled={busy} onClick={() => void onAction(() => unwrap(api!.ordersOpenDiscord({ id: order.id, sourceId: source.id })))}>Open Discord message<ExternalLink size={12}/></button>}</details>)}
      </div></details></section>
      <section className="ord-detail-section ord-detail-fold"><details><summary><FileText size={16}/>Additional details</summary><div className="ord-fold-content">
        <dl className="ord-detail-additional">{[['Checkout', order.checkoutEvidence === 'manual' ? 'Manually confirmed' : order.checkoutOutcome?.replace('_',' ')], ['Original email total', order.amount && money(order.amount)], ['Bot-reported status', order.discordStatus?.replace('_',' ')], ['Bot profile label', order.profileHint], ['Billing address', assignment?.billingAddress], ['Manual notes', order.manualDetails?.notes], ['Canceled amount', order.cancellationAmount && money(order.cancellationAmount)]].filter(([,value]) => value).map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {assignment && <div className="ord-assigned-snapshot"><p>{assignment.name} {assignment.email}</p><p>{[assignment.profileName || 'Manual details', assignment.profileGroupName, 'saved ' + date(assignment.assignedAt)].filter(Boolean).join(' · ')}</p></div>}
        {order.manualDetails?.amount && <p>Order amount: {money(order.manualDetails.amount)}</p>}
        {order.issues.length > 0 && <details><summary>{!order.needsReview && review.length ? 'Reviewed — original extraction notes' : 'Original extraction notes'}</summary><ul>{order.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></details>}
        {order.cancellationDetails && <p>{order.cancellationDetails}</p>}
      </div></details></section>
      {order.needsReview && <section className="ord-review-note" aria-label="Review note"><details><summary>View review note</summary><ul>{review.map(issue => <li key={issue}>{issue}</li>)}</ul><button className="ord-button" disabled={busy || !api} onClick={() => void onAction(() => unwrap(api!.ordersReview({ id: order.id, fingerprint: order.fingerprint })))}>Mark reviewed</button></details></section>}
    </div>
    <footer className="ord-drawer-footer"><button className="ord-button" aria-label="Edit price, tracking and notes" disabled={busy || !api} onClick={onEdit}><Pencil size={15}/>Edit details</button><button className="ord-button ord-primary" aria-label="Assign profile or details" disabled={busy || !api} onClick={onAssign}><UserRoundPlus size={15}/>Assign profile</button><button type="button" className="ord-button ord-primary" aria-haspopup="menu" onClick={onMenu}>Order actions<ChevronDown size={15}/></button></footer>
  </aside>;
}
