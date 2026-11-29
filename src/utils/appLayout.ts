let appliedFactor = 1;
let listening = false;
let nativeListening = false;
export interface AppViewport { width: number; height: number }
let nativeViewport: AppViewport | undefined;

export function isAppViewport(value: unknown): value is AppViewport {
  if (!value || typeof value !== 'object') return false;
  const size = value as AppViewport;
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

export function appLayoutBasis(width: number, height: number, factor: number, viewport?: AppViewport) {
  const physicalWidth = viewport?.width ?? Math.round(width * factor);
  return {
    width: physicalWidth <= 1120 ? 'narrow' : physicalWidth <= 1400 ? 'medium' : 'wide',
    short: (viewport?.height ?? Math.round(height * factor)) <= 810 ? 'true' : 'false',
  };
}

function syncAppLayout() {
  if (typeof document === 'undefined' || !Number.isFinite(window.innerWidth) || !Number.isFinite(window.innerHeight)) return;
  const layout = appLayoutBasis(window.innerWidth, window.innerHeight, appliedFactor, nativeViewport);
  const root = document.documentElement;
  if (root.dataset.appLayoutWidth !== layout.width) root.dataset.appLayoutWidth = layout.width;
  if (root.dataset.appLayoutShort !== layout.short) root.dataset.appLayoutShort = layout.short;
}

export function installAppLayoutBasis() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!listening) {
    window.addEventListener('resize', syncAppLayout);
    listening = true;
  }
  if (!nativeListening && window.desktopApp?.onAppViewportChanged) {
    window.desktopApp.onAppViewportChanged(viewport => {
      if (!isAppViewport(viewport)) return;
      nativeViewport = { width: viewport.width, height: viewport.height };
      syncAppLayout();
    });
    nativeListening = true;
  }
  syncAppLayout();
}

export function setAppLayoutFactor(factor: number, viewport?: AppViewport | null) {
  appliedFactor = factor;
  if (viewport === null) nativeViewport = undefined;
  else if (isAppViewport(viewport)) nativeViewport = { width: viewport.width, height: viewport.height };
  installAppLayoutBasis();
  // Native zoom can deliver its viewport resize just after the IPC acknowledgment.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncAppLayout);
}
