// Motor de crossfade en tiempo real.
//
// Reemplaza el enfoque de "hornear" una ventana de pistas a un único WAV crudo en
// memoria. Ese diseño costaba ~176 KB/s (10 MB por minuto de audio), y aunque el WAV
// se respalda en disco vía Blob, mantenerlo vivo mientras suena terminaba matando la
// PWA en iPhone: pantalla blanca a mitad de clase. Ver [[Crossfade continuo]].
//
// Aquí no se decodifica, no se mezcla y no se genera ningún buffer: se reproducen los
// archivos tal cual en dos elementos <audio> y el crossfade sale de rampas de volumen.
// Consumo de RAM del motor: cero más allá de lo que el navegador ya usa para reproducir.
//
//
// ── Por qué es híbrido y no un simple crossfade de dos elementos ──────────────────
//
// Dos elementos sonando a la vez es lo correcto en primer plano, y es exactamente lo
// que iOS NO permite con la pantalla bloqueada. Está documentado y probado en device
// (ver [[iOS PWA - Audio en lockscreen]], "Intento fallido 2026-07-29"):
//
//   1. Solo UN elemento reproduciendo mantiene viva la app bloqueada. Tocar el elemento
//      pasivo (load/play) le roba la media session al que suena → la música se detiene
//      por completo, que es peor que el bug que se quería arreglar.
//   2. Pausar el saliente antes de que resuelva el play() del entrante libera la sesión
//      de audio: el entrante arranca mudo.
//
// Por eso el motor tiene DOS estrategias y elige sola según la superficie:
//
//   FOREGROUND → 'overlap': crossfade real. Ambos elementos suenan, se cruzan las
//                rampas. Cero hueco, cero RAM.
//   BACKGROUND → 'sequential': un solo elemento. Se hace fade-out del saliente, y el
//                entrante entra con fade-in en el MISMO elemento. Hay un empalme, pero
//                la música nunca se detiene y la sesión de audio nunca se pierde.
//
// El modo se decide al ARRANCAR la transición y no se cambia a mitad: si el usuario
// bloquea la pantalla durante un cruce, terminar en el modo que empezó es correcto —
// conmutar a mitad es justamente lo que rompe la sesión.
//
//
// ── Diseño ────────────────────────────────────────────────────────────────────────
//
// El módulo es puro y sin estado global: no importa el store, no lee `document` por su
// cuenta y no crea elementos. Todo lo que necesita entra por `EngineDeps`. Eso es lo
// que lo hace testeable sin device (ver crossfadeEngine.test.ts) — el fallo original
// solo se reproducía en un iPhone, y esa es la razón por la que se coló.

/** Curva de igual potencia: mantiene el volumen percibido constante durante el cruce.
 *  Una rampa lineal en ambos lados produce un bache audible en el medio, porque dos
 *  señales no correlacionadas suman en potencia (√), no en amplitud. */
export const equalPowerFadeIn = (t: number): number => Math.sin(clamp01(t) * Math.PI * 0.5)
export const equalPowerFadeOut = (t: number): number => Math.cos(clamp01(t) * Math.PI * 0.5)

/** En 'sequential' no hay solape, así que la suma de potencias no aplica: la curva de
 *  igual potencia dejaría el volumen alto casi hasta el final y el corte se notaría.
 *  Estas son ligeramente cóncavas, que es lo que suena natural sin solape. */
export const sequentialFadeOut = (t: number): number => Math.pow(1 - clamp01(t), 1.35)
export const sequentialFadeIn = (t: number): number => 1 - Math.pow(1 - clamp01(t), 1.25)

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

export type EngineId = 'A' | 'B'
export type TransitionMode = 'overlap' | 'sequential'

export type EngineDeps = {
  /** Los dos elementos <audio>. El motor nunca los crea ni los destruye. */
  elements: Record<EngineId, HTMLAudioElement>
  /** true cuando la app está oculta (pantalla bloqueada o app en background).
   *  Se inyecta en vez de leer `document.hidden` para poder testearlo. */
  isHidden: () => boolean
  /** true en iOS. Fuera de iOS el solape funciona incluso oculto. */
  isIOS: () => boolean
  /** Reloj monotónico en ms. Inyectado para poder avanzar el tiempo en tests. */
  now: () => number
  /** Diagnóstico. Opcional: el motor funciona sin él. */
  log?: (tag: string, data?: Record<string, unknown>) => void
  /** Volumen maestro del usuario (0..1). Las rampas se escalan por este valor, así
   *  un fade nunca sube por encima de lo que el usuario pidió. */
  masterVolume?: () => number
  /**
   * Cómo aplicar la ganancia. Por defecto se escribe `element.volume`, que es lo que
   * hace falta para testear.
   *
   * El store inyecta el suyo porque su `setEngineVolume` sabe dos cosas que el motor
   * no tiene por qué saber: que puede haber un grafo de WebAudio por medio, y que en
   * iOS oculto NO se debe bajar a 0 exacto (silenciar del todo tumba el pipeline de
   * audio; se deja un piso de 0.0001).
   */
  applyGain?: (engine: EngineId, gain: number) => void
}

