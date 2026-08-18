import { API_URL, AUTH_API_URL, NOTIFICATION_API_URL } from './config'
import { notifyAuthExpired, useAuthStore } from './stores/authStore'

/**
 * Reintento automático ante un 401 en CUALQUIER llamada a nuestra API.
 *
 * Por qué un interceptor global y no `authFetch`:
 * `authStore.authFetch` ya implementa refresh + reintento, pero no lo usa NADIE — las ~141
 * llamadas de datos (libraryStore, vistas, etc.) hacen `fetch(getApiUrl(...), { headers })`
 * directo. Envolver `window.fetch` una sola vez cubre todas sin tocar 141 call sites, que es
 * justo el tipo de cambio masivo sobre código ya probado que hay que evitar acá.
 *
 * El access token dura 15 minutos (JWT_EXPIRES_IN). Si el refresh proactivo de App.tsx no
 * llega a tiempo — pestaña en segundo plano, PWA de iOS con los timers congelados, o una
 * request que sale justo en el borde — la llamada devolvía 401 y ahí moría: la biblioteca
 * quedaba vacía sin ningún reintento.
 */

// Las bases de nuestra API. Una llamada a un tercero (dolarapi, storage firmado, etc.) no se
// toca: no lleva nuestro token y un 401 suyo no se arregla refrescando nuestra sesión.
const API_BASES = [API_URL, AUTH_API_URL, NOTIFICATION_API_URL].filter(Boolean)

