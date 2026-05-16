import { registerSW } from 'virtual:pwa-register'

const isIOS = () => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const iOSByUA = /iPad|iPhone|iPod/i.test(ua)
  const iPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return iOSByUA || iPadOSDesktopUA
}

const IOS_PWA_RESET_KEY = 'xtreme-ios-pwa-reset-v2'

const cleanupLegacyIosSw = async (clearLegacyCaches: boolean) => {
  const registrations = await navigator.serviceWorker.getRegistrations()
  await Promise.all(registrations.map((registration) => registration.unregister()))

  if (!clearLegacyCaches || !('caches' in window)) return
  const cacheKeys = await caches.keys()
  const legacyKeys = cacheKeys.filter((key) =>
    key.includes('workbox') ||
    key.includes('search-cache') ||
    key.includes('audio-stream-network-only')
  )
  await Promise.all(legacyKeys.map((key) => caches.delete(key)))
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
    cleanupLegacyIosSw(!alreadyReset)
      .then(() => {
        try {
          if (typeof localStorage === 'undefined') return
          localStorage.setItem(IOS_PWA_RESET_KEY, '1')
        } catch {}
      })
      .then(() => {
        if (alreadyReset || typeof window === 'undefined' || typeof sessionStorage === 'undefined') return
        const isStandalone = !!((navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia?.('(display-mode: standalone)').matches)
        if (!isStandalone) return
        try {
          if (sessionStorage.getItem(IOS_PWA_RESET_KEY) === '1') return
          sessionStorage.setItem(IOS_PWA_RESET_KEY, '1')
          window.location.reload()
        } catch {}
      })
      .catch((error) => {
        console.warn('PWA unregister on iOS failed', error)
      })
    return
  }

  registerSW({
    immediate: true,
    onRegisterError(error) {
      console.error('PWA registration failed', error)
    },
  })
}
