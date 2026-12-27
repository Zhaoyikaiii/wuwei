import {useEffect, useRef, useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {Assistant, type ModelSettings} from './mygo'
import {errorText, readStorage} from './api'
import {getLocale, tr} from './i18n'
import {pageChunks} from './pageTranslation'

export const targets = [
  ['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['en', 'English'], ['ja', '日本語'],
  ['ko', '한국어'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'],
]

type Preferences = {service: 'public' | 'model'; from: string; target: string}
type Config = Preferences & {settings: ModelSettings}
const storageKey = (root: string) => 'wuwei.translation.selection.' + root
const language = (code?: string) => targets.find(([id]) => id === code)?.[1]
const otherLanguage = (target: string) => target === 'en' ? 'zh-CN' : 'en'

function preferences(root: string, settings: ModelSettings): Preferences {
  const saved = readStorage<Partial<Preferences> | null>(storageKey(root), null)
  const service = saved?.service === 'public' || saved?.service === 'model' ? saved.service
    : settings.configured || settings.locked || settings.legacy ? 'model' : 'public'
  const target = saved?.target && language(saved.target) ? saved.target : getLocale()
  const from = saved?.from && language(saved.from) && saved.from !== target ? saved.from : otherLanguage(target)
  return {service, from, target}
}

// Only configuration is shared across cards. Never put selections or results in the query cache.
export const translationKey = (root: string) => ['selection-translation', root] as const
function configQuery(root: string) {
  return {
    queryKey: [...translationKey(root), getLocale()],
    queryFn: async (): Promise<Config> => {
      const settings = await Assistant.settings(root)
      return {...preferences(root, settings), settings}
    },
    staleTime: Infinity, retry: false,
  }
}

export function destination({service, settings, from, target}: Config) {
  const provider = service === 'public' ? 'MyMemory · ' + language(from)
    : settings.configured ? settings.model : tr('辅助模型')
  return provider + ' → ' + language(target)
}

export function useTranslationHint(root: string, enabled: boolean) {
  const {data,isFetching,error,refetch} = useQuery({...configQuery(root), enabled:enabled && !!root})
  if (!enabled || !root) return {hint:tr('翻译选文'), ready:false}
  if (isFetching) return {hint:tr('正在读取…'), ready:false}
  if (error) return {hint:tr('重试') + ' · ' + errorText(error), ready:false, retry:() => void refetch()}
  if (!data) return {hint:tr('翻译选文'), ready:false}
  const hint = tr('翻译选文') + ' · ' + destination(data) +
    (data.service === 'public' ? '\n' + tr('MyMemory 可能长期保存选文，仅用于公开文本。') : '\n' + data.settings.base_url)
  return {hint, ready:true}
}

export function TranslationSettings({root, settings}: {root: string; settings: ModelSettings}) {
  const client = useQueryClient()
  const [prefs, setPrefs] = useState(() => preferences(root, settings))
  const [error, setError] = useState('')
  function save(next: Preferences) {
    try {
      localStorage.setItem(storageKey(root), JSON.stringify(next))
      setPrefs(next)
      setError('')
      void client.invalidateQueries({queryKey: translationKey(root)})
    } catch (e) { setError(tr('设置保存失败 · {0}', errorText(e))) }
  }
  return <section className="settings-section auxiliary-form">
    <h3>{tr('翻译选文')}</h3>
    <label>{tr('翻译服务')}
      <select value={prefs.service} onChange={e => save({...prefs, service:e.target.value === 'model' ? 'model' : 'public'})}>
        <option value="public">{tr('MyMemory · 免密钥')}</option>
        <option value="model">{tr('辅助模型')}</option>
      </select>
    </label>
    <div className="translation-languages">
      {prefs.service === 'public' && <label>{tr('原文语言')}
        <select value={prefs.from} onChange={e => save({...prefs, from:e.target.value})}>
          {targets.map(([id, name]) => <option key={id} value={id} disabled={id === prefs.target}>{name}</option>)}
        </select>
      </label>}
      <label>{tr('目标语言')}
        <select value={prefs.target} onChange={e => {
          const target = e.target.value
          save({...prefs, target, from:target === prefs.from ? prefs.target : prefs.from})
        }}>
          {targets.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    </div>
    <p>{tr('翻译设置按知识库保存在本机。首次发送至 MyMemory 前会请你确认。')}</p>
    <p>{prefs.service === 'public' ? tr('MyMemory 可能长期保存选文，仅用于公开文本。')
      : settings.configured ? tr('发送至 {0}', settings.base_url + ' · ' + settings.model) : tr('请先配置辅助模型。')}</p>
    {error && <div role="alert" className="inline-error">{error}</div>}
  </section>
}

type Translation = {config?: Config; result?: string; error?: string; progress?: string; awaitingConsent?: boolean}
// One acknowledgement per vault for this window. Never persist selected text.
const publicConsent = new Set<string>()

// The result bubble mounts only in response to an explicit toolbar click.
// Freeze its destination for the whole request, including any unfinished chunks.
export function useSelectionTranslation(root: string, source: string) {
  const client = useQueryClient()
  const [state, setState] = useState<Translation>({})
  const [attempt, setAttempt] = useState(0)
  const pending = useRef<{root: string; source: string; config?: Config; parts: string[]}>({root, source, parts:[]})
  useEffect(() => {
    if (pending.current.root !== root || pending.current.source !== source) pending.current = {root, source, parts:[]}
    const job = pending.current
    const controller = new AbortController()
    const {signal} = controller
    async function translate() {
      try {
        const config = job.config ?? await client.fetchQuery<Config>(configQuery(root))
        if (signal.aborted) return
        job.config = config
        const {service, settings, from, target} = config
        const external = service === 'public'
        if (!external && !settings.configured) throw Error(tr('请先配置辅助模型。'))
        if (Array.from(source).length > 16000) throw Error(tr('选文超过 16,000 个字符，请缩短后重试。'))
        if (external && !publicConsent.has(root)) {
          setState({config, awaitingConsent:true})
          return
        }
        const chunks = external && new TextEncoder().encode(source).length > 500 ? pageChunks(source, true) : [source]
        for (let i = job.parts.length; i < chunks.length; i++) {
          setState({config, progress: tr('正在翻译 · {0}/{1}', i + 1, chunks.length)})
          const translated = external
            ? await Assistant.translatePublic.with({signal})(root, from, target, chunks[i])
            : await Assistant.run.with({signal})(root, settings, 'translate', target, chunks[i])
          if (signal.aborted) return
          job.parts.push(translated)
        }
        setState({config, result: job.parts.join('\n\n')})
      } catch (e) {
        if (!signal.aborted) setState({config:job.config, error:errorText(e)})
      }
    }
    const timer = window.setTimeout(() => void translate(), 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [client, root, source, attempt])
  const retry = () => { setState({}); setAttempt(n => n + 1) }
  return {...state, retry, confirm:state.awaitingConsent ? () => { publicConsent.add(root); retry() } : undefined}
}
