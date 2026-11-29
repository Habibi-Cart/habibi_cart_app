import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initializeAppSize } from './store/useAppAppearance';

// Apply saved native sizing before mounting the interface, including body portals.
void initializeAppSize().then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
