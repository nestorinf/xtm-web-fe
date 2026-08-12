import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  CrossfadeEngine,
  equalPowerFadeIn,
  equalPowerFadeOut,
  sequentialFadeIn,
  sequentialFadeOut,
  clamp01,
  type EngineDeps,
  type EngineId,
} from './crossfadeEngine'

// Estos tests existen porque el fallo que originó este motor SOLO se reproducía en un
// iPhone con la pantalla bloqueada: no había forma de verlo en la Mac, y por eso se
// coló dos veces. El motor se escribió sin dependencias globales justamente para poder
// verificar acá las reglas que allá costaron una clase caída.

/** Doble de HTMLAudioElement con lo mínimo que toca el motor. Registra el historial de
 *  volumen, que es donde se ven los bugs reales: un hueco en el medio del cruce, o un
 *  elemento que queda en 0 para siempre. */
class FakeAudio {
  volume = 1
  muted = false
  paused = true
  src = ''
  volumeHistory: number[] = []
  pauseCount = 0

  play() {
    this.paused = false
    return Promise.resolve()
  }

  pause() {
    this.paused = true
    this.pauseCount++
  }
}

const setVolumeTracking = (audio: FakeAudio) => {
  let internal = 1
  Object.defineProperty(audio, 'volume', {
    get: () => internal,
    set: (v: number) => {
      internal = v
      audio.volumeHistory.push(v)
    },
    configurable: true,
  })
}

type Harness = {
  engine: CrossfadeEngine
  elements: Record<EngineId, FakeAudio>
  setHidden: (hidden: boolean) => void
  setIOS: (ios: boolean) => void
  /** Avanza reloj falso y timers juntos: el motor mide con `now()`, no contando ticks. */
  advance: (ms: number) => Promise<void>
}

const createHarness = (options?: { ios?: boolean; hidden?: boolean; master?: () => number }): Harness => {
  const a = new FakeAudio()
  const b = new FakeAudio()
  setVolumeTracking(a)
  setVolumeTracking(b)

  let hidden = options?.hidden ?? false
  let ios = options?.ios ?? false
  let clock = 0

  const deps: EngineDeps = {
    elements: { A: a as unknown as HTMLAudioElement, B: b as unknown as HTMLAudioElement },
    isHidden: () => hidden,
    isIOS: () => ios,
    now: () => clock,
    masterVolume: options?.master,
  }

  const engine = new CrossfadeEngine(deps)

  return {
    engine,
    elements: { A: a, B: b },
    setHidden: (v) => { hidden = v },
    setIOS: (v) => { ios = v },
    advance: async (ms: number) => {
      // De a pasos, para que cada tick del intervalo vea un reloj distinto.
      const step = 25
      for (let elapsed = 0; elapsed < ms; elapsed += step) {
        clock += step
        await vi.advanceTimersByTimeAsync(step)
      }
    },
  }
}

