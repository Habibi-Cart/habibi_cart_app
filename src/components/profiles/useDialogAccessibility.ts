import { useEffect, useRef } from 'react';
export function useDialogAccessibility(onClose: () => void, step?: number | string) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[data-dialog-focus]')?.focus();
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      if (event.key === 'Tab') {
        const controls = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? [])].filter(el => el.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    ref.current?.addEventListener('keydown', handle);
    const current = ref.current;
    return () => { current?.removeEventListener('keydown', handle); previous?.focus(); };
  }, []);
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[data-dialog-focus]')?.focus(); }, [step]);
  return ref;
}
