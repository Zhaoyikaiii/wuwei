export const defaults = {folder: 'Attachments', font: 16, family: '', leading: 182, width: 760, delay: 900}
export type Preferences = typeof defaults
export const writingLimits = {
  font: [12, 32],
  leading: [120, 240],
  width: [360, 1600],
  delay: [250, 30000],
} as const

export function writingChange(field: keyof Preferences, input: string): Partial<Preferences> | null {
  if (field === 'family') return /^[\p{L}\p{N} ._-]{0,80}$/u.test(input) ? {family: input.trim()} : null
  if (field === 'folder') {
    const folder = input.trim()
    if (folder.split('/').some(part => !part || part === '.' || part === '..') || /[[\]|#\\]/.test(folder)) return null
    return {folder}
  }
  const [min, max] = writingLimits[field]
  const n = Number(input)
  return Number.isInteger(n) && n >= min && n <= max ? {[field]: n} : null
}

const clamp = (v: unknown, field: keyof typeof writingLimits) => {
  const [min, max] = writingLimits[field]
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.round(n))) : defaults[field]
}
export const sanitizePrefs = (raw?: Partial<Preferences> | null): Preferences => ({
  folder: typeof raw?.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : defaults.folder,
  family: typeof raw?.family === 'string' ? writingChange('family', raw.family)?.family ?? '' : '',
  leading: clamp(raw?.leading, 'leading'),
  font: clamp(raw?.font, 'font'),
  width: clamp(raw?.width, 'width'),
  delay: clamp(raw?.delay, 'delay'),
})
