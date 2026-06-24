export const initialOf = (label: string) => (label.trim()[0] || '?').toUpperCase()
export const hueOf = (label: string) => (label.charCodeAt(0) * 47) % 360
