import '@arbio-station/ui/styles/ark.css';
import { initTheme } from '@arbio-station/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initAuth } from './auth/session';
import { captureToken } from './auth/token';
import './screens/settings/a11y';

// Before the router reads the URL: take the guest token out of the link (#t=…) and keep it for this tab.
initAuth(captureToken());
initTheme();

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
