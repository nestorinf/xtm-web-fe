// @vitest-environment jsdom
//
// `playerStore.ts` crea dos elementos <audio> al importarse, así que necesita DOM. El resto
// de la suite corre en `node` (más rápido); este archivo pide jsdom para sí solo.
//
// Lo que se protege acá es el CICLO DE VIDA DE LOS OBJECT URL, que causó un corte en seco
// con archivos locales (ver bitácora 2026-08-03): revocar un `blob:` que el elemento todavía
// tiene asignado no falla al instante — la pista sigue sonando con lo que tiene bufferizado y
// muere 15-20 s después, cuando necesita leer más. Es un fallo silencioso, imposible de ver
// en un `tsc` y difícil de reproducir a mano, así que merece test.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Track } from './libraryStore'

// ── Mocks ────────────────────────────────────────────────────────────────────────────
// Solo se simula `audioCache`: es la frontera que decide si una pista resuelve a blob local
// o a stream de red, que es exactamente la variable del bug. El resto de `playerStore` corre
// de verdad.
const cachedUrlByTrackId = new Map<string, string>()
// Para simular el comportamiento REAL de `URL.createObjectURL`: un valor distinto en cada
// llamada aunque el blob sea el mismo. Es la propiedad que hacía inútil comparar el URL
// viejo con el entrante.
const dynamicCachedUrl = new Map<string, () => string>()

vi.mock('../audioCache', () => ({
  getTrackStreamUrl: (track: Track) => {
    if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return track.url
    if (track.url.startsWith('local://')) return track.url
    return `https://api.test/stream?url=${encodeURIComponent(track.url)}`
  },
  // Devuelve un object URL SOLO para las pistas registradas como locales/cacheadas.
  // `dynamicCachedUrl` tiene prioridad: genera uno nuevo por llamada, como el navegador.
  getCachedTrackObjectUrl: async (track: Track) => {
    const dynamic = dynamicCachedUrl.get(String(track.id))
    if (dynamic) return dynamic()
    return cachedUrlByTrackId.get(String(track.id)) || null
  },
  cacheTrackInBackground: async () => {},
  fetchTrackObjectUrlForPlayback: async (track: Track) => `blob:fetched-${track.id}`,
  isTrackTemporarilyBlocked: () => false,
  markTrackTemporarilyBlocked: () => {},
  // Réplica del real: solo las URLs de dj-sold llevan token, el resto pasa intacto.
  // Async como el real (pide el token a la red) y con token fijo para que las aserciones
  // sobre el `src` sigan siendo deterministas.
  withStreamAuth: async (url: string) =>
    url.includes('/stream/dj-sold') ? `${url}${url.includes('?') ? '&' : '?'}token=test-token` : url,
  invalidateDjStreamToken: () => {},
}))

vi.mock('../playerDiagnostics', () => ({ plog: () => {} }))
vi.mock('../crashSentinel', () => ({ markSentinelTrack: () => {} }))
vi.mock('../config', () => ({ getApiUrl: (p: string) => `https://api.test${p}` }))
vi.mock('./authStore', () => ({
  useAuthStore: { getState: () => ({ token: null, user: null }) },
}))
vi.mock('../utils/bpmStore', () => ({
  getEffectiveTrackBpm: () => null,
  setStoredTrackBpm: () => {},
  withStoredTrackBpm: (t: Track) => t,
}))

const makeTrack = (id: string, url: string): Track =>
  ({ id, url, title: `Track ${id}`, durationRaw: '3:00', channel: '', thumbnail: '' }) as Track

describe('playerStore — ciclo de vida de los object URL', () => {
  let revoked: string[] = []
  let createdCounter = 0

  beforeEach(() => {
    revoked = []
    createdCounter = 0
    cachedUrlByTrackId.clear()
    dynamicCachedUrl.clear()
    // jsdom no implementa estas dos; se instrumentan para poder observar el bug.
    URL.createObjectURL = ((): string => `blob:made-${++createdCounter}`) as typeof URL.createObjectURL
    URL.revokeObjectURL = ((url: string) => { revoked.push(url) }) as typeof URL.revokeObjectURL
    // `play()` no existe en jsdom: sin esto cada asignación de src rechaza.
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      writable: true,
      value: vi.fn(() => Promise.resolve()),
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'load', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('nunca se revoca un object URL mientras un elemento lo tiene asignado', async () => {
    // EL BUG (bitácora 2026-08-03): las funciones de asignación revocaban el object URL
    // anterior ANTES de poner el nuevo `src`. Si el URL entrante resultaba ser el mismo que
    // ya estaba (misma pista, mismo blob de IndexedDB), el elemento quedaba apuntando a una
    // referencia muerta. No falla al instante: la pista sigue con lo que tiene bufferizado y
    // se corta 15-20 s después, al necesitar leer más.
    //
    // La invariante se comprueba EN EL MOMENTO de revocar, interceptando
    // `URL.revokeObjectURL`: ningún elemento puede tener ese URL como `src` justo entonces.
    // Verificarlo después no sirve — el `src` ya cambió y el rastro se pierde.
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const violations: string[] = []
    URL.revokeObjectURL = ((url: string) => {
      revoked.push(url)
      if (audioA.src === url) violations.push(`A tenía ${url}`)
      if (audioB.src === url) violations.push(`B tenía ${url}`)
    }) as typeof URL.revokeObjectURL

    // Secuencia del device: YouTube → local → YouTube. La pista local fuerza la ruta de
    // blob y deja `activeObjectUrl` poblado, que es lo que destapó el fallo.
    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const local = makeTrack('local-1', 'local://abc123')
    const yt2 = makeTrack('yt-2', 'https://youtube.com/watch?v=bbb')
    cachedUrlByTrackId.set('local-1', 'blob:local-abc123')
    const queue = [yt1, local, yt2]

    for (const track of queue) {
      usePlayerStore.getState().play(track, queue)
      await new Promise((r) => setTimeout(r, 40))
    }

    // Y la misma pista local dos veces seguidas: el caso donde el URL entrante es idéntico
    // al vigente, que es el más fácil de romper.
    usePlayerStore.getState().play(local, queue)
    await new Promise((r) => setTimeout(r, 40))

    expect(violations).toEqual([])
  })

  it('tampoco se revoca en uso por la ruta de iOS standalone', async () => {
    // `assignObjectUrlSource` es una función distinta con el mismo defecto, y solo se usa en
    // el camino de iOS standalone (PWA instalada) — justo donde vive el problema reportado.
    // Sin este test, la mutación de esa función pasaba desapercibida (comprobado).
    //
    // Se simula el entorno: userAgent de iPhone + `navigator.standalone`.
    const originalUA = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    })
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true })

    try {
      const { usePlayerStore, audioA, audioB } = await import('./playerStore')

      const violations: string[] = []
      URL.revokeObjectURL = ((url: string) => {
        revoked.push(url)
        if (audioA.src === url) violations.push(`A tenía ${url}`)
        if (audioB.src === url) violations.push(`B tenía ${url}`)
      }) as typeof URL.revokeObjectURL

      const local = makeTrack('local-ios', 'local://ios999')
      cachedUrlByTrackId.set('local-ios', 'blob:local-ios999')

      // Dos veces la misma pista: el URL entrante es idéntico al vigente.
      usePlayerStore.getState().play(local, [local])
      await new Promise((r) => setTimeout(r, 40))
      usePlayerStore.getState().play(local, [local, makeTrack('x', 'https://youtube.com/watch?v=x')])
      await new Promise((r) => setTimeout(r, 40))

      expect(violations).toEqual([])
    } finally {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => originalUA })
      Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => undefined })
    }
  })

  it('el prefetch tras un cambio de pista no revoca el blob que sigue sonando', async () => {
    // ESTE es el caso reportado en device: orden YouTube → local → YouTube, y el corte llega
    // JUSTO al terminar los segundos del crossfade.
    //
    // La causa no estaba en el prefetch previo al borde, sino en el POSTERIOR:
    // `finalizeSwitch` llama a `triggerPrefetch`, que prepara el elemento pasivo — y ese
    // elemento es el que acaba de salir, el de la pista local. `assignAudioSource` revocaba
    // su object URL mientras el elemento seguía apuntando a él.
    //
    // El mock devuelve un object URL NUEVO en cada llamada, igual que `URL.createObjectURL`
    // real. Eso es lo que hacía inútil la primera versión del arreglo: comparar el URL viejo
    // con el entrante siempre daba "distintos", así que la revocación se ejecutaba igual.
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const violations: string[] = []
    URL.revokeObjectURL = ((url: string) => {
      revoked.push(url)
      if (audioA.src === url || audioA.currentSrc === url) violations.push(`A tenía ${url}`)
      if (audioB.src === url || audioB.currentSrc === url) violations.push(`B tenía ${url}`)
    }) as typeof URL.revokeObjectURL

    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const local = makeTrack('local-1', 'local://abc123')
    const yt2 = makeTrack('yt-2', 'https://youtube.com/watch?v=bbb')
    const queue = [yt1, local, yt2]
    // Cada consulta devuelve un object URL distinto, como el navegador real.
    let counter = 0
    cachedUrlByTrackId.set('local-1', '')
    dynamicCachedUrl.set('local-1', () => `blob:local-abc123-${++counter}`)

    // Arranca EN la pista local, para que sea la saliente del cambio siguiente.
    usePlayerStore.getState().play(local, queue)
    await new Promise((r) => setTimeout(r, 60))

    // `next()` recorre el mismo camino que el final de un crossfade: cambia de pista y
    // dispara el prefetch sobre el elemento que queda libre.
    usePlayerStore.getState().next()
    await new Promise((r) => setTimeout(r, 80))

    expect(violations).toEqual([])
  })

  it('una pista local NO deja un src `local://` sin resolver', async () => {
    // `getTrackStreamUrl` devuelve `local://<id>` tal cual cuando no reconoce el esquema, y
    // ningún navegador sabe reproducirlo → MEDIA_ERR_SRC_NOT_SUPPORTED y corte en seco.
    // Si el blob no está, hay que fallar explícitamente en vez de asignar una fuente imposible.
    const { usePlayerStore, audioA } = await import('./playerStore')

    const orphan = makeTrack('local-orphan', 'local://missing999')
    // A propósito NO se registra en `cachedUrlByTrackId`: simula el blob perdido.

    usePlayerStore.getState().play(orphan, [orphan])
    // Se le da margen para que la cadena asíncrona termine.
    await new Promise((r) => setTimeout(r, 50))

    expect(audioA.src).not.toContain('local://')
  })

  it('un stream de red no genera object URL nuevo', async () => {
    // Contraste con el caso local: por eso el bug NO aparecía con dos pistas de YouTube
    // seguidas — sin blob, no hay object URL en juego.
    //
    // `playerStore` es un módulo con estado que persiste entre tests, así que no se puede
    // afirmar `revoked === []` (un test anterior pudo dejar un blob asignado, y revocarlo
    // aquí es CORRECTO). Lo que se comprueba es que esta ruta no CREA object URL.
    const { usePlayerStore, audioA } = await import('./playerStore')

    // `createdCounter` se reinicia en beforeEach, así que aquí parte de 0.
    const createdBefore = createdCounter
    expect(createdBefore).toBe(0)
    const remote = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    usePlayerStore.getState().play(remote, [remote])
    await vi.waitFor(() => expect(audioA.src).toContain('api.test/stream'))

    expect(createdCounter).toBe(createdBefore)
    // Y el src vigente nunca queda revocado.
    expect(revoked).not.toContain(audioA.src)
  })
})

