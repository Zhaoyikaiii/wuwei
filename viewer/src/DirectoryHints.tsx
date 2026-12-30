import {useEffect, useId, useRef, useState} from 'react'
import {skipToken, useQuery} from '@tanstack/react-query'
import {agentApi, type HerdrMachine} from './api'
import {Icon} from './Icon'
import {tr} from './i18n'

type Props = {
  machine: HerdrMachine
  value: string
  choose: (path: string) => void
  close: () => void
}

// Resolve the home directory on the destination. Keep drive roots intact
// and never turn a partially typed UNC path into a network request.
function split(path: string, windows: boolean, fallback?: string) {
  const sep = windows ? '\\' : '/'
  // Bare prefixes narrow the same directory shown when the field was empty.
  if (fallback && !path.startsWith('~') && !/[\\/]/.test(path) && !(windows && /^[a-z]:/i.test(path))) {
    path = fallback.replace(/[\\/]+$/, '') + sep + path
  }
  if (windows) {
    path = path.replaceAll('/', sep)
    if (path.startsWith(sep)) return
    if (/^[a-z]:$/i.test(path)) path += sep
  }
  if (path === '~') path = ''
  const i = path.lastIndexOf(sep) + 1
  if (i && !path.startsWith('~' + sep) && !(windows ? /^[a-z]:\\/i.test(path) : path.startsWith('/'))) return
  return {dir:path.slice(0,i) || '~', prefix:path.slice(i), sep}
}

function useDirectoryHints(machine: HerdrMachine | undefined, value: string, fallback?: string) {
  const parts = machine && split(value, machine.os === 'windows', fallback)
  const connection = machine?.local ? 0 : machine?.connected_ms ?? 0
  const connected = machine?.local || (connection > 0 && (!machine?.state || machine.state === 'connected'))
  const request = machine && parts && connected ? {
    machine:machine.local ? '' : machine.name, connected_ms:connection,
    dir:parts.dir, prefix:parts.prefix,
  } : null
  const [settled, setSettled] = useState<string>()
  const enabled = !!request
  useEffect(() => {
    if (!enabled) return
    const timer = setTimeout(() => setSettled(value), 200)
    return () => clearTimeout(timer)
  }, [enabled, value])
  const query = useQuery({
    queryKey:['directory-hints',request],
    queryFn:request ? ({signal}) => agentApi.suggestDirectories(request, signal) : skipToken,
    enabled:enabled && value === settled,
    retry:false, gcTime:0, refetchOnWindowFocus:false,
  })
  if (!parts || !request) return
  const {sep} = parts
  const data = settled === value && !query.isError ? query.data : undefined
  const error = settled === value && !query.isFetching && query.error
  // An inaccessible child should never trap the user in that folder.
  const dir = (data?.dir ?? parts.dir).replace(/[\\/]+$/, '')
  const base = dir + sep
  const parent = dir.slice(0, dir.lastIndexOf(sep) + 1)
  return {data, error, base, parent, sep, retry:query.refetch}
}

function filterRecent(recent: readonly string[] | undefined, value: string): string[] {
  if (!recent?.length) return []
  const norm = (s: string) => s.replaceAll('\\', '/').toLowerCase()
  const needle = norm(value.trim())
  const exact = needle.replace(/\/+$/, '')
  return recent.filter(dir => {
    const candidate = norm(dir)
    if (exact && candidate.replace(/\/+$/, '') === exact) return false
    if (!needle) return true
    return candidate.includes(needle)
  }).slice(0, 6)
}

