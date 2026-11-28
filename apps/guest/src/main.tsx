import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/ark.css';
import App from './App';
import { initTheme } from './ui/Shell';

initTheme();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