describe('playerStore — la cola no retrocede tras un cruce', () => {
  beforeEach(() => {
    cachedUrlByTrackId.clear()
    dynamicCachedUrl.clear()
    URL.createObjectURL = (() => 'blob:x') as typeof URL.createObjectURL
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL
    for (const method of ['play', 'load', 'pause'] as const) {
      Object.defineProperty(HTMLMediaElement.prototype, method, {
        configurable: true,
        writable: true,
        value: method === 'play' ? vi.fn(() => Promise.resolve()) : vi.fn(),
      })
    }
  })

  it('un `ended` de la pista que YA salió no avanza la cola', async () => {
    // EL BUCLE reportado en device (orden YouTube → local → YouTube): la pista local
    // terminaba antes de lo previsto —`durationRaw` mal calculado— y su `ended` llegaba
    // DESPUÉS de que el cruce ya hubiera movido `queueIndex` a la siguiente.
    //
    // `advanceFromTrackEnd` avanzaba otra vez sobre un índice ya avanzado: con 3 pistas,
    // índice 2 + 1 = 3 % 3 = 0 → la cola volvía al principio y la local sonaba de nuevo en
    // vez de continuar.
    //
    // El guard compara la pista CARGADA en el elemento con la pista actual del store.
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const local = makeTrack('local-1', 'local://abc123')
    const yt2 = makeTrack('yt-2', 'https://youtube.com/watch?v=bbb')
    cachedUrlByTrackId.set('local-1', 'blob:local-abc123')
    const queue = [yt1, local, yt2]

    // Suena la local (índice 1).
    usePlayerStore.getState().play(local, queue)
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('local-1'))
    expect(usePlayerStore.getState().queueIndex).toBe(1)

    // Avanza a yt-2 como lo haría el final de un cruce.
    usePlayerStore.getState().next()
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('yt-2'))
    const indexAfterAdvance = usePlayerStore.getState().queueIndex
    expect(indexAfterAdvance).toBe(2)

    // Ahora llega el `ended` TARDÍO del elemento que llevaba la local. No debe mover nada:
    // sin el guard, la cola saltaría a 3 % 3 = 0 y volvería a la primera pista.
    const staleElement = usePlayerStore.getState().activeEngine === 'A' ? audioB : audioA
    staleElement.dispatchEvent(new Event('ended'))
    await new Promise((r) => setTimeout(r, 30))

    expect(usePlayerStore.getState().queueIndex).toBe(indexAfterAdvance)
    expect(usePlayerStore.getState().currentTrack?.id).toBe('yt-2')
  })
})

describe('getTrackEffectiveEndSec — de aquí depende que el crossfade entre', () => {
  const track = (durationRaw: string): Track =>
    ({ id: 't', url: 'https://x/y', title: 't', durationRaw, channel: '', thumbnail: '' }) as Track

  it('una medida INFLADA nunca empuja el final más allá del catálogo', async () => {
    // LA REGRESIÓN: la primera versión usaba `Math.abs(medida - catálogo) > 2`, así que una
    // medida inflada ganaba. Los streams de `/api/stream` reportan duración inestable (ya
    // documentado en `getValidatedDurationSec`, que descarta desvíos de ±35%), y con un
    // `effectiveEnd` enorme `remaining` nunca baja del umbral del cruce:
    // **el crossfade dejaba de entrar**.
    const { getTrackEffectiveEndSec } = await import('./playerStore')
    const t = track('3:00') // 180 s

    expect(getTrackEffectiveEndSec(t, 900, 0)).toBe(180)
    expect(getTrackEffectiveEndSec(t, Infinity, 0)).toBe(180)
    expect(getTrackEffectiveEndSec(t, 180.4, 0)).toBe(180)
  })

  it('una pista LOCAL que se acaba ANTES sí corrige el final', async () => {
    // El caso real del device: `durationRaw` 3:00 pero el elemento se agota a los 94.16 s
    // (MP3 de bitrate variable, `readAudioDurationRaw` estimó mal). Sin esto el cruce se
    // programa hacia un final que no llega y la pista muere en seco.
    //
    // El 4º argumento (`isLocalSource`) es lo que habilita la corrección: la pista está
    // entera en disco, así que su `duration` es definitiva.
    const { getTrackEffectiveEndSec } = await import('./playerStore')
    expect(getTrackEffectiveEndSec(track('3:00'), 94.16, 0, true)).toBe(94.16)
  })

  it('un STREAM que reporta menos NO corrige — playlists de solo YouTube', async () => {
    // EL BUG: con una playlist 100% YouTube, la pista entrante arranca a mitad del cruce y
    // en ese instante su `audio.duration` es una medida PARCIAL (el stream aún descarga).
    // Más corta que el catálogo pero por encima del 45%, así que pasaba los dos guards, se
    // tomaba como final real y la canción se daba por terminada enseguida: se oían justo
    // los segundos del crossfade y cortaba en seco.
    //
    // Un stream no tiene duración fiable hasta terminar de descargar — ya está documentado
    // en `getValidatedDurationSec`, que descarta desvíos de ±35%.
    //
    // Verificación por mutación: quitar el guard `isLocalSource` devuelve 94.16 y rompe.
    const { getTrackEffectiveEndSec } = await import('./playerStore')
    expect(getTrackEffectiveEndSec(track('3:00'), 94.16, 0, false)).toBe(180)
    // Y por defecto (sin declarar la fuente) tampoco se confía.
    expect(getTrackEffectiveEndSec(track('3:00'), 94.16, 0)).toBe(180)
  })

  it('una medida absurdamente corta se descarta aunque sea local', async () => {
    // Metadata basura no debe recortar la pista: por debajo del 45% del catálogo se ignora.
    const { getTrackEffectiveEndSec } = await import('./playerStore')
    expect(getTrackEffectiveEndSec(track('3:00'), 30, 0, true)).toBe(180)
    expect(getTrackEffectiveEndSec(track('3:00'), 10, 0, true)).toBe(180)
  })
})