const noopPrepare = () => Promise.resolve()

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('curvas de fade', () => {
  it('la SALIENTE empieza a bajar en cuanto entra el crossfade', () => {
    // REQUISITO VIGENTE (reportado en device): "no estás respetando el bajar el volumen a la
    // canción en curso apenas entra el crossfade e ir aumentando la siguiente".
    //
    // La curva anterior (exponentes 0.42/1.6 normalizados) hacía lo contrario: al 2% del
    // cruce la entrante ya estaba en 0.196 y la saliente seguía en 0.981. Con 20 s de cruce,
    // a los 0.4 s la nueva canción irrumpía sobre una saliente intacta.
    //
    // Estos umbrales fijan la caída TEMPRANA de la saliente, que es el punto del arreglo.
    expect(equalPowerFadeOut(0.05)).toBeLessThan(0.97)
    expect(equalPowerFadeOut(0.1)).toBeLessThan(0.94)
    // A un cuarto del cruce ya ha cedido claramente.
    expect(equalPowerFadeOut(0.25)).toBeLessThan(0.82)
    // Y a mitad está por debajo de la entrante: el relevo ya ocurrió.
    expect(equalPowerFadeOut(0.5)).toBeLessThan(equalPowerFadeIn(0.5))
  })

  it('la ENTRANTE sube gradual, sin irrumpir al principio', () => {
    // La otra mitad del requisito. Con la curva anterior la entrante saltaba a 0.30 en el
    // primer 5% —se oía de golpe—; ahora entra por debajo y va creciendo.
    //
    // Verificación por mutación: usar un exponente < 1 (pendiente vertical en el origen,
    // como el 0.42 anterior) rompe estos dos umbrales.
    expect(equalPowerFadeIn(0.05)).toBeLessThan(0.15)
    expect(equalPowerFadeIn(0.1)).toBeLessThan(0.25)
    // Pero no se queda muda: a mitad del cruce ya domina.
    expect(equalPowerFadeIn(0.5)).toBeGreaterThan(0.65)
    // Y es MONÓTONA creciente: nunca retrocede.
    for (let t = 0; t < 1; t += 0.05) {
      expect(equalPowerFadeIn(t + 0.05)).toBeGreaterThanOrEqual(equalPowerFadeIn(t))
    }
  })

  it('la caída de potencia está ACOTADA por debajo de lo audible', () => {
    // El coste explícito del arreglo. Bajar la saliente antes de que suba la entrante rompe
    // `in² + out² = 1` por necesidad matemática: si una vale ~0 y la suma debe ser 1, la
    // otra tiene que valer 1 — que es justo lo que impedía la caída temprana.
    //
    // El bache se acepta, pero acotado: -3 dB es el umbral de percepción, y aquí el máximo
    // es ~-1.1 dB (a un cuarto del cruce). Si alguien sube `DUCK_DEPTH`, este test avisa
    // antes de que el hueco se oiga.
    let worstDb = 0
    for (let t = 0; t <= 1; t += 0.01) {
      const power = equalPowerFadeIn(t) ** 2 + equalPowerFadeOut(t) ** 2
      worstDb = Math.min(worstDb, 10 * Math.log10(power))
    }
    expect(worstDb).toBeGreaterThan(-2)
  })

  it('sequential también entra desde el primer instante', () => {
    // Mismo requisito con la pantalla bloqueada, donde no hay solape posible.
    expect(sequentialFadeIn(0.05)).toBeGreaterThan(0.2)
    expect(sequentialFadeOut(0.25)).toBeLessThan(0.6)
  })

  it('las curvas empiezan y terminan en los extremos exactos', () => {
    expect(equalPowerFadeIn(0)).toBeCloseTo(0, 6)
    expect(equalPowerFadeIn(1)).toBeCloseTo(1, 6)
    expect(equalPowerFadeOut(0)).toBeCloseTo(1, 6)
    expect(equalPowerFadeOut(1)).toBeCloseTo(0, 6)
    expect(sequentialFadeIn(0)).toBeCloseTo(0, 6)
    expect(sequentialFadeIn(1)).toBeCloseTo(1, 6)
    expect(sequentialFadeOut(0)).toBeCloseTo(1, 6)
    expect(sequentialFadeOut(1)).toBeCloseTo(0, 6)
  })

  it('las curvas son monótonas (nunca sube el volumen de la que se va)', () => {
    let prevOut = Infinity
    let prevIn = -Infinity
    for (let t = 0; t <= 1; t += 0.05) {
      expect(equalPowerFadeOut(t)).toBeLessThanOrEqual(prevOut + 1e-9)
      expect(equalPowerFadeIn(t)).toBeGreaterThanOrEqual(prevIn - 1e-9)
      prevOut = equalPowerFadeOut(t)
      prevIn = equalPowerFadeIn(t)
    }
  })

  it('clamp01 acota fuera de rango', () => {
    expect(clamp01(-5)).toBe(0)
    expect(clamp01(5)).toBe(1)
    expect(clamp01(0.3)).toBe(0.3)
  })
})

