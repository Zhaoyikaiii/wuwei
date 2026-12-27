import DOMPurify from 'dompurify'
import highlight from 'highlight.js/lib/common'
import {Marked} from 'marked'
import {memo, useMemo} from 'react'
import {lex} from './markdown'

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function highlighted(text: string, language: string) {
  const lang = language.toLowerCase().split(/\s/)[0]
  if (text.length > 150000 || !highlight.getLanguage(lang)) return escape(text)
  return highlight.highlight(text, {language: lang, ignoreIllegals: true}).value
}

// Keep this renderer local. Activity can contain untrusted HTML and remote
// media, and should never resolve note embeds or run interactive diagrams.
const markdown = new Marked({
  extensions: ['wiki', 'formula'].map(name => ({name, renderer: token => escape(token.raw)})),
  renderer: {
    html: token => escape(token.raw),
    image: token => escape(token.text),
    paragraph({raw, tokens}) {
      return '<p>' + (raw.match(/^ +/)?.[0] ?? '') + this.parser.parseInline(tokens) + '</p>'
    },
    link({href, tokens, autolink}) {
      const label = this.parser.parseInline(tokens)
      if (!/^https?:\/\//i.test(href)) return label
      // GFM bare URLs can absorb the rest of a Chinese sentence.
      const end = autolink ? href.search(/[，。；！？、）]/) : -1
      const url = end < 0 ? href : href.slice(0, end)
      return '<a href="' + escape(url) + '" target="_blank" rel="noopener noreferrer">' +
        (end < 0 ? label : escape(url)) + '</a>' + (end < 0 ? '' : escape(href.slice(end)))
    },
    code: ({text, lang}) => '<pre><code class="hljs">' + highlighted(text, lang ?? '') + '</code></pre>',
  },
})

export const ConsoleMarkdown = memo(function ConsoleMarkdown({text}: {text: string}) {
  const html = DOMPurify.sanitize(markdown.parser(lex(text)), {
    ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'blockquote', 'pre',
      'code', 'span', 'a', 'ol', 'ul', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'start'],
  })
  return <div className="console-markdown" dangerouslySetInnerHTML={{__html: html}} />
})

function toolCode(text: string, language?: string) {
  if (!language) return highlight.highlightAuto(text, ['json', 'diff', 'bash', 'javascript', 'python', 'go']).value
  // Bash treats an entire here-document as a string. Give embedded scripts
  // their own grammar, including partial scripts cut off by the provider.
  const script = language === 'bash' && text.match(/^((?:node|python3?)\b[^\n]*<<\s*['"]?(\w+)['"]?\s*\n)/)
  if (!script) return highlighted(text, language)
  const body = text.slice(script[0].length)
  const end = body.split('\n').indexOf(script[2])
  const code = end < 0 ? body : body.split('\n').slice(0, end).join('\n')
  return highlighted(script[0], 'bash') + highlighted(code, text.startsWith('node') ? 'javascript' : 'python') +
    highlighted(body.slice(code.length), 'bash')
}

export function ConsoleCode({text, language, error}: {text: string; language?: string; error?: boolean}) {
  const html = useMemo(() => toolCode(text, language), [text, language])
  return <pre data-error={error}><code className="hljs" dangerouslySetInnerHTML={{__html: html}} /></pre>
}
