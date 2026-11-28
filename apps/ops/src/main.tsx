import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@arbio-station/ui/styles/ark.css';
import { initTheme } from '@arbio-station/ui';
import App from './App';

initTheme();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
