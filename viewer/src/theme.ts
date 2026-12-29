import {tr} from './i18n.ts'

export const palettes = {
  affect: 'Graphite',
  wuwei: 'Wuwei',
  get silver35() { return tr('银盐 35') },
  github: 'GitHub',
  one: 'One',
  nord: 'Nord',
  solarized: 'Solarized',
} as const

export type Palette = keyof typeof palettes

export function parsePalette(value: string | undefined): Palette {
  return value && Object.hasOwn(palettes, value) ? value as Palette : 'affect'
}

export type Theme = 'system' | 'light' | 'dark'
