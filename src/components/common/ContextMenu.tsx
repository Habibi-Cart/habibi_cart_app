import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export type ContextMenuItem =
  | { label: string; icon?: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
  | { divider: true }
  | { heading: string };

interface MenuState { x: number; y: number; items: ContextMenuItem[] }

/** Right-click menu: `open(event, items)` shows it at the pointer, and `menu` must be rendered. */
export function useContextMenu(className = '') {
  const [state, setState] = useState<MenuState | null>(null);
  const open = useCallback((event: React.MouseEvent, items: ContextMenuItem[]) => {
    window.dispatchEvent(new Event('habibi-profile-menu'));
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.type === 'click' && event.detail === 0 ? event.currentTarget.getBoundingClientRect() : undefined;
    setState({ x: anchor?.left ?? event.clientX, y: anchor?.bottom ?? event.clientY, items });
  }, []);
  const close = useCallback(() => setState(null), []);
  useEffect(()=>{window.addEventListener('habibi-profile-menu',close);return()=>window.removeEventListener('habibi-profile-menu',close);},[close]);
  const menu = state ? <ContextMenu {...state} onClose={close} className={className} /> : null;
  return { open, close, menu };
}

function ContextMenu({ x, y, items, onClose, className }: MenuState & { onClose: () => void; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  // Keep the menu inside the window, flipping above or left of the pointer near an edge.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const left = x + box.width > window.innerWidth - 8 ? Math.max(8, x - box.width) : x;
    const top = y + box.height > window.innerHeight - 8 ? Math.max(8, y - box.height) : y;
    setPosition({ left, top });
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [x, y]);

  useEffect(() => {
    const dismiss = (event: Event) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', dismiss, true);
    window.addEventListener('contextmenu', dismiss, true);
    window.addEventListener('wheel', onClose, { passive: true });
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', dismiss, true);
      window.removeEventListener('contextmenu', dismiss, true);
      window.removeEventListener('wheel', onClose);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const moveFocus = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      onKeyDown={moveFocus}
      onContextMenu={event => event.preventDefault()}
      style={{ left: position.left, top: position.top }}
      className={'animate-in fixed z-[90] min-w-[200px] max-w-[280px] rounded-xl border border-slate-200 bg-white p-1 text-xs text-slate-700 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:shadow-black/40 ' + className}
    >
      {items.map((item, i) => {
        if ('divider' in item) return <div key={i} role="separator" className="my-1 h-px bg-slate-100 dark:bg-slate-800" />;
        if ('heading' in item) return <div key={i} className="truncate px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">{item.heading}</div>;
        const Icon = item.icon;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => { onClose(); item.onSelect(); }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left outline-none transition-colors disabled:opacity-40 ${item.danger ? 'text-rose-600 hover:bg-rose-50 focus:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 dark:focus:bg-rose-950/40' : 'hover:bg-slate-100 focus:bg-slate-100 dark:hover:bg-slate-800 dark:focus:bg-slate-800'}`}
          >
            {Icon ? <Icon className={`h-3.5 w-3.5 shrink-0 ${item.danger ? '' : 'text-slate-400 dark:text-slate-500'}`} /> : <span className="w-3.5" />}
            <span className="flex-1 truncate">{item.label}</span>
            {item.hint && <span className="shrink-0 text-[10px] text-slate-400 dark:text-slate-500">{item.hint}</span>}
          </button>
        );
      })}
    </div>,
    document.body
  );
}