export type TransitionRequest = {
  /** Motor que está sonando ahora. */
  from: EngineId
  /** Duración del cruce en segundos, ya resuelta por el llamador. */
  durationSec: number
  /** Prepara el elemento entrante (asignar src, seek, etc). Debe resolver cuando el
   *  elemento esté listo para sonar. El motor NO decide de dónde sale el audio. */
  prepareIncoming: (engine: EngineId, element: HTMLAudioElement) => Promise<void>
  /**
   * Solo para `sequential`: cuánto debe durar el fade-OUT antes de cambiar la fuente.
   *
   * Existe porque en ese modo el cambio de fuente **corta** la pista saliente, así que
   * tiene que caer justo cuando la canción se acaba. Si no se pasa, se reparte la
   * duración a la mitad — y entonces el corte llega `durationSec/2` antes de tiempo y se
   * oye como un salto de pista ("se pasó a la siguiente de golpe").
   *
   * El llamador conoce el tiempo REAL que le queda a la pista; el motor no.
   */
  fadeOutSec?: number
  /**
   * Fuerza el modo `overlap` aunque estemos ocultos en iOS.
   *
   * Solo debe pasarlo quien ya comprobó que el elemento entrante está CARGADO y
   * SONANDO. En ese caso no hay que abrir ninguna fuente, que es lo único que iOS no
   * tolera en background — y `sequential` sería activamente dañino, porque reasignaría
   * `src` al elemento que suena y cortaría el audio.
   */
  forceOverlap?: boolean
}

export type TransitionResult = {
  /** Motor que quedó sonando. */
  active: EngineId
  mode: TransitionMode
  /** false si la transición fue abortada (cancel(), o error al preparar). */
  completed: boolean
}

/** Cada cuánto se actualizan las rampas. 50 ms (20 Hz) es imperceptible para un fade y
 *  es un orden de magnitud más barato que hacerlo por frame. Importa: esto corre en
 *  teléfonos que además están decodificando audio. */
const RAMP_TICK_MS = 50

/** Por debajo de esto un crossfade no se percibe como tal y solo agrega riesgo de
 *  empalme. Coincide con MIN_EFFECTIVE_CROSSFADE_SEC del store. */
const MIN_TRANSITION_SEC = 0.35

/** iOS ignora `volume` en elementos multimedia: la propiedad se asigna pero no tiene
 *  efecto, el volumen lo controla el usuario con los botones físicos. Detectarlo
 *  importa porque en ese caso una rampa es una mentira silenciosa — el fade no se oye
 *  y el resultado es un corte seco. Aquí se resuelve por capacidad, no por user-agent. */
export const detectVolumeControl = (element: HTMLAudioElement): boolean => {
  try {
    const original = element.volume
    element.volume = 0.5
    const supported = Math.abs(element.volume - 0.5) < 0.01
    element.volume = original
    return supported
  } catch {
    return false
  }
}

export class CrossfadeEngine {
  private readonly deps: EngineDeps
  private activeEngine: EngineId = 'A'
  private transition: ActiveTransition | null = null
  /** Se incrementa en cada transición y cancelación. Un tick o un await que pertenece
   *  a una transición vieja compara contra esto y se descarta. Sin este nonce, dos
   *  transiciones encimadas (usuario saltando pistas rápido) se pisan las rampas y
   *  dejan un elemento en volumen 0 para siempre. */
  private nonce = 0
  private volumeControlSupported: boolean | null = null

  constructor(deps: EngineDeps) {
    this.deps = deps
  }

  getActiveEngine(): EngineId {
    return this.activeEngine
  }

  getActiveElement(): HTMLAudioElement {
    return this.deps.elements[this.activeEngine]
  }

