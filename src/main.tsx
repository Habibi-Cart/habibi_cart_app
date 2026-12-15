import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initializeAppSize } from './store/useAppAppearance';
import { hydrateDesktopLibraryStorage } from './store/durablePersist';

// Apply saved native sizing and hydrate any disk-backed profile library before mounting.
void Promise.all([initializeAppSize(), hydrateDesktopLibraryStorage()]).then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
