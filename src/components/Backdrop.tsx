// Fondo (overlay) de cierre para modales y hojas.
// Usa un <button> nativo en vez de <div role="button"> para cumplir accesibilidad
// (teclado + foco) sin activar los avisos de "prefer tag over role" (Sonar S6819/S6848).
// Reemplaza el patrón `<div className="absolute inset-0 bg-black/XX" onClick={onClose} />`.

type BackdropProps = {
  onClose: () => void
  /** Clases del overlay. Incluye el color de fondo, p. ej. "absolute inset-0 bg-black/60". */
  className?: string
  /** Etiqueta accesible del control de cierre. */
  label?: string
}

export default function Backdrop({ onClose, className = 'absolute inset-0 bg-black/60', label = 'Cerrar' }: BackdropProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={className}
      onClick={onClose}
    />
  )
}
