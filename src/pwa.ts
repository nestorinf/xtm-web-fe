import { registerSW } from 'virtual:pwa-register'

const isIOS = () => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const iOSByUA = /iPad|iPhone|iPod/i.test(ua)
  const iPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return iOSByUA || iPadOSDesktopUA
}

// Bumped to force a ONE-TIME legacy cleanup on devices that may still carry the old
// "stuck" service worker, before we register the new auto-updating one. Bump again if
// we ever need to force another clean slate.
const IOS_PWA_RESET_KEY = 'xtreme-ios-pwa-reset-v3'

// Diagnostic snapshot, inspectable from a tethered Mac (Safari → Develop → iPhone):
// window.__XTM_SW_STATUS → { registered, controlling, error }
const swStatus: { registered: boolean; controlling: boolean; error: string } = {
  registered: false,
  controlling: false,
  error: '',
}
const publishSwStatus = () => {
  try {
    swStatus.controlling = !!navigator.serviceWorker.controller
    ;(window as unknown as { __XTM_SW_STATUS?: typeof swStatus }).__XTM_SW_STATUS = swStatus
    console.info('[pwa] sw status', { ...swStatus })
  } catch {}
}

const registerServiceWorker = () => {
  // registerType is 'prompt' (see vite.config.ts) specifically so a new SW never
  // force-reloads mid-session. NADA debe recargar la página por su cuenta: una
  // recarga automática (updateSW(true)) en el momento equivocado — datos cortos,
  // wifi recién caído, iOS standalone con navigator.onLine mintiendo — deja el
  // index.html/bundle a medio cargar => pantalla en blanco, y encima corta la
  // reproducción en curso. Regla dura: una reproducción NUNCA se detiene por la
  // red ni por una actualización.
  //
  // Con 'prompt' el SW nuevo simplemente queda "waiting" y toma el control solo
  // en el próximo arranque limpio de la app (cuando el navegador ya no tiene la
  // página vieja controlada — típicamente al reabrirla de cero). No hay reload
  // mid-sesión, no hay pantalla en blanco por red inestable, no se corta audio.
  // Por eso onNeedRefresh solo loguea: registrar un SW nuevo NO lo activa.
  // No guardamos el retorno de registerSW: nunca queremos invocar updateSW(true)
  // (activar el SW nuevo == reload forzado). Solo nos interesa el efecto de
  // registrar/refrescar el SW en segundo plano.
  registerSW({
    immediate: true,
    onNeedRefresh() {
      // Deliberadamente NO activamos el SW nuevo aquí: hacerlo forzaría un reload
      // que puede cortar la música / dejar pantalla en blanco. El SW queda en
      // espera y se aplica solo en el próximo arranque limpio de la app.
      console.info('[pwa] new version waiting, will apply on next clean launch')
    },
    onRegisteredSW(swUrl, registration) {
      swStatus.registered = true
      publishSwStatus()
      console.info('[pwa] sw registered', { swUrl, active: !!registration?.active })
    },
    onRegisterError(error) {
      swStatus.error = String(error?.message || error || 'unknown')
      publishSwStatus()
      console.error('PWA registration failed', error)
    },
  })
  try {
    navigator.serviceWorker.ready.then(publishSwStatus).catch(() => {})
    navigator.serviceWorker.addEventListener?.('controllerchange', publishSwStatus)
  } catch {}
}

// Escape hatch for the historical iOS bug where an old SW cached index.html and the
// PWA stayed stuck on a stale build: unregister every existing SW and drop the legacy
// cache buckets ONCE per device, then let the new (content-hashed, auto-updating) SW
// take over.
const cleanupLegacyIosSw = async () => {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map((registration) => registration.unregister()))
  } catch (error) {
    console.warn('iOS legacy SW unregister failed', error)
  }
  if (!('caches' in window)) return
  try {
    const cacheKeys = await caches.keys()
    const legacyKeys = cacheKeys.filter((key) =>
      key.includes('workbox') ||
      key.includes('search-cache') ||
      key.includes('audio-stream-network-only')
    )
    await Promise.all(legacyKeys.map((key) => caches.delete(key)))
  } catch (error) {
    console.warn('iOS legacy cache cleanup failed', error)
  }
}

export const setupPwa = () => {
  if (!('serviceWorker' in navigator)) return

  if (isIOS()) {
    let alreadyReset = false
    try {
      alreadyReset = typeof localStorage !== 'undefined' && localStorage.getItem(IOS_PWA_RESET_KEY) === '1'
    } catch {
      alreadyReset = false
    }

    // Cleanup already done on this device → just (re)register so the PWA can boot
    // offline. registerSW is idempotent.
    if (alreadyReset) {
      registerServiceWorker()
      return
    }

    // First launch after this version: wipe any old stuck SW + legacy caches, mark it
    // done, THEN register the new auto-updating SW so offline works from here on.
    void cleanupLegacyIosSw()
      .then(() => {
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem(IOS_PWA_RESET_KEY, '1')
        } catch {}
      })
      .finally(() => {
        registerServiceWorker()
      })
    return
  }

  registerServiceWorker()
}
