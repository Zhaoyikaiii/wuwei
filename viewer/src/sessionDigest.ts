import type {SessionReport} from './mygo'
import {tr} from './i18n.ts'

function topic(text: string) {
  if (/下一步|待办|建议|需(?:要)?跟进|仍需|next steps?|todo|follow.up/i.test(text)) return 2
  if (/未通过|失败|风险|阻塞|尚未|未解决|无法|blocked|failed|unresolved|risk/i.test(text)) return 1
  return 0
}

function plain(text: string) {
  return text.replace(/[\r\n]+/g, ' ').replace(/[<>[\]]/g, '').trim()
}

export function sessionPoints(rows: SessionReport[]) {
  const points = new Map<string, Set<string>>()
  for (const row of rows) {
    const source = (row.machine || tr('本机')) + ' · ' + plain(row.title)
    for (const line of row.highlights || []) {
      const text = plain(line)
      if (!text) continue
      const sources = points.get(text) || new Set<string>()
      sources.add(source)
      points.set(text, sources)
    }
  }
  return [tr('进展与结论'), tr('风险与阻塞'), tr('下一步')].map((title, i) => ({
    title, lines: [...points].filter(([text]) => topic(text) === i).map(([text, sources]) => ({text, source: [...sources].join('、')})),
  })).filter(section => section.lines.length > 0)
}

export function sessionDigest(sections: ReturnType<typeof sessionPoints>, selected: Set<string>) {
  return sections.map(({title, lines}) => {
    const items = lines.filter(line => selected.has(line.text)).map(({text, source}) => '- ' + text + '  \n  — ' + source)
    return items.length ? '### ' + title + '\n\n' + items.join('\n') : ''
  }).filter(Boolean).join('\n\n')
}
