// Vive fuera de `components/TopPromptStack.tsx` a propósito.
//
// React Fast Refresh exige que un módulo de componentes exporte SOLO componentes. Con una
// función suelta al lado, cualquier edición en ese árbol deja de ser un `hmr update` y
// escala a **recarga completa de página** — y como `TopPromptStack` lo importa `App.tsx`,
// escalaba con la app entera. En dev eso se ve como un parpadeo en blanco que corta la
// reproducción, indistinguible de un crash real.
//
// Ya había pasado exactamente igual con `resolveCurrencyAmount` en `PromotionDetailSheet`
// (ver bitácora del 2026-07-27). Misma causa, misma solución: la función no-componente
// se muda a utils.

// Alto que hay que dejar libre arriba del scroll para que los avisos no tapen contenido.
// Los valores son las alturas reales del header + cada tarjeta apilada.
export const topPromptStackOffsetClass = (count: number) => {
  if (count <= 0) return 'pt-[56px]'
  if (count === 1) return 'pt-[122px]'
  if (count === 2) return 'pt-[184px]'
  return 'pt-[246px]'
}
