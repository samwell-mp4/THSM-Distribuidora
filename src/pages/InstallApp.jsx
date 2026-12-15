import { useState, useEffect } from 'react'

function isStandaloneMode() {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator?.standalone === true
  )
}

function getPlatform() {
  if (typeof navigator === 'undefined') return 'other'
  const ua = navigator.userAgent || ''
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (isIos) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'desktop'
}

export default function InstallApp({ onVoltar, onIrAdmin }) {
  const [deferredPrompt, setDeferredPrompt] = useState(() => (typeof window !== 'undefined' ? window.__thsmDeferredInstallPrompt || null : null))
  const [installed, setInstalled] = useState(isStandaloneMode)
  const [installing, setInstalling] = useState(false)
  const platform = getPlatform()

  useEffect(() => {
    const syncPrompt = () => {
      if (window.__thsmDeferredInstallPrompt) {
        setDeferredPrompt(window.__thsmDeferredInstallPrompt)
      }
    }

    const onBeforeInstallPrompt = (e) => {
      e.preventDefault()
      window.__thsmDeferredInstallPrompt = e
      setDeferredPrompt(e)
    }

    const onAppInstalled = () => {
      window.__thsmDeferredInstallPrompt = null
      setDeferredPrompt(null)
      setInstalled(true)
    }

    syncPrompt()
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.addEventListener('appinstalled', onAppInstalled)
    window.addEventListener('thsm:install-prompt-ready', syncPrompt)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      window.removeEventListener('appinstalled', onAppInstalled)
      window.removeEventListener('thsm:install-prompt-ready', syncPrompt)
    }
  }, [])

  const handleInstall = async () => {
    const promptEvt = deferredPrompt || window.__thsmDeferredInstallPrompt
    if (!promptEvt) return
    setInstalling(true)
    try {
      promptEvt.prompt()
      const choice = await promptEvt.userChoice
      if (choice?.outcome === 'accepted') {
        setInstalled(true)
      }
    } catch {}
    window.__thsmDeferredInstallPrompt = null
    setDeferredPrompt(null)
    setInstalling(false)
  }

  return (
    <div
      style={{
        minHeight: '100dvh',
        background: 'linear-gradient(180deg, #0f172a 0%, #1e293b 100%)',
        color: '#f8fafc',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
        fontFamily: 'Inter, system-ui, sans-serif'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '420px',
          background: '#1e293b',
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: '20px',
          padding: '1.75rem 1.4rem',
          boxShadow: '0 20px 50px rgba(0,0,0,0.4)',
          textAlign: 'center'
        }}
      >
        <img
          src="/icon-192.png"
          alt="THSM Distribuidora"
          style={{
            width: '76px',
            height: '76px',
            borderRadius: '18px',
            background: '#fff',
            margin: '0 auto 1rem',
            display: 'block',
            boxShadow: '0 8px 24px rgba(0,0,0,0.3)'
          }}
        />

        <h1 style={{ fontSize: '1.35rem', fontWeight: 800, margin: '0 0 0.35rem' }}>
          App THSM Distribuidora
        </h1>
        <p style={{ fontSize: '0.86rem', color: '#94a3b8', margin: '0 0 1.35rem', lineHeight: 1.45 }}>
          Instale na tela inicial do celular para abrir em tela cheia, economizar dados móveis e acompanhar o consumo de internet separadamente.
        </p>

        {installed ? (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.14)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: '#6ee7b7',
              borderRadius: '12px',
              padding: '0.85rem 1rem',
              fontSize: '0.86rem',
              fontWeight: 600,
              marginBottom: '1.2rem'
            }}
          >
            <i className="fa-solid fa-circle-check" style={{ marginRight: '0.45rem' }}></i>
            App já está instalado neste aparelho!
          </div>
        ) : deferredPrompt ? (
          <button
            type="button"
            onClick={handleInstall}
            disabled={installing}
            style={{
              width: '100%',
              background: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '12px',
              padding: '0.9rem 1rem',
              fontSize: '0.95rem',
              fontWeight: 700,
              cursor: installing ? 'wait' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
              marginBottom: '1rem',
              boxShadow: '0 6px 18px rgba(37, 99, 235, 0.35)'
            }}
          >
            <i className="fa-solid fa-download"></i>
            {installing ? 'Instalando...' : 'Instalar App Agora'}
          </button>
        ) : (
          <div
            style={{
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: '14px',
              padding: '1rem',
              textAlign: 'left',
              marginBottom: '1.1rem'
            }}
          >
            {platform === 'ios' ? (
              <>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.6rem', color: '#e2e8f0' }}>
                  <i className="fa-brands fa-apple" style={{ marginRight: '0.45rem' }}></i>
                  Como instalar no iPhone / iPad (Safari):
                </div>
                <ol style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.82rem', color: '#cbd5e1', lineHeight: 1.65 }}>
                  <li>Abra esta página no <strong>Safari</strong>.</li>
                  <li>Toque no ícone <strong>Compartilhar</strong> <i className="fa-solid fa-arrow-up-from-bracket"></i> na barra inferior.</li>
                  <li>Role e toque em <strong>Adicionar à Tela de Início</strong>.</li>
                  <li>Toque em <strong>Adicionar</strong> no canto superior direito.</li>
                </ol>
              </>
            ) : (
              <>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.6rem', color: '#e2e8f0' }}>
                  <i className="fa-brands fa-android" style={{ marginRight: '0.45rem' }}></i>
                  Como instalar no Android (Chrome):
                </div>
                <ol style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.82rem', color: '#cbd5e1', lineHeight: 1.65 }}>
                  <li>Abra esta página no <strong>Google Chrome</strong>.</li>
                  <li>Toque no menu <strong>⋮</strong> (três pontinhos) no canto superior direito.</li>
                  <li>Toque em <strong>Instalar aplicativo</strong> ou <strong>Adicionar à tela inicial</strong>.</li>
                  <li>Confirme tocando em <strong>Instalar</strong>.</li>
                </ol>
              </>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.5rem' }}>
          <button
            type="button"
            onClick={onIrAdmin}
            style={{
              flex: 1,
              background: 'rgba(255,255,255,0.08)',
              color: '#f8fafc',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '10px',
              padding: '0.7rem 0.8rem',
              fontSize: '0.84rem',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            <i className="fa-solid fa-lock" style={{ marginRight: '0.4rem' }}></i>
            Ir para Admin
          </button>
          <button
            type="button"
            onClick={onVoltar}
            style={{
              flex: 1,
              background: 'transparent',
              color: '#94a3b8',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '10px',
              padding: '0.7rem 0.8rem',
              fontSize: '0.84rem',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            Catálogo
          </button>
        </div>
      </div>
    </div>
  )
}

