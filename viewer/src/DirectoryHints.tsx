import {useEffect, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {webPost, type HerdrMachine} from './api'
import {Icon} from './Icon'
import {tr} from './i18n'

type Suggestions = {dir: string; names: string[]; more: boolean}
type Props = {
  machine: HerdrMachine
  value: string
  choose: (path: string) => void
  close: () => void
}

// Resolve the home directory on the destination. Keep drive roots intact
// and never turn a partially typed UNC path into a network request.
function split(path: string, windows: boolean) {
  const sep = windows ? '\\' : '/'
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

export function DirectoryHints({machine, value, choose, close}: Props) {
  const [settled, setSettled] = useState<string>()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 200)
    return () => clearTimeout(timer)
  }, [value])
  const parts = split(value, machine.os === 'windows')
  const local = !!machine.local
  const request = {
    machine:local ? '' : machine.name, connected_ms:local ? 0 : machine.connected_ms,
    dir:parts?.dir, prefix:parts?.prefix,
  }
  const active = !!parts && (local || !!machine.connected_ms)
  const query = useQuery({
    queryKey:['directory-hints',request],
    queryFn:({signal}) => webPost<Suggestions>('hostd/directories',request,signal),
    enabled:active && value === settled,
    retry:false, gcTime:0, refetchOnWindowFocus:false,
  })
  if (!parts || !active) return null
  const {sep} = parts
  const data = settled === value && !query.isError ? query.data : undefined
  const failed = settled === value && query.isError && !query.isFetching
  // An inaccessible child should never trap the user in that folder.
  const dir = (data?.dir ?? parts.dir).replace(/[\\/]+$/, '')
  const base = dir + sep
  const parent = dir.slice(0, dir.lastIndexOf(sep) + 1)
  return <section className="mobile-hints" aria-label={tr('目录提示')}>
    <div className="mobile-hint-bar">
      <button type="button" aria-label={tr('用户主目录')} onClick={() => choose('~' + sep)}><code>~</code></button>
      <button type="button" aria-label={tr('上一级目录')} disabled={!parent} onClick={() => choose(parent)}><Icon name="arrowUp" /></button>
      {data && <button type="button" className="mobile-hint-base" onClick={() => { choose(base); close() }}>
        <code><bdi dir="ltr">{base}</bdi></code>
      </button>}
      {failed && <button type="button" onClick={() => void query.refetch()}>{tr('重试')}</button>}
      <button type="button" onClick={close}>{tr('收起提示')}</button>
    </div>
    {!data ? <p role="status">{failed ? tr('目录提示不可用，可直接填写绝对路径。') : tr('正在查询目录…')}</p> :
      <div className="mobile-hint-list" key={base + parts.prefix}>
        {data.names.map(name => <button key={name} type="button" onClick={() => choose(base + name + sep)}>
          <Icon name="folder" /><code>{name}</code>
        </button>)}
        {data.more ? <p>{tr('输入更多字符以缩小范围')}</p> : !data.names.length && <p role="status">{tr('没有匹配的子目录')}</p>}
      </div>}
  </section>
}