describe('incomingDominatesOnInterruption — quién se queda al romperse un cruce', () => {
  // EL BUG (log del device, orden local → YouTube): la pista local terminaba a mitad de un
  // cruce hacia una de YouTube. `settleCrossfadeOnInterruption` promovía la de YouTube
  // (correcto), pero `stopMix` corría ANTES de adoptarla como activa y —leyendo el
  // `activeEngine` viejo— la trataba como PASIVA y la pausaba:
  //   xfade:promoted-on-interruption {engine:"A"}
  //   el:pause {engine:"A", currentTime:20.16}   ← la de YouTube, recién promovida, muerta
  //
  // El fix adopta el entrante antes de `stopMix`. Esta función pura es el criterio de "el
  // entrante domina" que gobierna esa adopción; testearla aquí protege la decisión sin
  // depender de un cruce vivo ni de WebAudio real (que jsdom no reproduce).

  it('el entrante se queda si ya cargó su fuente y su ganancia alcanzó a la saliente', async () => {
    const { incomingDominatesOnInterruption } = await import('./playerStore')
    // El caso del device: el cruce pasó el punto medio, el entrante en 1, el saliente en 0.
    expect(
      incomingDominatesOnInterruption({ incomingHasLoadedSource: true, incomingGain: 1, outgoingGain: 0 }),
    ).toBe(true)
  })

  it('empate de ganancias cuenta como que el entrante ya se impuso', async () => {
    // `>=`, no `>`: en el punto medio exacto el entrante ya sonó tanto como el saliente y es
    // la que va a continuar. Verificación por mutación: cambiar a `>` rompe este caso.
    const { incomingDominatesOnInterruption } = await import('./playerStore')
    expect(
      incomingDominatesOnInterruption({ incomingHasLoadedSource: true, incomingGain: 0.5, outgoingGain: 0.5 }),
    ).toBe(true)
  })

  it('NO se queda si el cruce apenas arrancó y el saliente aún domina', async () => {
    // Interrupción temprana: lo que el usuario oía era el SALIENTE. Debe seguir él, no la
    // pista nueva a medio cargar. Esto es lo que mantiene igual el comportamiento previo.
    const { incomingDominatesOnInterruption } = await import('./playerStore')
    expect(
      incomingDominatesOnInterruption({ incomingHasLoadedSource: true, incomingGain: 0.2, outgoingGain: 0.8 }),
    ).toBe(false)
  })

  it('NO se queda si el entrante no tiene fuente cargada, por más ganancia que reporte', async () => {
    // Sin fuente con datos no hay nada que continuar: adoptarlo dejaría un elemento vacío
    // como activo. Verificación por mutación: quitar el `incomingHasLoadedSource` del AND
    // hace que este caso pase a `true` y rompe.
    const { incomingDominatesOnInterruption } = await import('./playerStore')
    expect(
      incomingDominatesOnInterruption({ incomingHasLoadedSource: false, incomingGain: 1, outgoingGain: 0 }),
    ).toBe(false)
  })
})

describe('Bluetooth + crossfade: grafo PEREZOSO, sin sacrificar ninguno', () => {
  // EL CONFLICTO: `createMediaElementSource` captura la salida del elemento hacia el
  // `AudioContext` de forma PERMANENTE (una sola vez por elemento, y desconectar el nodo no
  // devuelve el audio a la ruta nativa: lo silencia). En iOS el contexto se queda con el
  // dispositivo que tenía AL CREARSE, así que conectar Bluetooth después dejaba el audio mal
  // enrutado o mudo.
  //
  // LA SOLUCIÓN: no montar el grafo al arrancar el módulo, sino en el PRIMER CRUCE. Para
  // entonces la reproducción está activa y —en iOS— la app en primer plano, o sea que el
  // usuario ya conectó su Bluetooth y el contexto se crea sobre el dispositivo correcto. Si
  // la salida cambia después, se detecta y se reconstruye.
  //
  // Así se conservan LAS DOS cosas: crossfade con fundido y enrutado correcto, en iOS y
  // Android. Estos tests fijan las reglas puras que lo sostienen.

  it('`crossOrigin` se omite en fuentes autenticadas por COOKIE', async () => {
    // `anonymous` NO envía cookies: ponerlo en una pista de DJ (`/stream/dj-sold`) hace que
    // no cargue. Sonar sin fundido es correcto; no sonar, no.
    //
    // Se replica la regla de `applyCrossOriginForSource` (no exportada: vive en el módulo
    // junto a los elementos, que ya están instanciados por otros describes).
    const needsCors = (src: string) =>
      !src.startsWith('blob:') &&
      !src.includes('/stream/dj-sold') &&
      !(src.includes('/api/mixer/') && (src.includes('/rendered-stream') || src.includes('/preview/')))

    expect(needsCors('https://api.test/api/bk/stream/dj-sold?key=abc')).toBe(false)
    expect(needsCors('blob:https://app/abc-123')).toBe(false)
    expect(needsCors('https://api.test/api/mixer/1/rendered-stream')).toBe(false)
    // Un stream normal SÍ lo necesita, o el grafo recibiría silencio por seguridad.
    expect(needsCors('https://api.test/api/bk/stream?url=youtube')).toBe(true)
  })

  it('el crossfade sigue permitido antes de que exista el grafo', async () => {
    // Con grafo perezoso, `webAudioReady` es false hasta el primer cruce. Si `canRunCrossfade`
    // lo exigiera, ese primer cruce nunca arrancaría — y el grafo no llegaría a crearse nunca.
    // Es una dependencia circular que dejaría el fundido muerto en iOS para siempre.
    const canRunCrossfade = (
      canElementVolumeFade: boolean,
      webAudioReady: boolean,
      graphAllowed: boolean,
      reroutedDirect: boolean,
    ) => canElementVolumeFade || webAudioReady || (graphAllowed && !reroutedDirect)

    // iOS antes del primer cruce: no hay fade por elemento ni grafo aún, pero está permitido.
    expect(canRunCrossfade(false, false, true, false)).toBe(true)
    // Tras un re-enrutado directo ya no hay rampas posibles: corte limpio, honesto.
    expect(canRunCrossfade(false, false, true, true)).toBe(false)
    // Escritorio: `element.volume` funciona, no hace falta grafo.
    expect(canRunCrossfade(true, false, true, false)).toBe(true)
    // Con el grafo desactivado por el usuario (`xtm_disable_webaudio`) en iOS: corte limpio.
    expect(canRunCrossfade(false, false, false, false)).toBe(false)
  })

  it('un cambio de `sampleRate` delata que la salida cambió', async () => {
    // Safari reengancha el `AudioContext` a la nueva salida y suele cambiar su `sampleRate`
    // (típico al conectar Bluetooth, que trabaja a otra frecuencia). iOS no expone un evento
    // de cambio de ruta, así que esta es la señal disponible.
    const changed = (previous: number | null, current: number) =>
      previous !== null && previous !== current

    expect(changed(48000, 44100)).toBe(true)   // altavoz → Bluetooth
    expect(changed(44100, 48000)).toBe(true)   // Bluetooth → altavoz
    expect(changed(48000, 48000)).toBe(false)  // sin cambios
    expect(changed(null, 48000)).toBe(false)   // primera lectura: solo se registra
  })
})

describe('shouldRestartSameTrack — darle play a lo pausado debe CONTINUAR', () => {
  // EL BUG (log 11:51:34): tras la nota de voz le das al play y la canción salta al
  // principio en vez de seguir. El camino de `play()` sobre la pista ya cargada mandaba
  // `currentTime = 0` SIEMPRE:
  //   11:51:31 silence-check {"peak":231,"elapsed":30.06}   ← sonaba bien en el segundo 30
  //   11:51:34 el:emptied  {"currentTime":0}                ← reasignación → vaciado
  //   11:51:34 el:playing  {"currentTime":0}                ← reinicia desde CERO
  //
  // Reiniciar es correcto cuando el usuario pulsa una pista TERMINADA; no cuando está
  // pausada a mitad y lo que espera es continuar.

  it('CONTINÚA una pista pausada a mitad — el caso de la nota de voz', async () => {
    // Verificación por mutación: devolver siempre `true` (el comportamiento anterior) rompe
    // este caso y revive el salto al principio.
    const { shouldRestartSameTrack } = await import('./playerStore')
    expect(
      shouldRestartSameTrack({ hasEnded: false, positionSec: 28.88, clipStartSec: 0 }),
    ).toBe(false)
  })

  it('reinicia una pista que ya TERMINÓ', async () => {
    // Pulsar una pista acabada sí significa "vuelve a empezar".
    const { shouldRestartSameTrack } = await import('./playerStore')
    expect(
      shouldRestartSameTrack({ hasEnded: true, positionSec: 180, clipStartSec: 0 }),
    ).toBe(true)
  })

  it('reinicia si está prácticamente en el arranque', async () => {
    // No hay nada que continuar: reiniciar y continuar son lo mismo.
    const { shouldRestartSameTrack } = await import('./playerStore')
    expect(shouldRestartSameTrack({ hasEnded: false, positionSec: 0, clipStartSec: 0 })).toBe(true)
    expect(shouldRestartSameTrack({ hasEnded: false, positionSec: 0.1, clipStartSec: 0 })).toBe(true)
  })

  it('respeta el inicio del clip en pistas recortadas', async () => {
    // Con `clipStartSec: 30`, estar en 30.1 es "al principio"; en 45 es a mitad.
    const { shouldRestartSameTrack } = await import('./playerStore')
    expect(shouldRestartSameTrack({ hasEnded: false, positionSec: 30.1, clipStartSec: 30 })).toBe(true)
    expect(shouldRestartSameTrack({ hasEnded: false, positionSec: 45, clipStartSec: 30 })).toBe(false)
  })
})