  getIdleEngine(): EngineId {
    return this.activeEngine === 'A' ? 'B' : 'A'
  }

  isTransitioning(): boolean {
    return this.transition !== null
  }

  /** Fija cuál motor está sonando sin hacer transición. Lo usa el store cuando arranca
   *  una reproducción desde cero. Cancela lo que haya en curso y reasienta volúmenes. */
  setActiveEngine(engine: EngineId): void {
    // El orden importa: `cancel()` reasienta los volúmenes leyendo `activeEngine`, así
    // que el campo tiene que estar ya actualizado o dejaría audible al motor saliente.
    this.activeEngine = engine
    this.cancel('set-active')
  }

  /**
   * Adopta el motor entrante SIN tocar volúmenes ni cancelar nada.
   *
   * Existe porque el store hace su propio swap al terminar un cruce y necesita que el
   * motor quede alineado. Usar `setActiveEngine` ahí sería un bug: su `cancel()` pone
   * el ocioso a ganancia 0, y en ese instante el "ocioso" todavía es —para el motor—
   * el elemento que acaba de quedar sonando, así que silenciaría la pista entrante.
   */
  adoptActiveEngine(engine: EngineId): void {
    this.activeEngine = engine
  }

  /** Decide el modo. Es la regla central del motor y por eso está expuesta y testeada:
   *  el solape solo es seguro si NO estamos ocultos en iOS. */
  resolveMode(forceOverlap = false): TransitionMode {
    // `forceOverlap` lo pasa quien YA verificó que el elemento entrante está cargado y
    // sonando. Ahí el solape es seguro incluso oculto: lo que iOS castiga es CARGAR una
    // fuente en background, no reproducir una que ya estaba lista.
    //
    // Sin esta salida, el motor imponía `sequential` aunque el llamador hubiera
    // preparado todo — y `sequential` reasigna `src` al elemento que suena, matando la
    // reproducción del entrante que ya había arrancado.
    if (forceOverlap) return 'overlap'
    if (this.deps.isIOS() && this.deps.isHidden()) return 'sequential'
    return 'overlap'
  }

  /**
   * ¿Se puede hacer una rampa de volumen en este dispositivo?
   *
   * Cuando el consumidor inyecta `applyGain`, la respuesta es SÍ sin sondear nada: ese
   * hook sabe aplicar ganancia por vías que el elemento no expone (un grafo de WebAudio,
   * por ejemplo).
   *
   * Sondear `element.volume` sería una trampa en iOS: ahí la propiedad es de solo
   * lectura —el volumen lo manda el usuario con los botones físicos— así que la
   * detección da `false` y el motor degradaría a corte seco **justo en el dispositivo
   * donde el crossfade importa**. Ese fue exactamente el fallo reportado: "pasan normal,
   * como si no tuviese crossfade".
   */
  private canFade(): boolean {
    if (this.deps.applyGain) return true
    if (this.volumeControlSupported === null) {
      this.volumeControlSupported = detectVolumeControl(this.deps.elements.A)
    }
    return this.volumeControlSupported
  }

  private master(): number {
    return clamp01(this.deps.masterVolume?.() ?? 1)
  }

  private applyGain(engine: EngineId, gain: number): void {
    const element = this.deps.elements[engine]
    const value = clamp01(gain) * this.master()
    try {
      // `muted` se limpia siempre: Safari a veces deja elementos mudos tras varias
      // transiciones aunque el volumen sea correcto.
      element.muted = false
      if (this.deps.applyGain) {
        this.deps.applyGain(engine, value)
        return
      }
      element.volume = value
    } catch {
      // Un elemento desmontado puede lanzar. No es motivo para abortar el fade.
    }
  }

  private log(tag: string, data?: Record<string, unknown>): void {
    this.deps.log?.(tag, data)
  }

  /**
   * Ejecuta una transición al motor ocioso.
   *
   * Resuelve cuando el cruce terminó (o fue abortado). Es seguro llamarla mientras hay
   * otra transición en curso: la anterior se cancela y el volumen queda consistente.
   */
  async transitionTo(request: TransitionRequest): Promise<TransitionResult> {
    const mode = this.resolveMode(request.forceOverlap)
    const incoming: EngineId = request.from === 'A' ? 'B' : 'A'
    const durationSec = Math.max(0, request.durationSec)

    this.cancel('superseded')
    const session = ++this.nonce

    // Una transición demasiado corta —o sin control de volumen— se resuelve como corte
    // limpio. Fingir una rampa que no se oye es peor: agrega latencia sin beneficio.
    if (durationSec < MIN_TRANSITION_SEC || !this.canFade()) {
      return this.hardSwitch(request, incoming, session, mode, durationSec)
    }

    return mode === 'overlap'
      ? this.runOverlap(request, incoming, session, durationSec)
      : this.runSequential(request, incoming, session, durationSec)
  }

