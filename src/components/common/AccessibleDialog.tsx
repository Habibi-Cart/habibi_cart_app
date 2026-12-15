import type { ReactNode } from 'react';
import { useDialogAccessibility } from '../profiles/useDialogAccessibility';

export function AccessibleDialog({ label, className, onClose, children }: {
  label: string; className: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useDialogAccessibility(onClose);
  return <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className={className}>{children}</div>;
}
