import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import PwaInstallPrompt from './components/PwaInstallPrompt.jsx'

// Register Service Worker for Android / iOS PWA installability and offline asset caching
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('[PWA] Service Worker registration failed:', err)
    })
  })
}

// Vite preload error handler: automatically reloads the page when a deploy updates chunk hashes
window.addEventListener('vite:preloadError', (event) => {
  if (event?.preventDefault) event.preventDefault()
  console.warn('[Vite] Preload error detected, reloading page to fetch latest bundle...', event)
  try {
    sessionStorage.removeItem('thsm_last_chunk_reload')
    sessionStorage.removeItem('thsm_chunk_reload_lock')
  } catch {}
  window.location.reload()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      <PwaInstallPrompt />
    </ErrorBoundary>
  </StrictMode>,
)
