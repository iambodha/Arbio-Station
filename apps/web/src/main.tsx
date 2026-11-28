import './clients/api/captureOnLoad';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/ark.css';
import App from './App';
import { initTheme } from './ui/theme';

initTheme();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
