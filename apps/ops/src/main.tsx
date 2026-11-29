import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@arbio-station/ui/styles/ark.css';
import { initTheme } from '@arbio-station/ui';
import App from './App';
import { getLocale } from './i18n/i18n';

initTheme();
document.documentElement.lang = getLocale();
const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