const resolveUrl = (input: RequestInfo | URL): string => {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

const isOwnApiUrl = (url: string): boolean => {
  const absolute = (() => {
    try {
      return new URL(url, typeof window !== 'undefined' ? window.location.origin : undefined).toString()
    } catch {
      return url
    }
  })()
  return API_BASES.some((base) => {
    try {
      const absoluteBase = new URL(base, typeof window !== 'undefined' ? window.location.origin : undefined).toString()
      return absolute.startsWith(absoluteBase)
    } catch {
      return absolute.startsWith(base)
    }
  })
}

// El propio endpoint de refresh queda fuera: si /auth/refresh devuelve 401 significa que la
// sesión murió de verdad, y reintentarlo sería un bucle.
const isRefreshCall = (url: string): boolean => /\/auth\/refresh(\?|$)/.test(url)

/**
 * Rearma la request para el reintento con el token vigente.
 *
 * Las llamadas arman sus headers ANTES de disparar (`const headers = getHeaders()`), así que
 * tras refrescar hay que pisar el Bearer viejo o el reintento repetiría el token vencido.
 *
 * Ojo con el caso `fetch(new Request(url, { headers, ... }))` (audioCache): ahí los headers,
 * el método y el body viajan en el Request, NO en `init`. Reintentar solo con `init` perdería
 * todo eso — de ahí que se tome el Request como base cuando existe.
 */
const buildRetryInit = (input: RequestInfo | URL, init: RequestInit | undefined): RequestInit => {
  const sourceRequest = typeof input !== 'string' && !(input instanceof URL) ? input : null

  const headers = new Headers(
    (init?.headers as HeadersInit | undefined) || sourceRequest?.headers || {}
  )
  const token = useAuthStore.getState().token
  if (token) headers.set('Authorization', `Bearer ${token}`)

  return {
    method: init?.method || sourceRequest?.method,
    body: init?.body,
    mode: init?.mode || sourceRequest?.mode,
    credentials: init?.credentials || sourceRequest?.credentials,
    cache: init?.cache || sourceRequest?.cache,
    redirect: init?.redirect || sourceRequest?.redirect,
    referrer: init?.referrer || sourceRequest?.referrer,
    integrity: init?.integrity || sourceRequest?.integrity,
    signal: init?.signal || sourceRequest?.signal,
    headers,
  }
}

/**
 * Un body ya consumido no se puede reenviar. Si la request original traía body dentro de un
 * Request (no en `init`), el reintento lo perdería en silencio y mandaría un POST vacío:
 * en ese caso es más honesto devolver el 401 y dejar que el llamador falle.
 */
const canSafelyRetry = (input: RequestInfo | URL, init: RequestInit | undefined): boolean => {
  const sourceRequest = typeof input !== 'string' && !(input instanceof URL) ? input : null
  if (!sourceRequest) return true
  if (init?.body != null) return true
  return sourceRequest.method === 'GET' || sourceRequest.method === 'HEAD' || !sourceRequest.bodyUsed
}

/**
 * Último recurso: el refresh no pudo renovar (fallo pasajero de red, 5xx del auth, cookie
 * que no viajó). El 401 vuelve al llamador y varias pantallas imprimen `data.error` tal
 * cual — así llegaba "Token inválido o expirado" a la cara del usuario.
 *
 * Se reescribe SOLO el texto del error, conservando status y headers: la pantalla muestra un
 * mensaje neutro y reintentable en vez de uno que sugiere que hay que volver a loguearse.
 * El original queda en consola para diagnóstico.
 */
const neutralizeAuthErrorBody = async (res: Response, url: string): Promise<Response> => {
  const contentType = res.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) return res
  try {
    const original = await res.clone().json()
    const originalMessage = String(original?.error || '')
    if (!originalMessage) return res
    console.warn(`[auth-fetch] 401 tras refrescar url=${url} error="${originalMessage}"`)
    return new Response(
      JSON.stringify({ ...original, error: 'No se pudo cargar. Reintenta en unos segundos.' }),
      { status: res.status, statusText: res.statusText, headers: res.headers }
    )
  } catch {
    return res
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let installed = false

export function installAuthFetchInterceptor() {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return
  installed = true

  const originalFetch = window.fetch.bind(window)

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await originalFetch(input as any, init)
    if (res.status !== 401) return res

    const url = resolveUrl(input)
    if (!isOwnApiUrl(url) || isRefreshCall(url)) return res
    if (!useAuthStore.getState().isAuthenticated) return res
    if (!canSafelyRetry(input, init)) return res

    // refreshSession ya es single-flight: varias llamadas que fallan a la vez comparten
    // un único POST /auth/refresh.
    const tryRefresh = () =>
      useAuthStore
        .getState()
        .refreshSession()
        .catch(() => false)

    // Dos intentos, igual que confirmSessionExpiredWithRetry: en iOS el primer refresh al
    // volver de segundo plano suele salir antes de que la red esté lista.
    let refreshed = await tryRefresh()
    if (!refreshed) {
      await delay(2000)
      refreshed = await tryRefresh()
    }

    if (!refreshed) {
      // Sesión muerta CONFIRMADA. Antes esto no avisaba a nadie, a propósito: la idea era
      // que el interceptor recuperara y que decidir el cierre de sesión fuera potestad del
      // evento del socket. Pero eso dejaba un agujero: si el socket no está conectado en
      // ese momento (pestaña congelada, móvil dormido, red cortada, o socket.io agotó sus
      // reintentos), NADIE mostraba el modal. El usuario se quedaba en una app que
      // devolvía "No se pudo cargar" en cada pantalla hasta que refrescaba el navegador a
      // mano.
      //
      // Avisar aquí es seguro, y no contradice la resiliencia que motivó el diseño
      // original: `refreshSession` devuelve false SÓLO ante un 401/403 explícito del
      // servidor — un error de red o un 5xx devuelven true y conservan la sesión. Así que
      // llegar aquí significa que el servidor dijo dos veces, con 2 s de separación, que
      // esta sesión ya no vale. Es exactamente el mismo criterio que aplica
      // confirmSessionExpiredWithRetry antes de abrir el modal.
      //
      // `confirmed: true` le dice a App.tsx que no hace falta volver a comprobarlo: ya
      // están hechos los dos intentos, y repetirlos sólo retrasaría el modal otros 2 s.
      notifyAuthExpired('refresh_unauthorized', { confirmed: true })
      return neutralizeAuthErrorBody(res, url)
    }

    // Un Request se consume al usarse: para reintentar hay que partir de su URL, no del
    // objeto original.
    const retried = await originalFetch(url, buildRetryInit(input, init))
    return retried.status === 401 ? neutralizeAuthErrorBody(retried, url) : retried
  }
}