describe('elección de modo — la regla que costó una clase caída', () => {
  it('usa overlap en primer plano, incluso en iOS', () => {
    const h = createHarness({ ios: true, hidden: false })
    expect(h.engine.resolveMode()).toBe('overlap')
  })

  it('usa sequential en iOS oculto: dos elementos sonando ahí detienen la música', () => {
    const h = createHarness({ ios: true, hidden: true })
    expect(h.engine.resolveMode()).toBe('sequential')
  })

  it('mantiene overlap oculto fuera de iOS (la restricción es de iOS, no del background)', () => {
    const h = createHarness({ ios: false, hidden: true })
    expect(h.engine.resolveMode()).toBe('overlap')
  })

  it('forceOverlap gana sobre el guard de iOS oculto', () => {
    // Bug real del device: el store decidía `overlap-bg` (pasivo ya cargado y sonando)
    // pero el motor imponía `sequential` por su cuenta. Y `sequential` reasigna `src` al
    // elemento que suena → mataba al entrante que YA estaba reproduciendo. En el log:
    //   xfade:bg-path {"path":"overlap-bg"} → xfade:start {"mode":"sequential"}
    const h = createHarness({ ios: true, hidden: true })
    expect(h.engine.resolveMode()).toBe('sequential')
    expect(h.engine.resolveMode(true)).toBe('overlap')
  })

  it('con forceOverlap la transición corre en overlap aunque esté oculta en iOS', async () => {
    const h = createHarness({ ios: true, hidden: true })
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      forceOverlap: true,
      prepareIncoming: noopPrepare,
    })
    await h.advance(2200)
    const result = await done

    expect(result.mode).toBe('overlap')
    expect(result.completed).toBe(true)
    expect(result.active).toBe('B')
  })

  it('reacciona al cambio de superficie en vivo', () => {
    const h = createHarness({ ios: true, hidden: false })
    expect(h.engine.resolveMode()).toBe('overlap')
    h.setHidden(true)
    expect(h.engine.resolveMode()).toBe('sequential')
  })
})

describe('modo overlap', () => {
  it('cruza los dos elementos y deja el entrante activo', async () => {
    const h = createHarness({ ios: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })
    await h.advance(2200)
    const result = await done

    expect(result.mode).toBe('overlap')
    expect(result.completed).toBe(true)
    expect(result.active).toBe('B')
    expect(h.engine.getActiveEngine()).toBe('B')
  })

  it('nunca deja un hueco de silencio: la suma de volúmenes se mantiene audible', async () => {
    // El bug clásico del crossfade casero: bajar el saliente antes de que arranque el
    // entrante deja un instante mudo. Se verifica tick a tick.
    const h = createHarness({ ios: false })
    const samples: number[] = []
    const done = h.engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })

    // Se muestrea mientras dura el cruce; el bucle corta al terminar para no seguir
    // avanzando timers después de que la promesa ya resolvió.
    for (let i = 0; i < 60 && (i === 0 || h.engine.isTransitioning()); i++) {
      await h.advance(50)
      if (h.engine.isTransitioning()) {
        samples.push(h.elements.A.volume + h.elements.B.volume)
      }
    }
    await done

    expect(samples.length).toBeGreaterThan(5)
    for (const sample of samples) {
      expect(sample).toBeGreaterThan(0.9)
    }
  })

  it('prepara el entrante a volumen 0 antes de empezar a bajar el saliente', async () => {
    const h = createHarness({ ios: false })
    let volumeAtPrepare = -1
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: (_engine, element) => {
        volumeAtPrepare = (element as unknown as FakeAudio).volume
        return Promise.resolve()
      },
    })
    await h.advance(2200)
    await done

    expect(volumeAtPrepare).toBe(0)
  })

  it('pausa y silencia el saliente al terminar, para no retener audio fantasma', async () => {
    const h = createHarness({ ios: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    await h.advance(1200)
    await done

    expect(h.elements.A.paused).toBe(true)
    expect(h.elements.A.volume).toBe(0)
    expect(h.elements.B.volume).toBe(1)
  })

  it('aborta sin romper el audio si falla la preparación del entrante', async () => {
    const h = createHarness({ ios: false })
    const result = await h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: () => Promise.reject(new Error('sin red')),
    })

    expect(result.completed).toBe(false)
    // Lo crítico: el motor no pausó ni silenció al que estaba sonando. Si abortara
    // dejando A en 0, el usuario se queda sin audio y sin señal de error.
    expect(h.engine.getActiveEngine()).toBe('A')
    expect(h.elements.A.pauseCount).toBe(0)
    expect(h.elements.A.volume).toBe(1)
  })
})

