import type { KeyboardEvent } from 'react'

// Handler de teclado que activa un elemento no interactivo (div/span con onClick)
// al pulsar Enter o Espacio, para cumplir accesibilidad (Sonar S1082) sin cambiar
// el comportamiento táctil/click existente.
export const onActivateKey =
  (handler: (e: KeyboardEvent<HTMLElement>) => void) =>
  (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault()
      handler(e)
    }
  }

// Detiene la propagación también por teclado, para wrappers cuyo onClick solo
// hace stopPropagation (evita que el foco/tecla burbujee al contenedor clicable).
export const stopKey = (e: KeyboardEvent<HTMLElement>) => {
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    e.stopPropagation()
  }
}