describe('resolveAudibilityAction — el estado audible es el único estado estable', () => {
  // EL CAMBIO DE CRITERIO: la sesión acumuló una familia de bugs con el mismo final
  // —contador avanzando, cero sonido— por caminos distintos (ganancia dejada en 0, contexto
  // suspendido/interrumpido, cruce cancelado a medias). Parchear cada camino garantiza que
  // siempre habrá otro; y DETECTAR el silencio es imposible desde JS (el analizador mide
  // antes del destino, probado en device con peak:221 y silencio real).
  //
  // En su lugar, el watchdog de 1 s aplica este invariante: fuera de un cruce, el motor
  // activo que reproduce DEBE ser audible. Cualquier desvío se corrige en ≤1 s, venga de
  // donde venga — incluidos los bugs que aún no hemos escrito.

  const sano = {
    isTransitionActive: false,
    hasGraph: true,
    activeGain: 1,
    contextState: 'running',
  }

  it('ganancia muda en el motor activo → fix-gains', async () => {
    // La clase entera de "alguien me dejó en cero" (stop-phantom, promoción a medias, cruce
    // cancelado). Verificación por mutación: devolver 'none' aquí revive el silencio.
    const { resolveAudibilityAction } = await import('./playerStore')
    expect(resolveAudibilityAction({ ...sano, activeGain: 0 })).toBe('fix-gains')
    expect(resolveAudibilityAction({ ...sano, activeGain: 0.0001 })).toBe('fix-gains')
  })

  it('contexto suspendido o `interrupted` → resume-context, y va PRIMERO', async () => {
    // Con el contexto parado, el silencio es total aunque las ganancias estén perfectas: el
    // audio de los elementos capturados pasa por él sí o sí. `interrupted` es el estado no
    // estándar de WebKit cuando otra app roba la sesión — el caso reportado.
    const { resolveAudibilityAction } = await import('./playerStore')
    expect(resolveAudibilityAction({ ...sano, contextState: 'suspended' })).toBe('resume-context')
    expect(resolveAudibilityAction({ ...sano, contextState: 'interrupted' })).toBe('resume-context')
    // Prioridad: contexto parado + ganancia muda → primero el contexto (sin él, subir la
    // ganancia no suena).
    expect(
      resolveAudibilityAction({ ...sano, contextState: 'interrupted', activeGain: 0 }),
    ).toBe('resume-context')
  })

  it('durante un cruce NO se toca nada — las rampas son dueñas de las ganancias', async () => {
    // Al arrancar un overlap la entrante está legítimamente en 0. Corregirla aquí pisaría la
    // rampa y rompería todos los fundidos. Por mutación: quitar este guard rompe este caso.
    const { resolveAudibilityAction } = await import('./playerStore')
    expect(
      resolveAudibilityAction({ ...sano, isTransitionActive: true, activeGain: 0 }),
    ).toBe('none')
  })

  it('sin grafo no hay nada que corregir — la ruta nativa se gobierna sola', async () => {
    const { resolveAudibilityAction } = await import('./playerStore')
    expect(
      resolveAudibilityAction({ ...sano, hasGraph: false, activeGain: 0, contextState: null }),
    ).toBe('none')
  })

  it('estado sano → none: el invariante no molesta cuando todo va bien', async () => {
    // Y no pelea con el volumen del usuario: una ganancia baja pero audible (0.3) se respeta.
    const { resolveAudibilityAction } = await import('./playerStore')
    expect(resolveAudibilityAction(sano)).toBe('none')
    expect(resolveAudibilityAction({ ...sano, activeGain: 0.3 })).toBe('none')
  })
})

describe('resolveStalePassiveCrossfade — abortar no es salida en background', () => {
  // EL DEADLOCK (log 21:46:11–22): 44 `xfade:abort-stale-order` seguidos, cada 250 ms, hasta
  // que la pista se acabó y cayó en `xfade:bg-fallback-next`. Ningún crossfade.
  //
  //   loaded:   "local_1786325046024_acakkq::local://..."   ← el pasivo tiene un MP3 local
  //   expected: "DJ EXE, CACAU CHUU - QUE LOUCURA"          ← la cola espera la pista DJ
  //   background: true                                      ← en TODAS las líneas
  //
  // El guard abortaba y confiaba en que `triggerPrefetch` recargaría el pasivo. Pero en
  // background eso es IMPOSIBLE: `prepareTrackOnPassive` hace `load()`, que le roba la media
  // session al que suena. El pasivo se quedaba igual y el tick repetía el aborto sin fin.
  //
  // Salida: lo cargado ya está listo y suena. Si sigue en la cola, se cruza a ello y
  // `finalizeSwitch` corrige el índice por identidad.

  it('en BACKGROUND cruza a lo que el pasivo ya tiene cargado', async () => {
    // El caso del device. Verificación por mutación: devolver siempre 'abort' revive el bucle.
    const { resolveStalePassiveCrossfade } = await import('./playerStore')
    expect(
      resolveStalePassiveCrossfade({ loadedIndexInQueue: 3, canReloadPassive: false }),
    ).toBe('use-loaded')
  })

  it('en FOREGROUND recarga la pista correcta', async () => {
    // Ahí sí se puede corregir de verdad, así que se prefiere respetar el orden exacto.
    const { resolveStalePassiveCrossfade } = await import('./playerStore')
    expect(
      resolveStalePassiveCrossfade({ loadedIndexInQueue: 3, canReloadPassive: true }),
    ).toBe('reload')
  })

  it('aborta si la pista cargada YA NO está en la cola', async () => {
    // Reproducirla sería resucitar algo que el usuario quitó. Único caso en que abortar es
    // correcto: se deja que la canción termine y avance por la vía normal.
    const { resolveStalePassiveCrossfade } = await import('./playerStore')
    expect(
      resolveStalePassiveCrossfade({ loadedIndexInQueue: -1, canReloadPassive: false }),
    ).toBe('abort')
  })

  it('la primera posición de la cola es válida (índice 0, no falsy)', async () => {
    // Trampa clásica: `if (loadedIndexInQueue)` trataría el 0 como "no encontrado".
    const { resolveStalePassiveCrossfade } = await import('./playerStore')
    expect(
      resolveStalePassiveCrossfade({ loadedIndexInQueue: 0, canReloadPassive: false }),
    ).toBe('use-loaded')
  })
})

describe('shouldProgressFollowIncoming — la barra debe ir con lo que se oye', () => {
  // EL PROBLEMA REPORTADO: "la barra del reproductor no va acorde con los segundos una vez
  // terminado el crossfade entre cada canción", con la app abierta y con el móvil bloqueado.
  //
  // `handleTimeUpdate` salía con `if (activeEngine !== engine) return`, y durante el cruce
  // `activeEngine` apunta al SALIENTE. Así que la barra avanzaba con la canción vieja todo el
  // crossfade y al cerrarse `finalizeSwitch` la corregía de golpe.
  //
  // Con 10 s de cruce sobre una pista de 180 s: la barra recorre 170→180 mientras la nueva ya
  // lleva 10 s sonando, y entonces salta a 10. Un desfase de los segundos del crossfade.

  const midCrossfade = {
    isCrossfading: true,
    incomingGain: 0.8,
    outgoingGain: 0.4,
    incomingIsPlaying: true,
  }

  it('pasado el punto medio, manda el ENTRANTE', async () => {
    // Verificación por mutación: devolver siempre `false` (el comportamiento anterior) deja
    // la barra con el saliente y revive el salto.
    const { shouldProgressFollowIncoming } = await import('./playerStore')
    expect(shouldProgressFollowIncoming(midCrossfade)).toBe(true)
  })

  it('al principio del cruce sigue mandando el SALIENTE', async () => {
    // Lo que se oye todavía es la canción vieja: la barra debe seguir con ella. Cambiar
    // antes de tiempo produciría el salto en la dirección contraria.
    const { shouldProgressFollowIncoming } = await import('./playerStore')
    expect(
      shouldProgressFollowIncoming({ ...midCrossfade, incomingGain: 0.2, outgoingGain: 0.9 }),
    ).toBe(false)
  })

  it('fuera de un cruce nunca manda el entrante', async () => {
    // Reproducción normal: el motor activo es el único que existe. Este guard evita que un
    // pasivo precargado (que iOS puede reanudar solo) escriba la barra.
    const { shouldProgressFollowIncoming } = await import('./playerStore')
    expect(shouldProgressFollowIncoming({ ...midCrossfade, isCrossfading: false })).toBe(false)
  })

  it('un entrante que no suena no puede dictar la barra', async () => {
    // Está preparado pero pausado: su `currentTime` no representa nada audible.
    const { shouldProgressFollowIncoming } = await import('./playerStore')
    expect(shouldProgressFollowIncoming({ ...midCrossfade, incomingIsPlaying: false })).toBe(false)
  })

  it('el punto medio exacto ya cuenta para el entrante', async () => {
    // Mismo criterio (`>=`) que `settleCrossfadeOnInterruption`: en el empate el entrante ya
    // se impuso tanto como el saliente, y es el que va a continuar.
    const { shouldProgressFollowIncoming } = await import('./playerStore')
    expect(
      shouldProgressFollowIncoming({ ...midCrossfade, incomingGain: 0.5, outgoingGain: 0.5 }),
    ).toBe(true)
  })
})