describe('modo sequential (iOS bloqueado)', () => {
  it('usa UN SOLO elemento: nunca toca el pasivo', async () => {
    // Regla de oro del vault: tocar el elemento pasivo en background le roba la media
    // session al que suena y la música se detiene por completo.
    const h = createHarness({ ios: true, hidden: true })
    const touched: EngineId[] = []
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: (engine) => {
        touched.push(engine)
        return Promise.resolve()
      },
    })
    await h.advance(2400)
    const result = await done

    expect(result.mode).toBe('sequential')
    expect(touched).toEqual(['A'])
    expect(result.active).toBe('A')
    expect(h.engine.getActiveEngine()).toBe('A')
    // El elemento B jamás recibió play.
    expect(h.elements.B.paused).toBe(true)
  })

  it('el fade-out ocurre ANTES de cambiar la fuente, y el fade-in después', async () => {
    // El orden es lo que tapa el corte: reasignar `src` aborta la reproducción en el
    // acto, así que si eso pasara con volumen audible se oiría el hueco igual que antes.
    const h = createHarness({ ios: true, hidden: true })
    const timeline: string[] = []
    let swapped = false

    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: () => {
        swapped = true
        timeline.push('swap')
        return Promise.resolve()
      },
    })

    let sawFadeOut = false
    let sawFadeInAfterSwap = false
    for (let i = 0; i < 60 && (i === 0 || h.engine.isTransitioning()); i++) {
      await h.advance(50)
      const v = h.elements.A.volume
      if (!swapped && v < 0.9) sawFadeOut = true
      if (swapped && v > 0.1) sawFadeInAfterSwap = true
    }
    await done

    expect(sawFadeOut).toBe(true)
    expect(sawFadeInAfterSwap).toBe(true)
    expect(timeline).toEqual(['swap'])
  })

  it('fadeOutSec alinea el cambio de fuente con el final REAL de la pista', async () => {
    // Bug reportado: "no había terminado y se pasó a la siguiente de golpe". El motor
    // repartía la duración a la mitad, así que con crossfade de 8 s el corte llegaba 4 s
    // antes de tiempo. El llamador es quien sabe cuánto le queda de verdad a la canción.
    const h = createHarness({ ios: true, hidden: true })
    let swapAtMs = -1
    const startedAt = Date.now()
    vi.setSystemTime(startedAt)

    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 8,
      fadeOutSec: 6, // a la pista le quedan 6 s reales, no 4
      prepareIncoming: () => {
        swapAtMs = Date.now() - startedAt
        return Promise.resolve()
      },
    })

    for (let i = 0; i < 200 && (i === 0 || h.engine.isTransitioning()); i++) {
      vi.setSystemTime(startedAt + (i + 1) * 50)
      await h.advance(50)
    }
    await done

    // El swap cae a los ~6 s (no a los 4 que daría el reparto a la mitad).
    expect(swapAtMs).toBeGreaterThanOrEqual(5800)
    expect(swapAtMs).toBeLessThanOrEqual(6400)
  })

  it('sin fadeOutSec reparte a la mitad (salto manual, sin final que respetar)', async () => {
    const h = createHarness({ ios: true, hidden: true })
    let swapped = false
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: () => { swapped = true; return Promise.resolve() },
    })

    await h.advance(600)
    expect(swapped).toBe(false) // todavía en el fade-out
    await h.advance(1800)
    await done
    expect(swapped).toBe(true)
  })

  it('reasigna la fuente con el volumen ya en 0, para que el empalme caiga en silencio', async () => {
    const h = createHarness({ ios: true, hidden: true })
    let volumeAtSwap = -1
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: (_engine, element) => {
        volumeAtSwap = (element as unknown as FakeAudio).volume
        return Promise.resolve()
      },
    })
    await h.advance(2400)
    await done

    expect(volumeAtSwap).toBe(0)
  })

  it('termina en volumen pleno', async () => {
    const h = createHarness({ ios: true, hidden: true })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })
    await h.advance(2400)
    await done

    expect(h.elements.A.volume).toBe(1)
  })

  it('restaura el volumen si falla la preparación — nunca deja al usuario en silencio', async () => {
    // Sin esto, un fallo de red a mitad del fade-out deja el elemento en 0 y el usuario
    // se queda sin audio sin ningún error visible.
    const h = createHarness({ ios: true, hidden: true })
    const done = h.engine.transitionTo({
      from: 'A',
      durationSec: 2,
      prepareIncoming: () => Promise.reject(new Error('sin red')),
    })
    await h.advance(1400)
    const result = await done

    expect(result.completed).toBe(false)
    expect(h.elements.A.volume).toBe(1)
  })
})

