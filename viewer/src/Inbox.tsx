import {useEffect, useEffectEvent, useMemo, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, copyText, onHerdrEvent, type HerdrTerminal} from './api'
import {herdrSummary, isLiveTerminal, terminalLabels} from './agentLabels'
import {groupLabel} from './groupState'
import {tr} from './i18n.ts'
import {canVisit, inboxRows, matchTerminal, type InboxFilter, type InboxRow} from './inboxModel'
import {Icon} from './Icon'
import {resolveShortcut, toAriaKeyShortcuts, withShortcutHint} from './commands'
import {useView} from './store'
import {useToolbarBubble} from './useToolbarBubble'
import type {AgentController} from './useAgentCards'
import type {CanvasTerminalsController} from './useCanvasTerminals'
import {focusCanvasTerminalById} from './HerdrScreen'
import type {Walk} from './useWalk'

export function useHerdrInbox(root: string, groupId: string, agents: AgentController, open: boolean) {
  const enabled = !!root && (open || !!agents.herdr?.available)
  const query = useQuery({
    queryKey: ['herdr-inbox', root],
    queryFn: ({signal}) => agentApi.inbox(signal),
    enabled, retry: false, gcTime: 0, networkMode: 'always',
    refetchInterval: open ? 4000 : 10000,
  })
  const {data, isError, refetch} = query
  useEffect(() => {
    if (!enabled) return
    const update = () => { void refetch({cancelRefetch: false}) }
    if (open) update()
    let timer: number | undefined
    const unsubscribe = onHerdrEvent(() => {
      if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; update() }, 350)
    })
    return () => { window.clearTimeout(timer); unsubscribe() }
  }, [enabled, open, refetch])
  const background = useMemo(() => enabled && !isError && data
    ? data.filter(item => item.current_vault && isLiveTerminal(item.terminal)).map(item => item.terminal) : [],
  [data, enabled, isError])
  const rows = inboxRows(data || [], groupId, agents.cards)
  return {query, rows, background, count: enabled && !isError ? rows.filter(row => row.filter === 'attention').length : 0}
}

interface Props {
  inbox: ReturnType<typeof useHerdrInbox>
  walk: Walk
  terminals: CanvasTerminalsController
  agents: AgentController
}

export function HerdrInbox({open, onOpenChange, ...props}: Props & {open: boolean; onOpenChange: (open: boolean) => void}) {
  const {anchor, bubble} = useToolbarBubble(open)
  const combo = resolveShortcut('workspace.inbox', useView(s => s.keybindings))
  const leader = useView(s => s.leaderKey)
  const {count} = props.inbox
  const label = count ? tr('Herdr 收件箱，{0} 项待处理', count) : tr('Herdr 收件箱')
  return <>
    <button type="button" className="icon-button inbox-trigger" ref={anchor} popoverTarget="herdr-inbox"
      aria-haspopup="dialog" aria-expanded={open} data-active={open} aria-label={label}
      title={withShortcutHint(label, combo, leader)} aria-keyshortcuts={toAriaKeyShortcuts(combo, leader)}>
      <Icon name="inbox" />{count > 0 && <b className="launcher-count" aria-hidden="true">{count > 99 ? '99+' : count}</b>}
    </button>
    <div popover="auto" id="herdr-inbox" ref={bubble} className="toolbar-bubble herdr-inbox"
      role="dialog" aria-label={tr('Herdr 收件箱')} onToggle={e => onOpenChange(e.newState === 'open')}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onOpenChange(false)
          anchor.current?.focus({preventScroll: true})
        }
      }}>
      {open && <InboxContents {...props} close={() => onOpenChange(false)} />}
    </div>
  </>
}