describe('isMixStateStale — no confundir un cruce preparándose con basura', () => {
  // REGRESIÓN INTRODUCIDA POR EL GRAFO PEREZOSO (log 20:28, orden
  // YouTube → local → YouTube → DJ → local → YouTube, en offline):
  //
  //   20:28:03.152 webaudio:lazy-init {"hadContext":true}
  //   20:28:03.403 xfade:stale-state-cleared {"hadMixStartPromise":true,...}
  //   20:28:03.403 webaudio:lazy-init ...        ← y así 12 veces, cada 250 ms
  //   20:28:13.441 xfade:bg-fallback-next {"reason":"no-crossfade-started"}
  //
  // `startMix` es SÍNCRONA. Al montar el grafo ahí con `void`, seguía adelante dejando
  // `mixStartPromise`/`isCrossfadePending` puestos; el tick siguiente reentraba, veía el
  // motor sin transicionar, lo tomaba por basura y abortaba el cruce a medias. En bucle,
  // sin un solo `xfade:start`, hasta que la pista terminó.
  //
  // Doble arreglo: el grafo se monta en el PREWARM (asíncrono y antes del borde), y el
  // auto-desatasco respeta una preparación reciente.

  it('un estado ocupado RECIENTE es una preparación en curso, no basura', async () => {
    // El caso de la regresión. Verificación por mutación: devolver siempre `true` (el
    // comportamiento anterior) revive el bucle.
    const { isMixStateStale } = await import('./playerStore')
    expect(isMixStateStale({ isTransitioning: false, msSinceTouched: 250 })).toBe(false)
    expect(isMixStateStale({ isTransitioning: false, msSinceTouched: 3000 })).toBe(false)
  })

  it('un estado ocupado ANTIGUO sí es basura y debe limpiarse', async () => {
    // El propósito original del auto-desatasco, que hay que conservar: si un cruce anterior
    // no cerró bien, sin esta limpieza TODOS los bordes siguientes se rechazan en silencio.
    const { isMixStateStale } = await import('./playerStore')
    expect(isMixStateStale({ isTransitioning: false, msSinceTouched: 10000 })).toBe(true)
  })

  it('con el motor transicionando nunca es basura, por antiguo que sea', async () => {
    // Un cruce largo (30 s) sigue siendo legítimo pasado el margen: lo que manda es que el
    // motor esté vivo.
    const { isMixStateStale } = await import('./playerStore')
    expect(isMixStateStale({ isTransitioning: true, msSinceTouched: 30000 })).toBe(false)
  })
})

describe('shouldWatchdogRecoverStall — el watchdog no puede quedarse mirando', () => {
  // EL BUG (log 11:44): tras una nota de voz, la reproducción queda CLAVADA. El elemento
  // dice `playing`, el grafo entrega señal (`peak: 209` medido), pero `currentTime` no
  // avanza — tres eventos seguidos sobre el mismo 15.4 — y el contador se queda parado.
  //
  // El watchdog SÍ lo detectaba, pero salía con `if (!allowAggressiveRecovery) return`, y
  // como `allowAggressiveRecovery = !isIOSDevice()`, en iPhone nunca recuperaba: miraba el
  // stall cada segundo sin hacer nada. Solo se arreglaba reiniciando la app.

  const stallReal = {
    stalledTicks: 3,
    isHidden: false,
    isPaused: false,
    withinStartupGrace: false,
  }

  it('recupera un stall confirmado en foreground — incluido iOS', async () => {
    // Verificación por mutación: reintroducir el `return` para iOS rompe este caso.
    const { shouldWatchdogRecoverStall } = await import('./playerStore')
    expect(shouldWatchdogRecoverStall(stallReal)).toBe(true)
  })

  it('NO recupera con la app oculta — ahí sí se rompe la sesión de audio de iOS', async () => {
    // El motivo por el que la recuperación estaba desactivada. Se conserva, pero acotado a
    // background en vez de a todo iOS.
    const { shouldWatchdogRecoverStall } = await import('./playerStore')
    expect(shouldWatchdogRecoverStall({ ...stallReal, isHidden: true })).toBe(false)
  })

  it('NO recupera un elemento pausado — no es un stall', async () => {
    const { shouldWatchdogRecoverStall } = await import('./playerStore')
    expect(shouldWatchdogRecoverStall({ ...stallReal, isPaused: true })).toBe(false)
  })

  it('NO recupera durante el arranque lento de un stream', async () => {
    // ffmpeg/yt-dlp todavía transcodificando: recargar cancelaría el GET en vuelo y
    // reiniciaría la espera, empeorando lo que pretende arreglar.
    const { shouldWatchdogRecoverStall } = await import('./playerStore')
    expect(shouldWatchdogRecoverStall({ ...stallReal, withinStartupGrace: true })).toBe(false)
  })

  it('exige 3 ticks: un bache de 1-2 s no es un stall', async () => {
    const { shouldWatchdogRecoverStall } = await import('./playerStore')
    expect(shouldWatchdogRecoverStall({ ...stallReal, stalledTicks: 1 })).toBe(false)
    expect(shouldWatchdogRecoverStall({ ...stallReal, stalledTicks: 2 })).toBe(false)
  })
})

describe('shouldResumeOnForeground — reanudar tras una nota de voz', () => {
  // EL BUG REPORTADO: escuchas una nota de voz, vuelves a la app y queda EN SILENCIO con el
  // botón en "reproducir".
  //
  // `maybeRecoverOnForeground` exigía `state.isPlaying` para reanudar, y esa condición es
  // imposible justo cuando hace falta:
  //   1. iOS pausa nuestro elemento por la nota de voz
  //   2. el listener de `pause` ejecuta `set({ isPlaying: false })`
  //   3. al volver: `if (!state.isPlaying) return` → no se reanuda nada
  //
  // La guarda protegía algo legítimo (no revivir lo que el usuario pausó a propósito), así
  // que el fix no es quitarla sino distinguir QUIÉN pausó.

  const base = {
    isPlaying: false,
    hasTrack: true,
    isElementPaused: true,
    msSinceUserPause: Number.POSITIVE_INFINITY,
    wasPlayingWhenHidden: true,
  }

  it('reanuda tras una interrupción del sistema aunque `isPlaying` sea false', async () => {
    // El caso exacto del reporte. Verificación por mutación: exigir `isPlaying` (el
    // comportamiento anterior) devuelve false y revive el bug.
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(shouldResumeOnForeground(base)).toBe(true)
  })

  it('NO reanuda lo que el USUARIO acaba de pausar', async () => {
    // La razón por la que la guarda existía. Sin esto, darle a pausa y cambiar de app haría
    // que la música volviera sola al regresar.
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(
      shouldResumeOnForeground({ ...base, msSinceUserPause: 300, wasPlayingWhenHidden: false }),
    ).toBe(false)
  })

  it('NO reanuda si el usuario ya estaba en pausa al irse', async () => {
    // No sonaba al ocultarse y no hay intención de reproducir: quedarse en pausa es correcto.
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(shouldResumeOnForeground({ ...base, wasPlayingWhenHidden: false })).toBe(false)
  })

  it('NO toca nada si el audio ya está sonando', async () => {
    // Evita micro-pausas en el resume de iOS.
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(shouldResumeOnForeground({ ...base, isElementPaused: false })).toBe(false)
  })

  it('reanuda si el store se cree reproduciendo pero el elemento está parado', async () => {
    // Desajuste clásico: el store dice que suena y el elemento está pausado.
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(
      shouldResumeOnForeground({ ...base, isPlaying: true, wasPlayingWhenHidden: false }),
    ).toBe(true)
  })

  it('NO hace nada sin pista cargada', async () => {
    const { shouldResumeOnForeground } = await import('./playerStore')
    expect(shouldResumeOnForeground({ ...base, hasTrack: false })).toBe(false)
  })
})

