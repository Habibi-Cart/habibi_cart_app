import { ImagePlus, Package, Search, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { OrderRecord } from '../../types/orders';
import './product-photo.css';

export function ProductPhoto({ src, name, className = '' }: { src?: string; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <span className={'ord-product-photo ' + className}>
    {src && !failed ? <img src={src} alt={name} loading="lazy" onError={() => setFailed(true)}/> : <Package size={24} aria-label="Product photo unavailable"/>}
  </span>;
}

async function uploadedPhoto(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10_000_000) throw new Error('Choose a PNG, JPG or WebP image smaller than 10 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = url; await image.decode();
    const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Could not prepare this photo.');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', .88);
  } finally { URL.revokeObjectURL(url); }
}

export function ProductPhotoEditor({ order, index, onClose, onSaved }: {
  order: OrderRecord; index: number; onClose: () => void; onSaved: (workspace: import('../../types/orders').OrderWorkspace) => void;
}) {
  const product = order.products[index];
  const api = window.desktopApp?.outlook;
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  const [link, setLink] = useState(product.url ?? '');
  const [customLink, setCustomLink] = useState(false);
  const [photo, setPhoto] = useState(product.photo), [source, setSource] = useState(product.photoSource ?? 'Uploaded photo');
  const [matchTitle, setMatchTitle] = useState(''), [error, setError] = useState(product.photoError ?? ''), [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; ref.current?.showModal(); return () => { alive.current = false; ref.current?.close(); }; }, []);
  async function findPhoto() {
    if (!api || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api.ordersFindProductPhoto({ id: order.id, index, url: customLink ? link.trim() || undefined : undefined });
      if (result.error) throw new Error(result.error);
      if (alive.current && result.value) { setPhoto(result.value.photo); setSource(result.value.source); setMatchTitle(result.value.title); }
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  async function savePhoto(remove = false) {
    if (!api || busy || !product.photoIdentity) return;
    setBusy(true); setError('');
    try {
      const result = await api.ordersSaveProductPhoto({ id: order.id, index, identity: product.photoIdentity, photo: remove ? null : photo!, source });
      if (result.error) throw new Error(result.error);
      if (alive.current && result.value) { onSaved(result.value); onClose(); }
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  return <dialog ref={ref} className="ord-dialog ord-native-dialog" aria-labelledby={titleId} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header className="ord-dialog-heading"><div><h2 id={titleId}>Product photo</h2><p>{product.name}</p></div><button className="ord-icon-button" disabled={busy} aria-label="Close product photo" onClick={onClose}><X size={18}/></button></header>
    <div className="ord-dialog-body">
      <ProductPhoto src={photo} name={product.name} className="ord-photo-preview"/>
      <p className="ord-subdued">Find an exact match using retailer information, the public product catalog and saved order messages.</p>
      <button className="ord-button" disabled={busy || !api} onClick={() => void findPhoto()}><Search size={15}/>{busy ? 'Finding photo…' : customLink ? 'Find linked photo' : 'Find automatically'}</button>
      <details className="ord-form-help"><summary>Choose a different image (optional)</summary>
      <label className="ord-form-label">Retailer product or image link<input className="ord-field" aria-label="Product photo link" type="url" value={link} disabled={busy} onChange={e => { setLink(e.target.value); setCustomLink(true); }} placeholder="https://www.target.com/p/…"/></label>
      <label className="ord-button ord-upload"><Upload size={15}/>Upload photo<input aria-label="Upload product photo" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={async e => {
        const file = e.target.files?.[0]; if (!file) return;
        setBusy(true); setError('');
        try { const value = await uploadedPhoto(file); if (alive.current) { setPhoto(value); setSource('Uploaded photo'); setMatchTitle(''); } }
        catch (error) { if (alive.current) setError((error as Error).message); }
        finally { if (alive.current) setBusy(false); }
      }}/></label></details>
      {matchTitle && <p className="ord-subdued">Found {matchTitle}. Confirm the item and pack size before saving.</p>}
      <p className="ord-subdued">Used for matching products in Orders, Most Ordered and shared results.</p>
      {error && <p className="ord-form-error" role="alert">{error}</p>}
    </div>
    <footer className="ord-dialog-footer">{product.photo && <button className="ord-button ord-footer-left" disabled={busy} onClick={() => void savePhoto(true)}>Remove photo</button>}<button className="ord-button" disabled={busy} onClick={onClose}>Cancel</button><button className="ord-button ord-primary" disabled={busy || !photo || !api} onClick={() => void savePhoto()}><ImagePlus size={15}/>Save photo</button></footer>
  </dialog>;
}
