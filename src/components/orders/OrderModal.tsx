import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import './orders.css';
const button = 'ord-button';
export function OrderModal({ title, subtitle, onClose, children, footer, secondary, busy = false, closeLabel = 'Cancel', className = '', icon, hideCloseButton = false }: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  secondary?: React.ReactNode;
  busy?: boolean;
  closeLabel?: string;
  className?: string;
  icon?: React.ReactNode;
  hideCloseButton?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return createPortal(
    <div className="orders-modal ord-scrim" onKeyDown={event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!busy) onClose();
      }
      if (event.key !== 'Tab') return;
      const controls = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href]') ?? [])]
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
      <div className={'ord-dialog ' + className} ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="ord-dialog-heading">
          {icon && <span className="ord-dialog-heading-icon">{icon}</span>}
          <div><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
          <button className="ord-icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={17}/></button>
        </header>
        <div className="ord-dialog-body">{children}</div>
        <footer className="ord-dialog-footer">
          {secondary}
          {!hideCloseButton && <button className={button} disabled={busy} onClick={onClose}>{closeLabel}</button>}
          {footer}
        </footer>
      </div>
    </div>, document.body,
  );
}