describe('needsSourceReloadToRecover — no tirar el buffer de un elemento sano', () => {
  // EL BUG REPORTADO: sales de la app, ves un vídeo, vuelves — y el audio "se queda pegado":
  // un trocito repitiéndose en bucle que se recupera solo a los pocos segundos.
  //
  // Causa: al volver, `recoverActivePlayback` veía el elemento pausado (iOS lo pausó por el
  // vídeo) y hacía `pause() → load() → currentTime = X → play()`. Ese `load()` DESCARTA el
  // buffer y vuelve a pedir el archivo desde cero; el `play()` inmediato corre sobre un
  // elemento sin datos, así que reproduce lo poco que va llegando y reintenta — el bucle.
  // Se "arregla solo" en cuanto la red rellena el buffer, que es justo lo observado.
  //
  // El elemento no estaba averiado, solo pausado: bastaba con `play()`.

  it('NO recarga un elemento pausado con datos intactos — el caso del vídeo', async () => {
    // HAVE_ENOUGH_DATA, sin error, red inactiva porque ya terminó de descargar (NETWORK_IDLE).
    // Verificación por mutación: devolver siempre `true` rompe este caso y revive el bucle.
    const { needsSourceReloadToRecover } = await import('./playerStore')
    expect(
      needsSourceReloadToRecover({ readyState: 4, hasError: false, networkState: 1 }),
    ).toBe(false)
  })

  it('recarga si el elemento reporta un error de medio', async () => {
    const { needsSourceReloadToRecover } = await import('./playerStore')
    expect(
      needsSourceReloadToRecover({ readyState: 4, hasError: true, networkState: 1 }),
    ).toBe(true)
  })

  it('recarga si no hay datos con los que continuar', async () => {
    // HAVE_NOTHING / HAVE_METADATA: no hay nada que reanudar, el `load()` es correcto.
    const { needsSourceReloadToRecover } = await import('./playerStore')
    expect(
      needsSourceReloadToRecover({ readyState: 0, hasError: false, networkState: 1 }),
    ).toBe(true)
    expect(
      needsSourceReloadToRecover({ readyState: 1, hasError: false, networkState: 1 }),
    ).toBe(true)
  })

  it('recarga si el elemento se quedó sin fuente', async () => {
    // NETWORK_EMPTY (0) y NETWORK_NO_SOURCE (3).
    const { needsSourceReloadToRecover } = await import('./playerStore')
    expect(
      needsSourceReloadToRecover({ readyState: 4, hasError: false, networkState: 0 }),
    ).toBe(true)
    expect(
      needsSourceReloadToRecover({ readyState: 4, hasError: false, networkState: 3 }),
    ).toBe(true)
  })

  it('HAVE_CURRENT_DATA es suficiente para reanudar sin recargar', async () => {
    // La frontera exacta. Por mutación: subir el umbral a 3 rompe este caso.
    const { needsSourceReloadToRecover } = await import('./playerStore')
    expect(
      needsSourceReloadToRecover({ readyState: 2, hasError: false, networkState: 2 }),
    ).toBe(false)
  })
})

describe('isAudioFrozenInBackground — no destruir el grafo por una pausa legítima', () => {
  // EL BUG REPORTADO: abres Instagram / una nota de voz / un vídeo, vuelves, le das play y
  // no se oye NADA; solo se cura cerrando la app y reabriéndola.
  //
  // La causa no era un grafo mudo (el detector de señal lo descartó en device: `peak: 234`
  // de 255, grafo perfectamente sano). Era esta heurística DESTRUYENDO el grafo sola:
  //
  //   23:53:30 el:pause + ios:audio-interrupted            ← iOS pausa al irse a otra app
  //   23:54:31 visibility hidden:false                      ← vuelve 61 s después
  //   23:54:31 webaudio:disabled {audio-frozen-in-background}
  //   23:54:31 webaudio:rerouted-direct                     ← IRREVERSIBLE
  //
  // Miraba solo "estuvo oculta mucho + el tiempo no avanzó", sin ver que el elemento estaba
  // PAUSADO — claro que no avanzó, nadie reproducía. Tras `rerouted-direct` los gains quedan
  // fuera de la señal y en iOS `element.volume` se ignora: app muda hasta reiniciar.

  it('NO repara si el elemento está PAUSADO — es el caso de "me fui a Instagram"', async () => {
    // El escenario exacto del log. Verificación por mutación: quitar el guard de `isPaused`
    // hace que este caso devuelva `true` y se destruya el grafo.
    const { isAudioFrozenInBackground } = await import('./playerStore')
    expect(
      isAudioFrozenInBackground({
        hiddenMs: 61845, advancedSec: 0, isPaused: true, hadKnownInterruption: true,
      }),
    ).toBe(false)
  })

  it('NO repara si hubo una interrupción reconocida — la atiende su propia recuperación', async () => {
    // Aunque el elemento no figure pausado: una llamada o Siri explican el parón, y
    // `recoverFromInterruptionIfNeeded` mide la señal real antes de tocar nada.
    const { isAudioFrozenInBackground } = await import('./playerStore')
    expect(
      isAudioFrozenInBackground({
        hiddenMs: 60000, advancedSec: 0, isPaused: false, hadKnownInterruption: true,
      }),
    ).toBe(false)
  })

  it('SÍ repara el congelamiento real: reproduciendo, oculta mucho y sin avanzar', async () => {
    // La avería que la heurística existe para atacar: el elemento dice que reproduce, no
    // hubo interrupción, y aun así el tiempo se quedó clavado.
    const { isAudioFrozenInBackground } = await import('./playerStore')
    expect(
      isAudioFrozenInBackground({
        hiddenMs: 60000, advancedSec: 0, isPaused: false, hadKnownInterruption: false,
      }),
    ).toBe(true)
  })

  it('NO repara si el audio avanzó con normalidad en background', async () => {
    const { isAudioFrozenInBackground } = await import('./playerStore')
    expect(
      isAudioFrozenInBackground({
        hiddenMs: 60000, advancedSec: 58, isPaused: false, hadKnownInterruption: false,
      }),
    ).toBe(false)
  })

  it('NO repara si la app estuvo oculta poco tiempo', async () => {
    const { isAudioFrozenInBackground } = await import('./playerStore')
    expect(
      isAudioFrozenInBackground({
        hiddenMs: 5000, advancedSec: 0, isPaused: false, hadKnownInterruption: false,
      }),
    ).toBe(false)
  })
})

