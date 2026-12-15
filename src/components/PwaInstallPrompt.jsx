import { useState, useEffect } from 'react'

const DISMISS_KEY = 'thsm_pwa_prompt_dismissed_at'
const DISMISS_DAYS_MS = 7 * 24 * 60 * 60 * 1000

function isStandaloneMode() {
  if (typeof window === 'undefined') return true
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator?.standalone === true
  )
}

function isIosSafari() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/i.test(ua)
  return isIos && isSafari
}

export default function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null)
  const [showIosHint, setShowIosHint] = useState(false)
  const [dismissed, setDismissed] = useState(() => {
    try {
      const ts = Number(localStorage.getItem(DISMISS_KEY) || 0)
      return ts > 0 && Date.now() - ts < DISMISS_DAYS_MS
    } catch {
      return false
    }
  })

  useEffect(() => {
    if (isStandaloneMode() || dismissed) return

    if (isIosSafari()) {
      setShowIosHint(true)
      return
    }

    const onBeforeInstallPrompt = (e) => {
      e.preventDefault()
      setDeferredPrompt(e)
    }

    const onAppInstalled = () => {
      setDeferredPrompt(null)
      setDismissed(true)
    }

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.addEventListener('appinstalled', onAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [dismissed])

  if (dismissed || isStandaloneMode()) return null
  if (!deferredPrompt && !showIosHint) return null

  const handleDismiss = () => {
    setDismissed(true)
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch {}
  }

  const handleInstall = async () => {
    if (!deferredPrompt) return
    try {
      deferredPrompt.prompt()
      const choice = await deferredPrompt.userChoice
      if (choice?.outcome === 'accepted') {
        setDismissed(true)
      }
    } catch {}
    setDeferredPrompt(null)
  }

  return (
    <div
      style={{
        position: 'fixed',
        bottom: 'calc(14px + env(safe-area-inset-bottom, 0px))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        width: 'min(94vw, 420px)',
        background: '#0f172a',
        color: '#f8fafc',
        borderRadius: '14px',
        padding: '0.75rem 0.9rem',
        boxShadow: '0 10px 30px rgba(15, 23, 42, 0.35)',
        border: '1px solid rgba(255,255,255,0.12)',
        display: 'flex',
        alignItems: 'center',
        gap: '0.7rem',
        fontFamily: 'Inter, system-ui, sans-serif'
      }}
    >
      <img
        src="/icon-192.png"
        alt="THSM"
        style={{ width: '40px', height: '40px', borderRadius: '10px', flexShrink: 0, background: '#fff' }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '0.84rem', fontWeight: 700, lineHeight: 1.2 }}>
          Instalar App THSM
        </div>
        {showIosHint ? (
          <div style={{ fontSize: '0.73rem', color: '#cbd5e1', marginTop: '2px', lineHeight: 1.3 }}>
            Toque em <strong>Compartilhar</strong> <i className="fa-solid fa-arrow-up-from-bracket"></i> e depois em <strong>Adicionar à Tela de Início</strong>.
          </div>
        ) : (
          <div style={{ fontSize: '0.73rem', color: '#cbd5e1', marginTop: '2px', lineHeight: 1.3 }}>
            Acesso rápido na tela inicial e menos consumo de internet.
          </div>
        )}
      </div>
      {deferredPrompt && (
        <button
          type="button"
          onClick={handleInstall}
          style={{
            background: '#2563eb',
            color: '#fff',
            border: 'none',
            borderRadius: '8px',
            padding: '0.45rem 0.75rem',
            fontSize: '0.78rem',
            fontWeight: 700,
            cursor: 'pointer',
            flexShrink: 0
          }}
        >
          Instalar
        </button>
      )}
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Fechar"
        style={{
          background: 'transparent',
          color: '#94a3b8',
          border: 'none',
          cursor: 'pointer',
          padding: '4px',
          fontSize: '0.95rem',
          flexShrink: 0
        }}
      >
        <i className="fa-solid fa-xmark"></i>
      </button>
    </div>
  )
}