  /** Cambio sin cruce. También es el camino de degradación de todo lo demás. */
  private async hardSwitch(
    request: TransitionRequest,
    incoming: EngineId,
    session: number,
    mode: TransitionMode,
    durationSec: number,
  ): Promise<TransitionResult> {
    this.log('xfade:hard-switch', { from: request.from, to: incoming, durationSec, mode })
    const outgoingElement = this.deps.elements[request.from]
    const incomingElement = this.deps.elements[incoming]

    // En sequential se reutiliza el elemento que ya tiene la sesión de audio, así que
    // no hay nada que preparar aparte. En overlap sí hay un elemento distinto.
    const target = mode === 'sequential' ? request.from : incoming
    const targetElement = mode === 'sequential' ? outgoingElement : incomingElement

    try {
      await request.prepareIncoming(target, targetElement)
    } catch (error) {
      this.log('xfade:prepare-fail', { engine: target, error: String(error) })
      return { active: this.activeEngine, mode, completed: false }
    }
    if (session !== this.nonce) return { active: this.activeEngine, mode, completed: false }

    this.applyGain(target, 1)
    if (mode === 'overlap') {
      this.silenceAndPause(request.from)
    }
    this.activeEngine = target
    return { active: target, mode, completed: true }
  }

  /**
   * Crossfade real: ambos elementos suenan y las rampas se cruzan.
   *
   * El orden importa. El entrante se prepara y arranca a volumen 0 ANTES de tocar el
   * saliente, para que nunca haya un instante sin audio: si el saliente se baja primero
   * y el entrante tarda en arrancar, ese hueco es audible.
   */
  private async runOverlap(
    request: TransitionRequest,
    incoming: EngineId,
    session: number,
    durationSec: number,
  ): Promise<TransitionResult> {
    const outgoing = request.from
    const incomingElement = this.deps.elements[incoming]

    this.applyGain(incoming, 0)
    try {
      await request.prepareIncoming(incoming, incomingElement)
    } catch (error) {
      this.log('xfade:prepare-fail', { engine: incoming, error: String(error) })
      return { active: this.activeEngine, mode: 'overlap', completed: false }
    }
    if (session !== this.nonce) return { active: this.activeEngine, mode: 'overlap', completed: false }

    this.log('xfade:start', { mode: 'overlap', from: outgoing, to: incoming, durationSec })

    await this.runRamp(session, durationSec, (t) => {
      this.applyGain(incoming, equalPowerFadeIn(t))
      this.applyGain(outgoing, equalPowerFadeOut(t))
    })
    if (session !== this.nonce) return { active: this.activeEngine, mode: 'overlap', completed: false }

    this.applyGain(incoming, 1)
    this.silenceAndPause(outgoing)
    this.activeEngine = incoming
    this.log('xfade:done', { mode: 'overlap', active: incoming })
    return { active: incoming, mode: 'overlap', completed: true }
  }