function DirectoryMenu({hints, recent = [], choose, pickRecent, close, listId, active, placement}: {
  hints?: NonNullable<ReturnType<typeof useDirectoryHints>>
  recent?: string[]
  choose: (path: string) => void
  pickRecent?: (path: string) => void
  close: () => void
  listId?: string
  active?: number
  placement?: 'below' | 'above'
}) {
  const list = useRef<HTMLDivElement>(null)
  const data = hints?.data
  const error = hints?.error
  useEffect(() => {
    if (listId && data && placement !== 'above') list.current?.scrollIntoView({block:'nearest'})
  }, [listId, data, placement])
  const status = !error ? tr('正在查询目录…') : error.message === '请更新目标机器的 hostd 后使用目录提示'
    ? tr('请更新目标机器的 hostd 后使用目录提示') : tr('目录提示不可用，可直接填写绝对路径。')
  return <section className="directory-hints" aria-label={tr('目录提示')} onMouseDown={e => { if (listId) e.preventDefault() }}>
    <div className="directory-hint-bar">
      {hints ? <>
        <button type="button" aria-label={tr('用户主目录')} title={tr('用户主目录')} onClick={() => choose('~' + hints.sep)}><code>~</code></button>
        <button type="button" aria-label={tr('上一级目录')} title={tr('上一级目录')} disabled={!hints.parent} onClick={() => choose(hints.parent)}><Icon name="arrowUp" /></button>
        {data && <button type="button" className="directory-hint-base" title={hints.base} onClick={() => { choose(hints.base); close() }}>
          <code><bdi dir="ltr">{hints.base}</bdi></code>
        </button>}
        {error && <button type="button" onClick={() => void hints.retry()}>{tr('重试')}</button>}
      </> : <span className="directory-hint-title">{tr('常用路径')}</span>}
      <button type="button" onClick={close} aria-label={tr('收起提示')} title={tr('收起提示')}>{listId ? <Icon name="close" /> : tr('收起提示')}</button>
    </div>
    {!hints || data || recent.length > 0 ? <div className="directory-hint-list" ref={list}>
      <div id={listId} role={listId && 'listbox'} aria-label={listId && tr('目录提示')}>
        {recent.length > 0 && <>
          {hints && <span className="directory-hint-heading">{tr('常用路径')}</span>}
          {recent.map((dir, i) => <button key={'recent:' + dir} type="button" className="directory-hint-recent" title={dir}
            id={listId && listId + '-' + i} role={listId && 'option'} aria-selected={listId ? i === active : undefined}
            tabIndex={listId ? -1 : undefined} onClick={() => (pickRecent ?? choose)(dir)}>
            <code><bdi dir="ltr">{dir}</bdi></code>
          </button>)}
        </>}
        {hints && data && data.names.map((name, i) => {
          const idx = recent.length + i
          return <button key={'dir:' + name} type="button" title={name}
            id={listId && listId + '-' + idx} role={listId && 'option'} aria-selected={listId ? idx === active : undefined}
            tabIndex={listId ? -1 : undefined} onClick={() => choose(hints.base + name + hints.sep)}>
            <code>{name}</code>
          </button>
        })}
      </div>
      {hints && !data ? <p role="status">{status}</p>
        : hints && data?.more ? <p>{tr('输入更多字符以缩小范围')}</p>
        : hints && data && !data.names.length && !recent.length && <p role="status">{tr('没有匹配的子目录')}</p>}
    </div> : <p role="status">{status}</p>}
  </section>
}

export function DirectoryHints({machine, value, choose, close}: Props) {
  const hints = useDirectoryHints(machine, value)
  return hints && <DirectoryMenu hints={hints} choose={choose} close={close} />
}

export function DirectoryInput({machine, label, value, placeholder, fallback, recent, placement, compact, disabled, inputClassName, onChange}: {
  machine?: HerdrMachine
  label: string
  value: string
  placeholder: string
  fallback?: string
  recent?: string[]
  placement?: 'below' | 'above'
  compact?: boolean
  disabled?: boolean
  inputClassName?: string
  onChange: (path: string) => void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const matchingRecent = open && !disabled ? filterRecent(recent, value) : []
  const hints = useDirectoryHints(open && !disabled ? machine : undefined, value, fallback)
  const names = hints?.data?.names ?? []
  const options = [
    ...matchingRecent.map(path => ({kind: 'recent' as const, path})),
    ...names.map(name => ({kind: 'dir' as const, path: hints!.base + name + hints!.sep})),
  ]
  const selected = options[active]
  const option = selected ? id + '-' + active : undefined
  const visible = open && !disabled && (!!hints || matchingRecent.length > 0)
  useEffect(() => { if (option) document.getElementById(option)?.scrollIntoView({block:'nearest'}) }, [option])
  function close() {
    setOpen(false)
    setActive(-1)
  }
  function choose(path: string) {
    onChange(path)
    setActive(-1)
    input.current?.focus()
  }
  function pickRecent(path: string) {
    onChange(path)
    close()
    input.current?.focus()
  }
  const field = <input ref={input} className={inputClassName} value={value} disabled={disabled}
    placeholder={placeholder} aria-label={compact ? label : undefined}
    spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off"
    role="combobox" aria-autocomplete="list" aria-expanded={visible && options.length > 0}
    aria-controls={visible && (options.length > 0 || !!hints?.data) ? id : undefined} aria-activedescendant={option}
    onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
    onChange={e => { onChange(e.target.value); setOpen(true); setActive(-1) }} />
  return <div className="launch-directory" data-placement={placement}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close() }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' && visible) {
        e.preventDefault(); e.stopPropagation()
        input.current?.focus()
        close()
      } else if (e.target === input.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        setOpen(true)
        if (!options.length) return
        e.preventDefault()
        setActive(e.key === 'ArrowDown' ? (active + 1) % options.length : (active > 0 ? active : options.length) - 1)
      } else if (e.target === input.current && e.key === 'Enter' && visible) {
        if (!selected) { close(); return }
        e.preventDefault()
        if (selected.kind === 'recent') pickRecent(selected.path)
        else choose(selected.path)
      }
    }}>
    {compact ? field : <label>{label}{field}</label>}
    {visible && <DirectoryMenu hints={hints} recent={matchingRecent} choose={choose} pickRecent={pickRecent}
      close={close} listId={id} active={active} placement={placement} />}
  </div>
}