describe('transiciones encimadas y cancelación', () => {
  it('una transición nueva cancela la anterior sin dejar volúmenes huérfanos', async () => {
    // Usuario saltando pistas rápido: dos rampas vivas se pisan y pueden dejar un
    // elemento en 0 para siempre.
    const h = createHarness({ ios: false })
    const first = h.engine.transitionTo({ from: 'A', durationSec: 4, prepareIncoming: noopPrepare })
    await h.advance(500)

    const second = h.engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    await h.advance(1200)

    const firstResult = await first
    const secondResult = await second

    expect(firstResult.completed).toBe(false)
    expect(secondResult.completed).toBe(true)
    expect(h.engine.getActiveEngine()).toBe('B')
    expect(h.elements.B.volume).toBe(1)
  })

  it('cancel() deja el activo audible y el ocioso en silencio', async () => {
    const h = createHarness({ ios: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 4, prepareIncoming: noopPrepare })
    await h.advance(1000)

    h.engine.cancel('pausa del usuario')
    const result = await done

    expect(result.completed).toBe(false)
    expect(h.engine.isTransitioning()).toBe(false)
    expect(h.elements.A.volume).toBe(1)
    expect(h.elements.B.volume).toBe(0)
  })

  it('cancel() sin transición en curso es inofensivo', () => {
    const h = createHarness({ ios: false })
    expect(() => h.engine.cancel()).not.toThrow()
    expect(h.engine.getActiveEngine()).toBe('A')
  })

  it('el modo se fija al arrancar: bloquear la pantalla a mitad no conmuta la estrategia', async () => {
    // Conmutar a mitad de un cruce es justamente lo que rompe la sesión de audio.
    const h = createHarness({ ios: true, hidden: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })
    await h.advance(400)
    h.setHidden(true)
    await h.advance(2000)
    const result = await done

    expect(result.mode).toBe('overlap')
    expect(result.completed).toBe(true)
  })
})

describe('duración y volumen maestro', () => {
  it('un cruce demasiado corto degrada a cambio seco en vez de fingir una rampa', async () => {
    const h = createHarness({ ios: false })
    const result = await h.engine.transitionTo({ from: 'A', durationSec: 0.1, prepareIncoming: noopPrepare })

    expect(result.completed).toBe(true)
    expect(result.active).toBe('B')
    expect(h.elements.B.volume).toBe(1)
  })

  it('duración 0 es cambio inmediato', async () => {
    const h = createHarness({ ios: false })
    const result = await h.engine.transitionTo({ from: 'A', durationSec: 0, prepareIncoming: noopPrepare })

    expect(result.completed).toBe(true)
    expect(h.engine.getActiveEngine()).toBe('B')
  })

  it('las rampas nunca superan el volumen maestro del usuario', async () => {
    const h = createHarness({ ios: false, master: () => 0.4 })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })

    for (let i = 0; i < 45; i++) {
      await h.advance(50)
      expect(h.elements.A.volume).toBeLessThanOrEqual(0.4001)
      expect(h.elements.B.volume).toBeLessThanOrEqual(0.4001)
    }
    await done

    expect(h.elements.B.volume).toBeCloseTo(0.4, 5)
  })

  it('la promesa NO resuelve antes de que termine la rampa', async () => {
    // Regresión real: el store encadenaba `beginFader` sin esperar su promesa, así que
    // `isMixing`/`isCrossfadePending` volvían a false a mitad del cruce. El `ended` del
    // elemento saliente colaba entonces un next() y la UI mostraba la canción siguiente
    // mientras el crossfade todavía se oía. Quien consuma el motor debe poder confiar en
    // que la promesa marca el FIN del fade.
    const h = createHarness({ ios: false })
    let resolved = false
    const done = h.engine
      .transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })
      .then((r) => { resolved = true; return r })

    await h.advance(1000)
    expect(resolved).toBe(false)
    expect(h.engine.isTransitioning()).toBe(true)

    await h.advance(1400)
    const result = await done

    expect(resolved).toBe(true)
    expect(result.completed).toBe(true)
    expect(h.engine.isTransitioning()).toBe(false)
  })

  it('la rampa se mide con reloj, no contando ticks: un teléfono ocupado no la alarga', async () => {
    const h = createHarness({ ios: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    // Un solo salto grande simula ticks perdidos por CPU ocupada.
    await h.advance(1100)
    const result = await done

    expect(result.completed).toBe(true)
    expect(h.elements.B.volume).toBe(1)
  })
})