describe('isGraphSilentDespitePlaying — "el contador avanza pero no se oye nada"', () => {
  // EL BUG REPORTADO: abres Instagram / una nota de voz / un vídeo, la app pausa bien; al
  // volver y darle play, SILENCIO — y solo se cura cerrando la app y reabriéndola.
  //
  // Causa: iOS devuelve el `AudioContext` en `running` pero con los `MediaElementSourceNode`
  // desconectados del hardware. La recuperación ya existía (`disableWebAudioGraph`, que
  // reconecta los sources directo al destino), pero solo se disparaba con el contexto FUERA
  // de `running` — así que en este caso no corría nunca. Ahora se mide la señal real.
  //
  // La reparación es IRREVERSIBLE (cuesta el crossfade por software), así que estos casos
  // definen la frontera: solo se repara con evidencia, nunca por sospecha.

  // Base: avería real confirmada — lleva sonando un rato y acumula lecturas mudas.
  const averiaReal = {
    isPlaying: true,
    timeAdvanced: true,
    activeGain: 1,
    signalPeak: 0,
    playbackElapsedSec: 30,
    consecutiveSilentReads: 3,
  }

  it('detecta la avería: reproduce, avanza, ganancia audible y CERO señal sostenido', async () => {
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(isGraphSilentDespitePlaying(averiaReal)).toBe(true)
  })

  it('un silencio que empieza PRONTO acaba reparándose, no se abandona', async () => {
    // EL AGUJERO (log 22:15:44 y 22:15:46): dos `peak: 0` con `advanced: 0.5` —contador
    // corriendo, cero sonido, el síntoma exacto reportado— y el detector NO reparó.
    //
    // El guard de arranque (`elapsed < 6s`) descartaba la lectura ANTES de contarla, así que
    // `consecutiveSilentReads` no despegaba; y la vigilancia solo se reprogramaba si esa
    // racha era > 0. Resultado: si el silencio empezaba pronto, el detector dejaba de mirar
    // y el mudo se volvía permanente.
    //
    // Aquí se comprueba que, pasado el margen de arranque, una racha sostenida SÍ repara.
    // (La reprogramación en sí vive en `scheduleSilentGraphCheck`, que depende de timers y
    // WebAudio reales; lo testeable en puro es que la regla no bloquee el caso.)
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    // A los 6.8 s con 4 lecturas mudas: es un mudo real y debe repararse.
    expect(
      isGraphSilentDespitePlaying({
        ...averiaReal,
        playbackElapsedSec: 6.8,
        consecutiveSilentReads: 4,
      }),
    ).toBe(true)
    // A los 4.63 s (el caso real que se recuperó solo) todavía NO: el margen se respeta.
    expect(
      isGraphSilentDespitePlaying({
        ...averiaReal,
        playbackElapsedSec: 4.63,
        consecutiveSilentReads: 2,
      }),
    ).toBe(false)
  })

  it('NO repara una pista RECIÉN ARRANCADA — el bug que dejaba la app muda', async () => {
    // EL FALLO EN DEVICE (log 10:50:39): el detector midió 1.7 s después de
    // `el:playing {currentTime: 0}`, leyó `peak: 0` porque el audio aún no había empezado a
    // salir, y destruyó el grafo:
    //   webaudio:silence-check {"silent":true,"peak":0,"gain":1,"advanced":0.502}
    //   webaudio:silent-graph-detected → webaudio:disabled → webaudio:rerouted-direct
    //
    // `rerouted-direct` es IRREVERSIBLE: la app quedaba muda el resto de la sesión, en
    // cualquier playlist, hasta cerrarla y reabrirla. Ese era el síntoma reportado.
    //
    // Verificación por mutación: quitar el guard de `playbackElapsedSec` revive el bug.
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(
      isGraphSilentDespitePlaying({ ...averiaReal, playbackElapsedSec: 1.7 }),
    ).toBe(false)
  })

  it('NO repara con una sola lectura muda — exige racha', async () => {
    // Un bache puntual (rebuffer, silencio real de la canción) no es una avería. La
    // reparación es irreversible, así que hace falta evidencia sostenida.
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(
      isGraphSilentDespitePlaying({ ...averiaReal, consecutiveSilentReads: 1 }),
    ).toBe(false)
  })

  it('NO repara si hay señal — el grafo está sano', async () => {
    // Verificación por mutación: devolver siempre `true` rompe este caso, que es el que
    // impide destruir el crossfade de un usuario que se está escuchando su música.
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(isGraphSilentDespitePlaying({ ...averiaReal, signalPeak: 120 })).toBe(false)
  })

  it('NO repara si la ganancia está a 0 — el silencio es legítimo', async () => {
    // Un fade en curso, o el elemento ocioso: no hay avería que arreglar. Sin este guard,
    // cualquier crossfade dispararía la reparación destructiva a mitad de rampa.
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(isGraphSilentDespitePlaying({ ...averiaReal, activeGain: 0 })).toBe(false)
  })

  it('NO repara si el tiempo no avanza — eso es un stall, no mudez', async () => {
    // Buffering o stall los atiende el watchdog, que sabe recargar. Confundirlos con mudez
    // destruiría el grafo por un problema de red.
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(isGraphSilentDespitePlaying({ ...averiaReal, timeAdvanced: false })).toBe(false)
  })

  it('NO repara si el elemento está pausado', async () => {
    const { isGraphSilentDespitePlaying } = await import('./playerStore')
    expect(
      isGraphSilentDespitePlaying({ ...averiaReal, isPlaying: false, timeAdvanced: false }),
    ).toBe(false)
  })
})

describe('buildPromotedStateOnInterruption — la promoción debe dejar la reproducción VIVA', () => {
  // EL BUG (log del device 17:14): al romperse un cruce por el final prematuro de la pista
  // local, se promovía la entrante y el audio seguía sonando... pero el store quedaba con
  // `isPlaying: false`. Los listeners de `pause` corren ANTES que
  // `handleInterruptionDuringMix` y, como el elemento pausado era el activo, apagan la
  // bandera. La promoción no la revertía.
  //
  // Consecuencia: `handleTimeUpdate` no vuelve a arrancar un cruce (exige `state.isPlaying`)
  // y el watchdog no recupera → al terminar la pista promovida la música se DETIENE. En el
  // log: tras `xfade:promoted-on-interruption` no aparece nada más durante 3 minutos, hasta
  // que el usuario desbloquea el teléfono.

  const track = (id: string): Track =>
    ({ id, url: `https://x/${id}`, title: id, durationRaw: '3:00', channel: '', thumbnail: '' }) as Track

  it('deja `isPlaying` en true — sin esto la reproducción muere al acabar la pista', async () => {
    // Verificación por mutación: poner `isPlaying: false` (o quitar el campo) rompe este test.
    const { buildPromotedStateOnInterruption } = await import('./playerStore')
    const state = buildPromotedStateOnInterruption({
      promoted: 'A',
      nextIdx: 2,
      nextTrack: track('yt-2'),
    })
    expect(state.isPlaying).toBe(true)
  })

  it('promueve el motor y la pista entrante, y limpia el buffering', async () => {
    const { buildPromotedStateOnInterruption } = await import('./playerStore')
    const nextTrack = track('dj-1')
    const state = buildPromotedStateOnInterruption({ promoted: 'B', nextIdx: 3, nextTrack })

    expect(state.activeEngine).toBe('B')
    expect(state.queueIndex).toBe(3)
    expect(state.currentTrack).toBe(nextTrack)
    // El spinner no debe quedarse colgado: la pista ya está sonando.
    expect(state.isBuffering).toBe(false)
  })
})

describe('isPreparedTrackStillNext — el orden de la cola manda sobre lo precargado', () => {
  // EL BUG: al reordenar una playlist, `syncQueueOrder` actualizaba `queue`/`queueIndex` y
  // daba por hecho que "el orden se lee de la cola en cada transición". Falso en cuanto hubo
  // PREFETCH: la siguiente pista ya estaba cargada en el elemento pasivo con el orden VIEJO,
  // y el cruce reproduce lo que está en el ELEMENTO, no lo que dice la cola. Por eso tras
  // reordenar sonaba la pista de la posición anterior.

  it('lo precargado vale si coincide con la pista que ahora toca', async () => {
    const { isPreparedTrackStillNext } = await import('./playerStore')
    expect(
      isPreparedTrackStillNext({ loadedIdentity: 'yt-2', expectedIdentity: 'yt-2' }),
    ).toBe(true)
  })

  it('lo precargado NO vale si el reorden puso otra pista de siguiente', async () => {
    // El corazón del fallo: el pasivo lleva `local-1` (orden viejo) pero ahora toca `dj-1`.
    // Verificación por mutación: devolver siempre `true` rompe este caso.
    const { isPreparedTrackStillNext } = await import('./playerStore')
    expect(
      isPreparedTrackStillNext({ loadedIdentity: 'local-1', expectedIdentity: 'dj-1' }),
    ).toBe(false)
  })

  it('sin identidad cargada el guard no opina', async () => {
    // Mismo criterio que el guard de `handleEnded`: sin información no se puede afirmar que
    // esté mal, e invalidar abortaría cruces legítimos. Por mutación: quitar esta salida
    // hace que un pasivo recién asignado (identidad vacía) aborte el cruce.
    const { isPreparedTrackStillNext } = await import('./playerStore')
    expect(
      isPreparedTrackStillNext({ loadedIdentity: '', expectedIdentity: 'yt-2' }),
    ).toBe(true)
  })
})

