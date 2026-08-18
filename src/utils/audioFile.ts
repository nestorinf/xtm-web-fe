// Validación de archivos de audio subidos. Regla de producto: SOLO se aceptan MP3 en todos
// los flujos de agregar pista / canción local (playlists subidas y álbumes DJ). Ningún otro
// formato puede entrar. El backend valida lo mismo en multer como segunda barrera.

/** MIME types que un navegador puede asignar a un MP3 según el SO/origen del archivo. */
const MP3_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/x-mp3',
  'audio/mpeg3',
  'audio/x-mpeg-3',
])

/**
 * ¿El archivo es un MP3 aceptable?
 *
 * Se acepta si la extensión es `.mp3` O el MIME type es de la familia MP3. Con "O" y no "Y" a
 * propósito: iOS/Safari a veces entrega `type` vacío para un `.mp3` legítimo, y otros orígenes
 * dan un MIME correcto con un nombre sin extensión. Exigir ambas cosas rechazaría archivos
 * válidos. El backend hace la comprobación estricta final.
 */
export const isMp3File = (file: File): boolean => {
  const nameIsMp3 = /\.mp3$/i.test(file.name)
  const typeIsMp3 = MP3_MIME_TYPES.has((file.type || '').toLowerCase())
  return nameIsMp3 || typeIsMp3
}

/** Valor de `accept` para los `<input type="file">` de subida de audio: solo MP3. */
export const MP3_ACCEPT_ATTR = '.mp3,audio/mpeg'