describe('estado del motor', () => {
  it('setActiveEngine cancela lo que haya en curso', async () => {
    const h = createHarness({ ios: false })
    const done = h.engine.transitionTo({ from: 'A', durationSec: 4, prepareIncoming: noopPrepare })
    await h.advance(500)

    h.engine.setActiveEngine('B')
    const result = await done

    expect(result.completed).toBe(false)
    expect(h.engine.getActiveEngine()).toBe('B')
  })

  it('adoptActiveEngine NO toca volúmenes — el store hace su propio swap', async () => {
    // Trampa real: usar setActiveEngine acá silenciaría la pista entrante, porque su
    // cancel() pone el ocioso a 0 y en ese instante el "ocioso" es justo el elemento
    // que acaba de quedar sonando.
    const h = createHarness({ ios: false })
    h.elements.A.volume = 1
    h.elements.B.volume = 1

    h.engine.adoptActiveEngine('B')

    expect(h.engine.getActiveEngine()).toBe('B')
    expect(h.elements.A.volume).toBe(1)
    expect(h.elements.B.volume).toBe(1)
  })

  it('setActiveEngine sí reasienta volúmenes (activo audible, ocioso en silencio)', () => {
    const h = createHarness({ ios: false })
    h.engine.setActiveEngine('B')

    expect(h.engine.getActiveEngine()).toBe('B')
    expect(h.elements.B.volume).toBe(1)
    expect(h.elements.A.volume).toBe(0)
  })

  it('applyGain inyectado tiene prioridad sobre element.volume', async () => {
    // El store lo usa para no perder el grafo de WebAudio ni el piso de 0.0001 que
    // iOS necesita en background.
    const a = new FakeAudio()
    const b = new FakeAudio()
    setVolumeTracking(a)
    setVolumeTracking(b)
    const applied: Array<[EngineId, number]> = []
    let clock = 0

    const engine = new CrossfadeEngine({
      elements: { A: a as unknown as HTMLAudioElement, B: b as unknown as HTMLAudioElement },
      isHidden: () => false,
      isIOS: () => false,
      now: () => clock,
      applyGain: (eng, gain) => { applied.push([eng, gain]) },
    })

    const done = engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    for (let i = 0; i < 30; i++) {
      clock += 50
      await vi.advanceTimersByTimeAsync(50)
    }
    await done

    expect(applied.length).toBeGreaterThan(5)
    // Las ganancias de la rampa salieron TODAS por el hook. Lo poco que se escribe
    // directo en element.volume es el sondeo de `detectVolumeControl` (0.5 y su
    // restauración), que no forma parte del fade.
    const rampWrites = [...a.volumeHistory, ...b.volumeHistory].filter((v) => v !== 0.5 && v !== 1)
    expect(rampWrites).toEqual([])
    // Y el cruce llegó a los extremos a través del hook.
    expect(applied.some(([eng, g]) => eng === 'B' && g === 1)).toBe(true)
  })

  it('los pasos de la rampa piden interpolación (rampMs); los ajustes secos NO', async () => {
    // El store traduce `rampMs` a `linearRampToValueAtTime`, que interpola dentro del
    // motor de audio (muestra a muestra) en vez de saltar de golpe en cada tick. Sin esto
    // el fundido se oye a escalones, sobre todo en la parte baja de la curva.
    //
    // El cierre del cruce (fijar 1 al entrante, 0 al saliente) debe seguir siendo SECO:
    // interpolar ahí añadiría un fundido que nadie pidió y dejaría la ganancia viajando
    // hacia un destino viejo si el cruce se cancela.
    const a = new FakeAudio()
    const b = new FakeAudio()
    const applied: Array<[EngineId, number, number | undefined]> = []
    let clock = 0

    const engine = new CrossfadeEngine({
      elements: { A: a as unknown as HTMLAudioElement, B: b as unknown as HTMLAudioElement },
      isHidden: () => false,
      isIOS: () => false,
      now: () => clock,
      applyGain: (eng, gain, rampMs) => { applied.push([eng, gain, rampMs]) },
    })

    const done = engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    for (let i = 0; i < 60; i++) {
      clock += 25
      await vi.advanceTimersByTimeAsync(25)
    }
    await done

    // Hubo pasos interpolados, y todos piden un ramp positivo.
    const ramped = applied.filter(([, , rampMs]) => rampMs != null)
    expect(ramped.length).toBeGreaterThan(5)
    expect(ramped.every(([, , rampMs]) => (rampMs as number) > 0)).toBe(true)

    // El valor final del entrante se fijó SIN rampa (corte seco de cierre).
    const lastIncoming = [...applied].reverse().find(([eng]) => eng === 'B')
    expect(lastIncoming?.[1]).toBe(1)
    expect(lastIncoming?.[2]).toBeUndefined()
  })

  it('con applyGain inyectado NO sondea element.volume — iOS lo ignora', async () => {
    // Bug reportado: "pasan normal, como si no tuviese crossfade". En iOS `element.volume`
    // es de solo lectura (manda el botón físico), así que el sondeo daba false y el motor
    // degradaba a corte seco JUSTO en el dispositivo donde el crossfade importa. Si el
    // consumidor inyecta applyGain, ya sabe aplicar ganancia por otra vía: no hay que
    // preguntarle al elemento.
    const a = new FakeAudio()
    const b = new FakeAudio()
    // Se simula iOS: escribir volume no tiene efecto.
    Object.defineProperty(a, 'volume', { get: () => 1, set: () => {}, configurable: true })
    Object.defineProperty(b, 'volume', { get: () => 1, set: () => {}, configurable: true })

    const applied: Array<[EngineId, number]> = []
    let clock = 0
    const engine = new CrossfadeEngine({
      elements: { A: a as unknown as HTMLAudioElement, B: b as unknown as HTMLAudioElement },
      isHidden: () => true,
      isIOS: () => true,
      now: () => clock,
      applyGain: (eng, gain) => { applied.push([eng, gain]) },
    })

    const done = engine.transitionTo({ from: 'A', durationSec: 2, prepareIncoming: noopPrepare })
    for (let i = 0; i < 80; i++) {
      clock += 50
      await vi.advanceTimersByTimeAsync(50)
    }
    const result = await done

    // Hubo rampa de verdad, no un corte seco.
    expect(result.mode).toBe('sequential')
    const gains = applied.map(([, g]) => g)
    const intermediate = gains.filter((g) => g > 0.05 && g < 0.95)
    expect(intermediate.length).toBeGreaterThan(5)
  })

  it('getIdleEngine devuelve el contrario del activo', () => {
    const h = createHarness({ ios: false })
    expect(h.engine.getIdleEngine()).toBe('B')
    h.engine.setActiveEngine('B')
    expect(h.engine.getIdleEngine()).toBe('A')
  })

  it('no crea ni destruye elementos: el store sigue siendo el dueño', async () => {
    const h = createHarness({ ios: false })
    const before = { A: h.elements.A, B: h.elements.B }
    const done = h.engine.transitionTo({ from: 'A', durationSec: 1, prepareIncoming: noopPrepare })
    await h.advance(1200)
    await done

    expect(h.engine.getActiveElement()).toBe(before.B as unknown as HTMLAudioElement)
  })
})
