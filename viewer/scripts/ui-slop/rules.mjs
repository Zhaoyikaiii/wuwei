export const DEP = 'SLOP-DEP-01'
export const TOKEN = 'SLOP-TOKEN-02'
export const DENSITY = 'SLOP-DENSITY-03'
export const LAYOUT = 'SLOP-LAYOUT-04'
export const BOX = 'SLOP-BOX-05'
export const CHROME = 'SLOP-CHROME-06'
export const COPY = 'SLOP-COPY-07'
export const ICON = 'SLOP-ICON-08'
export const ID = 'SLOP-ID-09'
export const PLACEHOLDER = 'SLOP-PLACEHOLDER-10'
export const DIVIDER = 'SLOP-DIVIDER-11'
export const CANVAS = 'SLOP-CANVAS-12'
export const META = 'SLOP-META-13'
export const ACTIONS = 'SLOP-ACTIONS-14'
export const tokenFile = 'viewer/src/styles/tokens.css'
export const tokenName = /^--(?:(?:aui-|ui-[a-z0-9]+-)[a-z0-9][\w-]*|wuwei-accent|font-mono)$/
export const colorFix = 'Use var(--aui-ink) or a scoped var(--ui-<prefix>-<name>). Define literal colors in ' + tokenFile + '.'
export const densityFix = 'Remove the blur or heavy shadow. Use whitespace and var(--aui-radius) on controls.'
export const widthFix = 'Set container-type: inline-size on the parent and use @container for width breakpoints.'

export function dependency(specifier, offset, report) {
  const name = specifier.replace(/^(?:npm:|~)/, '')
  if (/^(?:@radix-ui\/[^/]+|radix-ui|vaul|cmdk|class-variance-authority|tailwind-merge)(?:[/@]|$)/.test(name)) {
    report(DEP, offset, 'dependency', specifier,
      'Remove the package and its imports. Use a self-contained React component with native browser APIs.')
  }
}

const palette = /^(?:bg|text|border(?:-[xysetblr])?|outline|divide|ring(?:-offset)?|shadow|inset-shadow|drop-shadow|text-shadow|from|via|to|fill|stroke|decoration|placeholder|accent|caret)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-|\/|$)/
const largeUtility = /^(?:rounded(?:-[trblse]{1,2})?-(?:[2-9]|\d{2,})xl|(?:drop-|inset-|text-)?shadow-(?:lg|(?:\d+)?xl))(?:\/\d+)?$/
const surfaceUtility = /^(?:rounded(?:-[trblse]{1,2})?|(?:drop-|inset-|text-)?shadow|ease)(?:-(?:xs|sm|md|lg|xl|full|inner|in|out|in-out|\[.+\]|\(.+\)))?$/
const arbitraryPaint = /^(?:bg|text|border|fill|stroke|ring|outline|from|via|to)-\[(?:color:)?(.+)\](?:\/\d+)?$/

export function utilities(text, start, report) {
  for (const m of text.matchAll(/\S+/g)) {
    // Strip responsive/state variants and important modifiers, preserving colons in arbitrary values.
    const word = m[0].replace(/^(?:(?:[\w-]*\[[^\]]+\]|[\w-]+):)+/, '').replace(/^!|!$/g, '')
    const radius = /^rounded(?:-[trblse]{1,2})?-\[([\d.]+)(px|r?em)\]$/.exec(word)
    const paint = arbitraryPaint.exec(word)?.[1]
    if (largeUtility.test(word) || (radius && pixels(radius[1], radius[2]) >= 16) ||
        /^backdrop-blur(?:-|$)/.test(word) && word !== 'backdrop-blur-none') {
      report(DENSITY, start + m.index, 'utility', m[0], densityFix)
    } else if (palette.test(word) || /^bg-(?:gradient|linear|radial|conic)(?:-|$)/.test(word) ||
        paint && (/^(?:#|(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)\()/i.test(paint) ||
          paint.startsWith('var(') && !tokenName.test(paint.slice(4, -1)))) {
      report(TOKEN, start + m.index, 'palette', m[0], colorFix)
    } else if (surfaceUtility.test(word)) {
      const variable = /(?:var\(|-\()(--[\w-]+)\)\]?$/.exec(word)
      if (!variable || !tokenName.test(variable[1])) {
        report(TOKEN, start + m.index, 'utility', m[0], 'Use a scoped CSS rule with an --aui-* or --ui-<prefix>-* radius, shadow or easing.')
      }
    }
  }
}

export function pixels(value, unit) {
  if (unit === 'px' || unit === '') return Number(value)
  if (unit === 'rem' || unit === 'em') return Number(value) * 16
  return 0
}

const numericPart = /(?:^|[-_])(?:timers?|time|timestamps?|countdowns?|durations?|elapsed|latency|metrics?|stats?|kpis?|counts?|counters?|tokens|costs?|percent(?:age)?s?|totals?|coordinates?|fps|trend-value|token-(?:usage|budget|spent|consumption|value|remaining))(?:[-_]|$)/i

// A base selector may be split across stylesheets. A hover-only declaration cannot satisfy it.
export function numericClasses() {
  const classes = new Map()
  return {
    add(name, offset, report, {defined = false, stable = false} = {}) {
      const normalized = name.replace(/([a-z])([A-Z])/g, '$1-$2')
      if (!numericPart.test(normalized) && !/^(?:token|(?:.*[-_])?usage(?:[-_]value)?)$/i.test(normalized)) return
      const prev = classes.get(name)
      if (stable && defined) classes.set(name, {stable: true})
      else if (!prev?.stable && (!prev || defined && !prev.defined) && (defined || !stable)) {
        classes.set(name, {defined, offset, report})
      }
    },
    finish() {
      for (const [name, entry] of classes) {
        if (!entry.stable) entry.report(LAYOUT, entry.offset, 'numeric', '.' + name,
          'Declare font-variant-numeric: tabular-nums or font-family: var(--aui-font-mono) on .' + name + '.')
      }
    },
  }
}
