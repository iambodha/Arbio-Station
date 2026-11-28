import './clients/api/captureOnLoad';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@arbio-station/ui/styles/ark.css';
import App from './App';
import { initTheme } from '@arbio-station/ui';

initTheme();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
