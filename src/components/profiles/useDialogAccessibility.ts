import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

const openDialogStack: HTMLDivElement[] = [];

function focusDialogInitial(el: HTMLDivElement | null) {
  if (!el) return;
  const explicit = el.querySelector<HTMLElement>('[data-dialog-focus]');
  if (explicit) {
    explicit.focus();
    return;
  }
  const first = [...el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].find(
    node => node.getClientRects().length > 0
  );
  if (first) {
    first.focus();
    return;
  }
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus();
}

export function useDialogAccessibility(onClose: () => void, step?: number | string) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const current = ref.current;
    if (!current) return;
    const previous = document.activeElement as HTMLElement | null;
    openDialogStack.push(current);
    focusDialogInitial(current);

    const handle = (event: KeyboardEvent) => {
      if (openDialogStack[openDialogStack.length - 1] !== current) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key === 'Tab') {
        const controls = [...current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
          el => el.getClientRects().length > 0
        );
        if (!controls.length) {
          event.preventDefault();
          current.focus();
          return;
        }
        const first = controls[0];
        const last = controls[controls.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey && (active === first || !active || !controls.includes(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !active || !controls.includes(active))) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handle);
    return () => {
      document.removeEventListener('keydown', handle);
      const idx = openDialogStack.lastIndexOf(current);
      if (idx !== -1) openDialogStack.splice(idx, 1);
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    focusDialogInitial(ref.current);
  }, [step]);

  return ref;
}
