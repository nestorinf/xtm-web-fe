// Validación de la foto de perfil (avatar). Regla de producto: máximo 5 MB y solo JPEG/PNG.
// El backend valida lo mismo como segunda barrera.

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/** MIME types aceptados para el avatar. */
const AVATAR_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
]);

/** Valor de `accept` para los `<input type="file">` de foto de perfil. */
export const AVATAR_ACCEPT_ATTR = 'image/jpeg,image/png,.jpg,.jpeg,.png';

export type AvatarValidationError = 'type' | 'size';

/**
 * Valida un archivo de avatar. Devuelve `null` si es válido, o el tipo de error.
 *
 * El tipo se comprueba por MIME O por extensión (algunos navegadores dan `type` vacío para una
 * imagen legítima). El tamaño es un tope duro de 5 MB. El backend hace la comprobación final.
 */
export const validateAvatarFile = (file: File): AvatarValidationError | null => {
  const mimeOk = AVATAR_MIME_TYPES.has((file.type || '').toLowerCase());
  const extOk = /\.(jpe?g|png)$/i.test(file.name || '');
  if (!mimeOk && !extOk) return 'type';
  if (file.size > AVATAR_MAX_BYTES) return 'size';
  return null;
};

/** Mensaje de usuario para cada error de validación de avatar. */
export const avatarValidationMessage = (error: AvatarValidationError): string =>
  error === 'size'
    ? 'La imagen no puede superar los 5MB'
    : 'Solo se permiten imágenes JPEG o PNG';
