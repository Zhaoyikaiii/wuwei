export type SpeechPart = {text: string; final: boolean}

function gap(left: string, right: string) {
  return /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right) ? ' ' : ''
}

const han = /\p{Script=Han}/u
const mark = /[，。！？、；：,.!?;:…\n]/u
const sentence = /[。！？.!?\n]/u
const transition = /^(?:然后|但是|不过|可是|所以|因此|而且|并且|接着|接下来|顺便|比如|例如|如果|要是|再帮我|再把|最后再|同时也)/u
const topic = /^(?:另外(?![一两几的])|请问|你觉得|你能不能|你可以帮我)/u
const greeting = /^(?:你好|阿微|好的|是的|没错|谢谢)$/u
const unfinished = /(?:[把被的和跟与及在给从向到将让要对]|帮我|看看|告诉我|我想知道|检查一下)$/u

function question(line: string) {
  if (/[吗呢]$|^(?:请问|怎么|如何|为什么)/u.test(line)) return true
  // Embedded questions like “帮我查查还有哪些任务” are requests.
  if (/^(?:然后|顺便)?(?:帮我|请|我想|看看|查查|告诉我|如果|要是|记住|记录)/u.test(line)) return false
  return /(?:能不能|有没有|可不可以|是不是|是否|会不会|行不行|好不好|对不对|怎么|为什么|哪[些个位里天儿]|多少|几点|多久|什么|如何|谁)/u.test(line)
}

function separator(left: string, right: string, pause: boolean) {
  if (!left || !right || mark.test(right[0]) || !han.test(left)) return ''
  if (/[吗呢]$/.test(left) && left.length > 1) return '？'
  if (/^[的了吗呢着过]/.test(right)) return ''
  if (greeting.test(left)) return '，'
  // A recognizer may split a noun phrase or even a word across results.
  if (left.length < 3 || unfinished.test(left)) return ''
  if (topic.test(right) || (pause && /^(?:对了|还有一个)/.test(right))) return question(left) ? '？' : '。'
  if (transition.test(right) || (/^(如果|要是|假如)/.test(left) && /^(?:那就|就)/.test(right))) return '，'
  if (!pause || left.length < 4 || right.length < 3) return ''
  if (question(left)) return '？'
  return /[了吧]$/.test(left) || left.length >= 14 ? '。' : '，'
}

// Keep recognized words and punctuation. The browser may return a whole
// paragraph in one result, so also consider transitions inside a result.
function punctuate(text: string, pauses: Set<number>, complete: boolean) {
  let output = '', start = 0, sentenceStart = 0
  for (let i = 0; i < text.length; i++) {
    if (mark.test(text[i])) {
      output += text.slice(start, i + 1)
      start = i + 1
      if (sentence.test(text[i])) sentenceStart = start
      continue
    }
    if (i <= start) continue
    const next = text.slice(i)
    const pause = pauses.has(i) || (han.test(text[i - 1]) && /^[ \t]+\p{Script=Han}/u.test(next))
    if (!pause && !/[吗呢]/.test(text[i - 1]) && !transition.test(next) && !topic.test(next)
      && !/^(?:那就|就(?!是))/.test(next) && !greeting.test(text.slice(start, i))) continue
    const part = text.slice(start, i)
    const right = next.trimStart()
    const punctuation = separator(part.trim(), right, pause)
    if (!punctuation) continue
    output += part.trimEnd() + punctuation
    start = text.length - right.length
    if (sentence.test(punctuation)) sentenceStart = start
    i = start - 1
  }
  output += text.slice(start)
  if (!complete || !/[\p{Script=Han}a-z0-9]$/iu.test(text)) return output
  const last = text.slice(sentenceStart).trimStart()
  if (question(text.slice(start).trimStart()) || /^(?:能不能|可不可以|请问|是否|有没有)/.test(last)) return output + '？'
  return output.length >= 4 ? output + '。' : output
}

export function dictationText(parts: SpeechPart[], before: string, after: string, complete: boolean) {
  const pauses = new Set<number>()
  let text = '', stable = false
  for (const part of parts) {
    if (!part.text.trim()) continue
    if (stable) pauses.add(text.length)
    text += gap(text, part.text) + part.text
    stable = part.final
  }
  if (!text) return ''
  text = text.trimEnd()
  if (han.test(text) && !/^\s*[／/]/.test(before + text) && !/https?:\/\/|`/.test(text)) {
    text = punctuate(text, pauses, (complete || stable) && !after.trim())
  }
  text = text.trim()
  return gap(before, text) + text + gap(text, after)
}