function InboxContents({inbox: {rows, query}, walk, terminals, agents, close}: Props & {close: () => void}) {
  const [filter, setFilter] = useState<InboxFilter>('all')
  const [machine, setMachine] = useState('*')
  const [search, setSearch] = useState('')
  const [pending, setPending] = useState<{term: HerdrTerminal; verified: boolean} | null>(null)
  const [notice, setNotice] = useState('')
  const groups = new Map(walk.groups.map(g => [g.id, groupLabel(g)]))
  const machines = new Set(rows.map(r => r.terminal.machine || ''))
  if (machine !== '*') machines.add(machine)
  const labels = {...terminalLabels(), done: tr('已完成'), finished: tr('已退出')}
  const filters: [InboxFilter, string][] = [
    ['all', tr('全部')], ['attention', tr('待处理')], ['working', tr('运行中')], ['done', tr('已完成')], ['other', tr('其他')],
  ]
  const scope = ({terminal: t, current_vault}: InboxRow) => {
    if (!t.vault && !current_vault) return tr('未关联')
    if (!current_vault) return tr('其他知识库') + ' · ' + t.vault
    return t.group_id ? groups.get(t.group_id) || tr('工作组不存在') : tr('未关联')
  }
  const needle = search.trim().toLowerCase()
  const matches = rows.filter(row => {
    const t = row.terminal
    if (machine !== '*' && (t.machine || '') !== machine) return false
    return !needle || [t.title, t.name, t.agent, t.program, t.address, t.cwd, t.machine || tr('本机'),
      scope(row), labels[row.status], row.message].join(' ').toLowerCase().includes(needle)
  })
  const visible = matches.filter(r => filter === 'all' || r.filter === filter)
  const refresh = () => {
    if (!agents.herdr?.available) void agents.refreshHerdr()
    void query.refetch({cancelRefetch: false})
  }

  const visit = (row: InboxRow) => {
    if (pending || !canVisit(row, groups)) return
    setNotice('')
    setPending({term: row.terminal, verified: false})
  }
  const switchGroup = useEffectEvent((term: HerdrTerminal) => {
    if (!term.group_id || !groups.has(term.group_id)) throw new Error(tr('工作组不存在'))
    walk.selectGroup(term.group_id)
    setPending({term, verified: true})
  })
  const openTerminal = useEffectEvent(async (term: HerdrTerminal) => {
    if (agents.cards.some(c => c.terminal === term.address)) {
      await agents.openTerminalInPanel(term)
      close()
      return
    }
    const id = await terminals.place(term, walk.viewportCenter.current)
    if (!id) throw new Error(tr('终端已变化，请刷新后重试'))
    if (agents.panelOpen) agents.hide()
    close()
    requestAnimationFrame(() => focusCanvasTerminalById(id))
  })
  const failed = useEffectEvent((message: string) => {
    setPending(null)
    setNotice(message)
    refresh()
  })
  const root = walk.root, group = walk.group.id
  const ready = terminals.currentGroupId === group && !!terminals.groups[group]
  useEffect(() => {
    if (!pending) return
    const {term, verified} = pending
    if (verified && (!ready || term.group_id !== group)) return
    let cancelled = false
    const connect = async () => {
      if (verified) return openTerminal(term)
      const info = await agentApi.herdr(root, term.group_id)
      if (cancelled) return
      const fresh = matchTerminal(term, info.terminals || [])
      if (!fresh) throw new Error(tr('终端已变化，请刷新后重试'))
      switchGroup(fresh)
    }
    void connect().catch(e => { if (!cancelled) failed(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [root, group, ready, pending])

  const copy = async (address: string) => {
    try { await copyText(address); setNotice(tr('已复制终端地址') + ' · ' + address) }
    catch { setNotice(address) }
  }
  const unavailable = agents.herdr && !agents.herdr.available
  const stale = query.isError && !!query.dataUpdatedAt
  return <>
    <header>
      <strong>Inbox</strong><span>Herdr</span>
      <time>{query.dataUpdatedAt > 0 && new Date(query.dataUpdatedAt).toLocaleTimeString()}</time>
      <button className="icon-button" title={tr('刷新列表')} aria-label={tr('刷新列表')} disabled={query.isFetching} onClick={refresh}><Icon name="refresh" /></button>
      <button className="icon-button" title={tr('关闭')} aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="inbox-search">
      <Icon name="search" />
      <input autoFocus type="search" placeholder={tr('搜索终端、工作组或目录')} aria-label={tr('搜索终端、工作组或目录')}
        value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.currentTarget.closest('.herdr-inbox')!.querySelector<HTMLButtonElement>('.inbox-row')?.focus()
          }
          if (e.key === 'Enter' && visible.length === 1) visit(visible[0])
        }} />
      <select aria-label={tr('目标机器')} value={machine} onChange={e => setMachine(e.target.value)}>
        <option value="*">{tr('全部机器')}</option>
        {[...machines].sort().map(m => <option key={m} value={m}>{m || tr('本机')}</option>)}
      </select>
    </div>
    <div className="inbox-filters">
      {filters.map(([id, name]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
        {name} <small>{id === 'all' ? matches.length : matches.filter(r => r.filter === id).length}</small>
      </button>)}
    </div>
    {query.isError && <div role="alert" className="inbox-alert">
      {stale ? tr('刷新失败，以下为上次结果') : unavailable ? herdrSummary(agents.herdr) : tr('无法读取 Herdr 终端')}
      <button className="text-button" disabled={query.isFetching} onClick={refresh}>{tr('重试')}</button>
    </div>}
    <div className="inbox-list" aria-busy={query.isFetching} onKeyDown={e => {
      if (!(e.target instanceof HTMLButtonElement) || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling
      if (next instanceof HTMLButtonElement) next.focus()
      else if (e.key === 'ArrowUp') e.currentTarget.closest('.herdr-inbox')!.querySelector('input')?.focus()
    }}>
      {!visible.length && (!query.isError || stale) && <p>{query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的终端') : tr('Herdr 暂无终端')}</p>}
      {visible.map(row => {
        const t = row.terminal, jump = canVisit(row, groups)
        const name = t.title || t.name || t.agent || t.program || t.address
        const detail = [t.machine || tr('本机'), scope(row), t.agent || t.program].filter(Boolean).join(' · ')
        const action = jump ? tr('打开终端') : tr('复制终端地址')
        return <button className="inbox-row" key={t.address} data-status={row.status}
          title={[action, t.address, detail, t.cwd, row.message].filter(Boolean).join('\n')}
          disabled={!!pending} onClick={() => jump ? visit(row) : void copy(t.address)}>
          <strong>{name}</strong>
          <span className="inbox-state">
            {row.status === 'done' ? <Icon name="check" /> : <i />}
            {labels[row.status]}{row.exit_code != null && ' (' + row.exit_code + ')'}
          </span>
          <small>{detail}{t.cwd && <code> · {t.cwd}</code>}</small>
          {row.message && row.message !== name && <span className="inbox-message">{row.message}</span>}
          <span className="inbox-action" aria-label={action}><Icon name={jump ? 'terminal' : 'copy'} /></span>
        </button>
      })}
    </div>
    <footer role="status">{pending ? tr('正在打开终端…') : notice || tr('当前库已关联的会话可直接打开，其他条目可复制地址')}</footer>
  </>
}
