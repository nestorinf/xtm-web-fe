import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// El centinela solo sirve si detecta el crash Y NO reporta cuando la app cerró bien.
// Un falso positivo por sesión sería peor que no tenerlo: con 400 instructores el panel
// de Sentry quedaría inservible. Por eso las dos direcciones están cubiertas.

const captureMessage = vi.fn()
vi.mock('@sentry/react', () => ({ captureMessage: (...args: unknown[]) => captureMessage(...args) }))
const plog = vi.fn()
vi.mock('./playerDiagnostics', () => ({ plog: (...args: unknown[]) => plog(...args) }))

const HEARTBEAT_KEY = 'xtm_crash_sentinel_v1'

const createStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
    raw: map,
  }
}

let storage: ReturnType<typeof createStorage>

beforeEach(() => {
  vi.resetModules()
  captureMessage.mockClear()
  plog.mockClear()
  storage = createStorage()
  vi.stubGlobal('window', {
    localStorage: storage,
    addEventListener: vi.fn(),
    matchMedia: () => ({ matches: false }),
  })
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('navigator', { standalone: false })
  vi.stubGlobal('performance', { memory: { usedJSHeapSize: 50 * 1048576 } })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('detección de crash', () => {
  it('reporta cuando la sesión anterior dejó el latido ABIERTO', async () => {
    storage.setItem(HEARTBEAT_KEY, JSON.stringify({
      open: true,
      startedAt: Date.now() - 2_400_000, // 40 min
      lastBeatAt: Date.now() - 5000,
      playing: true,
      hidden: false,
      trackTitle: 'Canción 7',
      tracksPlayed: 7,
      downloading: true,
      heapMb: 180,
      standalone: true,
    }))

    const { startCrashSentinel } = await import('./crashSentinel')
    startCrashSentinel()

    expect(captureMessage).toHaveBeenCalledTimes(1)
    const [message, options] = captureMessage.mock.calls[0] as [string, any]
    expect(message).toContain('pantalla blanca')
    expect(options.level).toBe('error')
    // El contexto es lo que hace accionable el reporte.
    expect(options.extra.tracksPlayed).toBe(7)
    expect(options.extra.downloading).toBe(true)
    expect(options.extra.sessionMin).toBe(40)
    expect(options.extra.trackTitle).toBe('Canción 7')
    // Y las etiquetas permiten agrupar sin abrir cada evento.
    expect(options.tags.hidden).toBe('false')
    expect(options.tags.downloading).toBe('true')
  })

  it('NO reporta cuando la sesión anterior cerró limpio', async () => {
    storage.setItem(HEARTBEAT_KEY, JSON.stringify({
      open: false,
      startedAt: Date.now() - 60000,
      lastBeatAt: Date.now() - 1000,
      playing: false,
      hidden: false,
      trackTitle: null,
      tracksPlayed: 3,
      downloading: false,
      heapMb: 40,
      standalone: true,
    }))

    const { startCrashSentinel } = await import('./crashSentinel')
    startCrashSentinel()

    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('NO reporta en el primer arranque (sin latido previo)', async () => {
    const { startCrashSentinel } = await import('./crashSentinel')
    startCrashSentinel()

    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('no reporta el MISMO crash dos veces', async () => {
    storage.setItem(HEARTBEAT_KEY, JSON.stringify({
      open: true,
      startedAt: Date.now() - 60000,
      lastBeatAt: Date.now(),
      playing: true,
      hidden: false,
      trackTitle: 'X',
      tracksPlayed: 1,
      downloading: false,
      heapMb: 10,
      standalone: true,
    }))

    const mod = await import('./crashSentinel')
    mod.startCrashSentinel()
    expect(captureMessage).toHaveBeenCalledTimes(1)

    // El latido del crash ya se consumió: en su lugar quedó el de la sesión viva.
    // Se simula que ESA sesión cierra bien (pagehide), como haría el usuario al salir.
    const beat = JSON.parse(storage.getItem(HEARTBEAT_KEY)!)
    expect(beat.open).toBe(true)
    storage.setItem(HEARTBEAT_KEY, JSON.stringify({ ...beat, open: false }))

    // Al reabrir no debe volver a reportar: el crash original ya se contó una vez.
    vi.resetModules()
    captureMessage.mockClear()
    const mod2 = await import('./crashSentinel')
    mod2.startCrashSentinel()
    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('sobrevive a un latido corrupto sin romper el arranque', async () => {
    storage.setItem(HEARTBEAT_KEY, '{ esto no es json')
    const { startCrashSentinel } = await import('./crashSentinel')

    expect(() => startCrashSentinel()).not.toThrow()
    expect(captureMessage).not.toHaveBeenCalled()
  })
})

describe('latido', () => {
  it('deja el latido ABIERTO mientras la app vive', async () => {
    const { startCrashSentinel } = await import('./crashSentinel')
    startCrashSentinel()

    const beat = JSON.parse(storage.getItem(HEARTBEAT_KEY)!)
    expect(beat.open).toBe(true)
  })

  it('cuenta las pistas reproducidas, sin duplicar la misma', async () => {
    const { startCrashSentinel, markSentinelTrack } = await import('./crashSentinel')
    startCrashSentinel()

    markSentinelTrack('A', true)
    markSentinelTrack('A', true) // mismo título: no cuenta de nuevo
    markSentinelTrack('B', true)

    const beat = JSON.parse(storage.getItem(HEARTBEAT_KEY)!)
    expect(beat.tracksPlayed).toBe(2)
    expect(beat.trackTitle).toBe('B')
  })

  it('el flag de descarga aguanta descargas en paralelo', async () => {
    // Con un booleano suelto, terminar la primera descarga apagaría el flag aunque
    // quedaran otras corriendo — y el reporte diría "no estaba descargando".
    const { startCrashSentinel, beginSentinelDownload, endSentinelDownload } =
      await import('./crashSentinel')
    startCrashSentinel()

    beginSentinelDownload()
    beginSentinelDownload()
    beginSentinelDownload()
    endSentinelDownload()
    endSentinelDownload()

    let beat = JSON.parse(storage.getItem(HEARTBEAT_KEY)!)
    expect(beat.downloading).toBe(true)

    endSentinelDownload()
    beat = JSON.parse(storage.getItem(HEARTBEAT_KEY)!)
    expect(beat.downloading).toBe(false)
  })
})
