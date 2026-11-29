import { useLayoutEffect, useRef } from 'react';
import { useEmailView } from './emailViewPreferences';

/** Ignore browser scroll resets while the mounted email workspace is hidden in another tab. */
export function useEmailScroll(key: string, active: boolean, ready: boolean, layoutKey = '') {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = useRef(false), restoring = useRef(false);
  enabled.current = active && ready;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active || !ready) return;
    const top = useEmailView.getState().preferences.positions[key] ?? 0;
    restoring.current = true;
    element.scrollTop = top;
    const frame = requestAnimationFrame(() => {
      element.scrollTop = top;
      restoring.current = false;
    });
    return () => { cancelAnimationFrame(frame); restoring.current = false; };
  }, [key, active, ready, layoutKey]);
  return { ref, onScroll: () => {
    if (enabled.current && !restoring.current && ref.current) useEmailView.getState().rememberScroll(key, ref.current.scrollTop);
  } };
}
