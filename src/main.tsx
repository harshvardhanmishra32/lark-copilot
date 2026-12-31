import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { OverlayWindow } from './views/OverlayWindow';

// Apply initial theme cleanly before first paint (CSP-safe, no inline script)
const prefersDark =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');

const params = new URLSearchParams(window.location.search);
const isOverlay = params.get('window') === 'overlay';

if (isOverlay) {
  document.documentElement.classList.add('overlay-html');
  document.body.classList.add('overlay-body');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isOverlay ? <OverlayWindow /> : <App />}</StrictMode>
);
