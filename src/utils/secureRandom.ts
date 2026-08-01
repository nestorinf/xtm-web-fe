// Utilidades de aleatoriedad basadas en Web Crypto (crypto.getRandomValues).
// Reemplazan usos de Math.random() para IDs locales y selección de índices,
// evitando el aviso de PRNG inseguro (Sonar S2245) sin cambiar el comportamiento.
// crypto.getRandomValues está disponible en todo navegador que ejecuta la PWA.

const getRandomValues = (buf: Uint32Array): Uint32Array => {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (!c?.getRandomValues) {
    throw new Error('Web Crypto API (crypto.getRandomValues) no disponible')
  }
  return c.getRandomValues(buf)
}

/**
 * Entero aleatorio uniforme en [0, max). Devuelve 0 si max <= 0.
 */
export const randomInt = (max: number): number => {
  if (!Number.isFinite(max) || max <= 0) return 0
  // Rechazo de módulo para mantener uniformidad.
  const bound = Math.floor(0x100000000 / max) * max
  const buf = new Uint32Array(1)
  let v = 0
  do {
    getRandomValues(buf)
    v = buf[0]
  } while (v >= bound)
  return v % max
}

/**
 * Elige un elemento aleatorio de un array (uniforme). Devuelve undefined si está vacío.
 */
export const randomChoice = <T>(arr: readonly T[]): T | undefined => {
  if (!arr.length) return undefined
  return arr[randomInt(arr.length)]
}

/**
 * Sufijo alfanumérico (base36) de la longitud indicada, equivalente a
 * Math.random().toString(36).slice(2, 2 + len) pero con Web Crypto.
 */
export const randomIdSuffix = (len = 6): string => {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz'
  const buf = new Uint32Array(len)
  getRandomValues(buf)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += chars[buf[i] % chars.length]
  }
  return out
}