  /**
   * Un solo elemento: fade-out, cambio de fuente, fade-in. El MISMO elemento en los dos
   * tramos, que es lo único que iOS permite con la pantalla bloqueada.
   *
   * `prepareIncoming` recibe el elemento que está sonando: reasignarle `src` aborta la
   * reproducción en el acto (media load algorithm), por eso se hace con el volumen ya
   * en 0 — así el empalme cae en silencio y no se oye un corte.
   */
  private async runSequential(
    request: TransitionRequest,
    incoming: EngineId,
    session: number,
    durationSec: number,
  ): Promise<TransitionResult> {
    const engine = request.from
    const element = this.deps.elements[engine]
    // El fade-out debe terminar cuando la pista se acaba, porque cambiar la fuente la
    // corta. Si el llamador dice cuánto le queda, se usa eso; si no, se reparte a la
    // mitad (que es lo correcto cuando no hay un final que respetar, p. ej. un salto
    // manual de pista).
    const fadeOutSec = Math.max(0, request.fadeOutSec ?? durationSec / 2)
    const fadeInSec = Math.max(0, durationSec - fadeOutSec) || durationSec / 2

    this.log('xfade:start', { mode: 'sequential', engine, durationSec, fadeOutSec })

    await this.runRamp(session, fadeOutSec, (t) => {
      this.applyGain(engine, sequentialFadeOut(t))
    })
    if (session !== this.nonce) return { active: this.activeEngine, mode: 'sequential', completed: false }

    this.applyGain(engine, 0)
    try {
      await request.prepareIncoming(engine, element)
    } catch (error) {
      this.log('xfade:prepare-fail', { engine, error: String(error) })
      // Recuperar el volumen es obligatorio: si falla la preparación y el elemento
      // queda en 0, el usuario se queda sin audio sin ninguna señal de error.
      this.applyGain(engine, 1)
      return { active: this.activeEngine, mode: 'sequential', completed: false }
    }
    if (session !== this.nonce) return { active: this.activeEngine, mode: 'sequential', completed: false }

    await this.runRamp(session, fadeInSec, (t) => {
      this.applyGain(engine, sequentialFadeIn(t))
    })
    if (session !== this.nonce) return { active: this.activeEngine, mode: 'sequential', completed: false }

    this.applyGain(engine, 1)
    // El motor activo NO cambia: se reusó el mismo elemento. `incoming` queda sin usar
    // a propósito, y el idle se deja limpio para que no retenga un blob viejo.
    this.silenceAndPause(incoming)
    this.activeEngine = engine
    this.log('xfade:done', { mode: 'sequential', active: engine })
    return { active: engine, mode: 'sequential', completed: true }
  }

  /** Corre una rampa basada en reloj, no en cantidad de ticks. Un `setInterval` en un
   *  teléfono ocupado se atrasa; contar ticks haría que el fade durara más de lo pedido
   *  y se desincronizara del final de la canción. Con reloj, un tick perdido solo salta
   *  un valor de la curva. */
  private runRamp(session: number, durationSec: number, apply: (t: number) => void): Promise<void> {
    const durationMs = Math.max(0, durationSec * 1000)
    if (durationMs === 0) {
      apply(1)
      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      const startedAt = this.deps.now()
      apply(0)

      const timer = setInterval(() => {
        if (session !== this.nonce) {
          clearInterval(timer)
          resolve()
          return
        }
        const elapsed = this.deps.now() - startedAt
        const t = clamp01(elapsed / durationMs)
        apply(t)
        if (t >= 1) {
          clearInterval(timer)
          this.transition = null
          resolve()
        }
      }, RAMP_TICK_MS)

      this.transition = { session, timer, resolve }
    })
  }

  /** Deja el elemento en silencio y pausado. No se le quita el `src` aquí: liberar el
   *  blob es responsabilidad del store, que sabe si el elemento va a reusarse enseguida
   *  y si es seguro llamar load() en la superficie actual. */
  private silenceAndPause(engine: EngineId): void {
    const element = this.deps.elements[engine]
    try {
      element.pause()
    } catch {
      // Ídem applyGain: un elemento desmontado no debe abortar la transición.
    }
    this.applyGain(engine, 0)
  }

  /**
   * Aborta la transición en curso y deja el volumen consistente.
   *
   * Se llama en pause, en salto manual de pista y al desmontar. Sin esto, una rampa
   * huérfana sigue escribiendo `volume` sobre una pista que ya no le corresponde.
   */
  cancel(reason = 'cancel'): void {
    const current = this.transition
    this.nonce++
    if (current) {
      clearInterval(current.timer)
      this.transition = null
      this.log('xfade:cancel', { reason })
    }
    // El motor activo vuelve a volumen pleno; el ocioso a 0. Se hace SIEMPRE, haya o no
    // transición viva: es el único estado en el que una cancelación no puede dejar audio
    // fantasma ni silencio inexplicable, y `setActiveEngine` depende de ello para
    // reasentar los volúmenes cuando se cambia de motor sin cruce.
    this.applyGain(this.activeEngine, 1)
    this.applyGain(this.getIdleEngine(), 0)
    current?.resolve()
  }

  /** Reaplica el volumen maestro sin tocar una transición en curso. Lo usa el store
   *  cuando el usuario mueve el slider de volumen. */
  syncMasterVolume(): void {
    if (this.transition) return
    this.applyGain(this.activeEngine, 1)
    this.applyGain(this.getIdleEngine(), 0)
  }
}

type ActiveTransition = {
  session: number
  timer: ReturnType<typeof setInterval>
  resolve: () => void
}