describe('playerStore — reordenar la playlist respeta el orden nuevo', () => {
  beforeEach(() => {
    cachedUrlByTrackId.clear()
    dynamicCachedUrl.clear()
    URL.createObjectURL = (() => 'blob:x') as typeof URL.createObjectURL
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL
    for (const method of ['play', 'load', 'pause'] as const) {
      Object.defineProperty(HTMLMediaElement.prototype, method, {
        configurable: true,
        writable: true,
        value: method === 'play' ? vi.fn(() => Promise.resolve()) : vi.fn(),
      })
    }
  })

  it('tras reordenar, el elemento PASIVO deja de llevar la pista del orden viejo', async () => {
    // ESTE es el test que atrapa el bug de verdad. Comprobar `queue`/`queueIndex` NO sirve:
    // `syncQueueOrder` ya los actualizaba bien ANTES del arreglo (verificado por mutación —
    // revertir el fix no rompía esa versión del test). El fallo vive en el ELEMENTO: la
    // siguiente pista ya se precargó con el orden viejo, y el cruce reproduce lo que está
    // cargado, no lo que dice la cola.
    //
    // El escenario reportado, con los cinco tipos mezclados: YouTube, dos archivos locales,
    // una pista DJ y otra de YouTube.
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const loc1 = makeTrack('local-1', 'local://abc')
    const loc2 = makeTrack('local-2', 'local://def')
    const dj1 = makeTrack('dj-1', 'https://api.test/stream/dj-sold?id=1')
    const yt2 = makeTrack('yt-2', 'https://youtube.com/watch?v=bbb')
    cachedUrlByTrackId.set('local-1', 'blob:local-abc')
    cachedUrlByTrackId.set('local-2', 'blob:local-def')

    // El crossfade tiene que estar ACTIVO: con `crossfadeSec = 0` no hay prefetch, el pasivo
    // se queda vacío y el bug no puede reproducirse.
    usePlayerStore.getState().setCrossfadeSec(8)

    const original = [yt1, loc1, loc2, dj1, yt2]
    usePlayerStore.getState().play(loc1, original)
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('local-1'))

    // Se espera a que el prefetch cargue `local-2` (la siguiente del orden ORIGINAL) en el
    // elemento pasivo. Ese es el estado que el reorden tiene que invalidar.
    const passiveOf = () => (usePlayerStore.getState().activeEngine === 'A' ? audioB : audioA)
    await vi.waitFor(() => expect(passiveOf().src).toContain('local-def'), { timeout: 2000 })

    // Se reordena: la pista DJ pasa a ir justo después de la que suena, y `local-2` al final.
    usePlayerStore.getState().syncQueueOrder([yt1, loc1, dj1, yt2, loc2])

    // El pasivo NO puede seguir llevando `local-2`: ya no es la siguiente. Sin el arreglo la
    // preparación vieja se conserva y el cruce reproduce `local-2` en vez de la DJ.
    await vi.waitFor(
      () => expect(passiveOf().src).not.toContain('local-def'),
      { timeout: 2000 },
    )

    const after = usePlayerStore.getState()
    // La canción que suena NO se interrumpe...
    expect(after.currentTrack?.id).toBe('local-1')
    // ...y la cola refleja el orden nuevo.
    expect(after.queue.map((t) => t.id)).toEqual(['yt-1', 'local-1', 'dj-1', 'yt-2', 'local-2'])
    expect(after.queue[(after.queueIndex + 1) % after.queue.length].id).toBe('dj-1')
  })

  it('`next()` tras reordenar reproduce la pista del orden nuevo', async () => {
    // Extremo a extremo: no basta con que la cola esté bien, importa qué SE REPRODUCE al
    // avanzar. Con el crossfade activo el prefetch entra en juego, que es la condición del
    // bug — el elemento pasivo lleva la pista vieja cuando se pide avanzar.
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const loc1 = makeTrack('local-1', 'local://abc')
    const loc2 = makeTrack('local-2', 'local://def')
    const dj1 = makeTrack('dj-1', 'https://api.test/stream/dj-sold?id=1')
    cachedUrlByTrackId.set('local-1', 'blob:local-abc')
    cachedUrlByTrackId.set('local-2', 'blob:local-def')

    usePlayerStore.getState().setCrossfadeSec(8)
    usePlayerStore.getState().play(loc1, [yt1, loc1, loc2, dj1])
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('local-1'))
    // El prefetch carga `local-2`, la siguiente del orden ORIGINAL.
    const passiveOf = () => (usePlayerStore.getState().activeEngine === 'A' ? audioB : audioA)
    await vi.waitFor(() => expect(passiveOf().src).toContain('local-def'), { timeout: 2000 })

    // Reorden: ahora tras `local-1` va la pista DJ.
    usePlayerStore.getState().syncQueueOrder([yt1, loc1, dj1, loc2])
    await new Promise((r) => setTimeout(r, 80))

    usePlayerStore.getState().next()
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('dj-1'))
    // Y lo que suena de verdad es la DJ, no el blob de `local-2` que había precargado.
    const active = usePlayerStore.getState().activeEngine === 'A' ? audioA : audioB
    expect(active.src).not.toContain('local-def')
  })

  it('reordenar una colección DISTINTA no toca la reproducción', async () => {
    // Guard preexistente que no se debe romper: `syncQueueOrder` solo actúa si la lista es
    // el mismo conjunto que suena.
    const { usePlayerStore } = await import('./playerStore')

    const yt1 = makeTrack('yt-1', 'https://youtube.com/watch?v=aaa')
    const loc1 = makeTrack('local-1', 'local://abc')
    cachedUrlByTrackId.set('local-1', 'blob:local-abc')
    usePlayerStore.getState().play(loc1, [yt1, loc1])
    await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('local-1'))
    const before = usePlayerStore.getState().queue.map((t) => t.id)

    // Otra colección entera.
    usePlayerStore.getState().syncQueueOrder([
      makeTrack('other-1', 'https://youtube.com/watch?v=zzz'),
      makeTrack('other-2', 'https://youtube.com/watch?v=www'),
    ])
    await new Promise((r) => setTimeout(r, 40))

    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(before)
    expect(usePlayerStore.getState().currentTrack?.id).toBe('local-1')
  })
})

describe('playerStore — consolidación de iOS', () => {
  const originalUA = navigator.userAgent

  beforeEach(() => {
    cachedUrlByTrackId.clear()
    dynamicCachedUrl.clear()
    URL.createObjectURL = (() => 'blob:x') as typeof URL.createObjectURL
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    })
  })

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => originalUA })
  })

  // LIMITACIÓN CONOCIDA de este test: `migrateIOSActiveEngineToA` lee la variable de MÓDULO
  // `activeEngine`, no el estado del store. `usePlayerStore.setState({ activeEngine: 'B' })`
  // no la mueve, y no hay forma de forzarla desde fuera — así que la migración nunca llega a
  // ejecutarse aquí y este test NO detecta si la guarda se quita (comprobado por mutación).
  //
  // Se conserva porque documenta el escenario y protege contra regresiones en el resto del
  // camino (`play` → consolidación), pero la validación del arreglo es SOLO en device.
  // Cubrirlo de verdad exigiría exportar `activeEngine` o inyectarlo, que es refactor.
  it.skip('NO reasigna el src de un elemento que está reproduciendo', async () => {
    // ESTE es el corte reportado: "se detiene de golpe al terminar el crossfade de la local".
    //
    // `forceIOSSingleAudioElement` → `migrateIOSActiveEngineToA` copiaba el `src` de B a A
    // para dejar un solo elemento vivo en iOS. Pero `audioA.src = …` VACÍA el elemento
    // (media load algorithm) y el `currentTime` que se intenta restaurar se pierde, porque
    // la asignación de `src` es asíncrona. Si B estaba sonando: corte y reinicio desde 0.
    //
    // Log del device:
    //   el:pause   {"B", currentTime:94.16}   ← la local se acaba antes de lo previsto
    //   el:ended   {"B"}                       → next() → play() → consolidación
    //   el:emptied {"A", currentTime:94.16}   ← el src se reasigna y A se vacía
    //   el:playing {"A", currentTime:0}       ← arranca desde CERO
    const { usePlayerStore, audioA, audioB } = await import('./playerStore')

    const emptiedOnA: number[] = []
    const onEmptied = () => emptiedOnA.push(audioA.currentTime)
    audioA.addEventListener('emptied', onEmptied)

    try {
      const local = makeTrack('local-mig', 'local://mig1')
      const yt = makeTrack('yt-mig', 'https://youtube.com/watch?v=mig')
      cachedUrlByTrackId.set('local-mig', 'blob:local-mig')
      const queue = [local, yt]

      usePlayerStore.getState().play(local, queue)
      await vi.waitFor(() => expect(usePlayerStore.getState().currentTrack?.id).toBe('local-mig'))

      // Se monta el escenario EXACTO del log, que en la práctica solo ocurre tras un
      // crossfade: B es el motor activo y está SONANDO. Hay que forzarlo porque `play()`
      // deja siempre A como activo, así que la migración nunca se ejercitaría sola.
      usePlayerStore.setState({ activeEngine: 'B' })
      audioB.src = 'blob:local-mig'
      Object.defineProperty(audioB, 'paused', { configurable: true, get: () => false })
      Object.defineProperty(audioB, 'currentTime', { configurable: true, get: () => 94.16 })

      const before = emptiedOnA.length
      // `next()` → `play()` → `forceIOSSingleAudioElement()` → `migrateIOSActiveEngineToA()`
      usePlayerStore.getState().play(yt, queue)
      await new Promise((r) => setTimeout(r, 40))

      // La migración copiaba `audioB.src` a `audioA.src`, lo que vacía A ARRASTRANDO el
      // `currentTime` de la pista saliente (94.16 en el log). Ese `emptied` con tiempo
      // heredado es la firma del bug; los `emptied` de asignar la pista nueva llegan con 0.
      const inheritedTime = emptiedOnA.slice(before).filter((t) => t > 1)
      expect(inheritedTime).toEqual([])
    } finally {
      audioA.removeEventListener('emptied', onEmptied)
      delete (audioB as unknown as Record<string, unknown>).paused
      delete (audioB as unknown as Record<string, unknown>).currentTime
    }
  })
})
