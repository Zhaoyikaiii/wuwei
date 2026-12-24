import {LaunchSettings, commands} from './LaunchSettings'
import {launchers, launchRequest, localShell, resumeArgs, type LaunchProfile} from './workspaceTerminal'
import {useId, useLayoutEffect, useRef, useState} from 'react'
import {groupTerminals, herdrSummary, terminalActivity, terminalLabels, terminalOrder} from './agentLabels'
import {errorText, type HerdrTerminal} from './api'
import {groupLabel} from './groupState'
import {focusCanvasTerminalById} from './HerdrScreen'
import {Icon} from './Icon'
import {HerdrHub} from './HerdrHub'
import {LauncherBadge} from './LauncherBadge'
import {providerDisplayName} from './AgentCard'
import {useDesk} from './desk'
import {useView} from './store'
import {resolveShortcut, toAriaKeyShortcuts, withShortcutHint} from './commands'
import type {Board} from './WalkLayer'
import {tr} from './i18n.ts'
import {useExternalTerminals, type AgentController} from './useAgentCards'
import {handoffTerminals} from './handoff'
import type {CanvasTerminalsController} from './useCanvasTerminals'
import type {Walk} from './useWalk'

type Props = {walk: Walk; agents: AgentController; terminals: CanvasTerminalsController; notes: Board['cards']; move: Board['moveTerminalToGroup']}

export function TerminalPicker(props: Props) {
  const {agents} = props
  const {hubOpen: open} = agents
  const activity = terminalActivity(agents.herdr, agents.cards)
  const combo = resolveShortcut('sidebar.terminal', useView(s => s.keybindings))
  const leader = useView(s => s.leaderKey)
  const title = [tr('工作区终端'), activity.summary, herdrSummary(agents.herdr)].filter(Boolean).join(' · ')
  const anchor = useRef<HTMLButtonElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = bubble.current!
    if (!open) { panel.hidePopover(); return }
    if (!panel.matches(':popover-open')) {
      panel.showPopover()
      panel.querySelector('input')?.focus({preventScroll: true})
    }
    const position = () => {
      const rect = anchor.current!.getBoundingClientRect()
      const center = rect.left + rect.width / 2
      const left = Math.max(8, Math.min(center - panel.offsetWidth / 2, innerWidth - panel.offsetWidth - 8))
      panel.style.left = left + 'px'
      panel.style.bottom = innerHeight - rect.top + 13 + 'px'
      panel.style.setProperty('--tip', center - left + 'px')
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [open])
  return <>
    <button type="button" className="icon-button herdr-launch" ref={anchor} popoverTarget="workspace-terminal-picker" aria-haspopup="dialog"
      aria-expanded={open} data-active={open} title={withShortcutHint(title, combo, leader)}
      aria-keyshortcuts={toAriaKeyShortcuts(combo, leader)} aria-label={tr('工作区终端')}>
      <Icon name="terminal" />
      <LauncherBadge summary={activity.summary} running={activity.running} pending={activity.pending > 0} />
    </button>
    <div popover="auto" id="workspace-terminal-picker" ref={bubble} className="terminal-picker" role="dialog" aria-label={tr('工作区终端')}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyJ') return
        e.stopPropagation()
      }} onToggle={e => agents.setHubOpen(e.newState === 'open')}>
      {open && <TerminalChoices key={props.walk.group.id} {...props} close={() => agents.setHubOpen(false)} />}
    </div>
  </>
}

type Choice = {key: string; title: string; detail?: string; hint?: string; status?: typeof terminalOrder[number]; group?: string; term?: HerdrTerminal; launch?: LaunchProfile; resume?: string[]}

function TerminalChoices({walk, agents, terminals, notes, move, close}: Props & {close: () => void}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const desk = useDesk()
  const [page, setPage] = useState<'list' | 'settings' | 'manage' | 'external' | 'resume'>('list')
  const [session, setSession] = useState('')
  const profile = walk.group.launch || localShell
  const destination = [profile.machine || tr('本机'), profile.cwd].filter(Boolean).join(' · ')
  const [groups, setGroups] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const {herdr, noteDraft} = agents
  const external = useExternalTerminals(agents, page === 'resume' && !!herdr?.available)
  const [machine, setMachine] = useState<string>()
  const [directory, setDirectory] = useState<string>()
  const target = machine ?? profile.machine
  const cwd = directory ?? (target === profile.machine ? profile.cwd : '')
  const remote = herdr?.machines?.find(m => m.name === target && !m.local)
  const labels = terminalLabels()
  const rows: Choice[] = []
  if (groups) {
    for (const g of walk.groups) rows.push({key: g.id, title: groupLabel(g), group: g.id})
  } else if (herdr?.available) {
    const byStatus = groupTerminals(herdr.terminals || [], agents.cards)
    for (const status of terminalOrder) {
      for (const term of byStatus[status]) {
        rows.push({key: 'term:' + term.address, term, status, title: term.title || term.name || term.program || term.address,
          detail: term.cwd || term.address, hint: term.machine || tr('本机')})
      }
    }
    const launches = [profile]
    if (!walk.group.launch) {
      for (const m of herdr.machines || []) if (!m.local) launches.push({...localShell, machine: m.name})
    }
    if (query.trim()) {
      for (const command of commands) if (command !== profile.command) launches.push({...profile, command})
    }
    for (const launch of launches) {
      rows.push({key: 'new:' + launch.machine + ':' + launch.command, title: tr('新建终端') + ' · ' + launchers[launch.command] + (launch.yolo && launch.command !== 'shell' ? ' · YOLO' : ''),
        launch, detail: launch.cwd, hint: launch.machine || tr('本机')})
    }
  }
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(r => !needle || [r.title, r.detail, r.hint, r.term?.address, r.term?.program, r.term?.agent]
    .some(value => value?.toLowerCase().includes(needle)))
  const active = Math.min(index, matches.length - 1)
  const selected = matches[active]
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block: 'nearest'})
  }, [active, selected?.key])

  function showGroups(value: boolean) {
    setGroups(value); setQuery(''); setIndex(0); setError('')
    input.current?.focus()
  }
  async function choose(row: Choice, sidebar: boolean) {
    if (busy) return
    if (row.group) {
      walk.selectGroup(row.group)
      showGroups(false)
      return
    }
    setBusy(true); setError('')
    try {
      if (row.launch?.machine && !herdr?.machines?.some(m => !m.local && m.name === row.launch?.machine)) {
        throw new Error(tr('目标机器不可用，请检查启动设置'))
      }
      const term = row.term || await agents.spawnTerminal(row.resume
        ? {machine: row.launch!.machine || undefined, cwd: row.launch!.cwd || undefined, command: row.launch!.command, args: row.resume}
        : launchRequest(walk.root, row.launch))
      if (!input.current) return
      if (sidebar || noteDraft) {
        await agents.openTerminalInPanel(term, noteDraft)
      } else {
        const card = await terminals.place(term, walk.viewportCenter.current)
        if (!card) throw new Error(tr('工作组已切换'))
        if (!input.current) return
        if (agents.panelOpen) agents.hide()
        close()
        requestAnimationFrame(() => focusCanvasTerminalById(card))
      }
    } catch (err) {
      setError(tr('打开终端失败 · {0}', errorText(err)))
    } finally { setBusy(false) }
  }

  if (page === 'resume') {
    const invalid = !resumeArgs('codex', session)
    const matches = handoffTerminals(external.data || [], walk.group.id, target, cwd.trim())
    async function attach(term: HerdrTerminal) {
      setBusy(true); setError('')
      try {
        // 重新核对远程地址和进程，避免在用户选择后接管已被复用的地址。
        const list = await agents.listExternalTerminals()
        if (!input.current || !list.some(t => t.address === term.address && t.machine === term.machine && t.pid === term.pid &&
          t.cwd === term.cwd && t.group_id === term.group_id && t.vault === term.vault)) throw Error(tr('终端已变化，请刷新后重试'))
        const bound = await agents.bindTerminal(term.address)
        if (!input.current) return
        const card = await terminals.place(bound, walk.viewportCenter.current)
        if (!card) throw Error(tr('工作组已切换'))
        close()
        requestAnimationFrame(() => focusCanvasTerminalById(card))
      } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
    }
    return <>
      <div className="terminal-picker-head">
        <button type="button" disabled={busy} onClick={() => { setError(''); setPage('list') }}><Icon name="left" />{tr('返回')}</button>
        <strong>{tr('恢复历史会话')}</strong><span>{groupLabel(walk.group)}</span>
      </div>
      <div className="resume-agent">
        <label>{tr('目标机器')}
          <select disabled={busy} value={target} onChange={e => { setMachine(e.target.value); setDirectory(undefined); setSession(''); setError('') }}>
            <option value="">{tr('本机')}</option>
            {target && !remote && <option value={target} disabled>{target}</option>}
            {herdr?.machines?.filter(m => !m.local).map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
        </label>
        <label>{tr('工作目录')}
          <input value={cwd} disabled={busy} onChange={e => setDirectory(e.target.value)} placeholder={tr('默认工作组按目录匹配')} />
        </label>
        {(target !== profile.machine || cwd.trim() !== profile.cwd) && <button className="text-button" disabled={busy || (!!target && !remote)}
          onClick={() => walk.setLaunch({machine: target, cwd: cwd.trim(), command: profile.command})}>{tr('保存到本机工作组并关闭 YOLO')}</button>}
        {remote && <button type="button" disabled={busy} className="plain-button" onClick={async () => {
          setBusy(true); setError('')
          try { await agents.connectMachine(target); await external.refetch() }
          catch (e) { setError(errorText(e)) } finally { setBusy(false) }
        }}>{tr('重新连接 {0}', target)}</button>}
        {matches.length > 0 && <section className="handoff-list">
          <strong>{tr('可接续的远程终端')}</strong>
          <p>{tr('接续会改绑到当前工作组，原工作区授权将失效。')}</p>
          {matches.map(t => <button type="button" key={t.address} disabled={busy || !remote} onClick={() => void attach(t)}>
            <span>{tr('接续')} · {t.title || t.program || t.address}</span>
            <code>{[t.machine, t.cwd, t.vault, t.address].filter(Boolean).join(' · ')}</code>
          </button>)}
        </section>}
        {external.error && <p role="alert">{errorText(external.error)}</p>}
        <label>{tr('会话 ID（可选）')}
          <input ref={input} autoFocus value={session} disabled={busy} placeholder={tr('留空，在终端中选择历史会话')}
            onChange={e => { setSession(e.target.value); setError('') }} aria-invalid={invalid} />
        </label>
        <p>{tr('使用目标机器的 CLI 历史记录。不会自动开启 YOLO。')}</p>
        <div className="flex-row">
          {(['codex', 'claude'] as const).map(command =>
            <button key={command} className="plain-button" type="button" disabled={busy || invalid}
              onClick={e => void choose({key:command, title:launchers[command], launch:{machine: target, cwd: cwd.trim(), command},
                resume:resumeArgs(command, session)}, e.shiftKey)}>
              {tr('恢复 {0} 会话', launchers[command])}
            </button>)}
        </div>
        {invalid && <p role="alert">{tr('请输入完整的 UUID 格式会话 ID')}</p>}
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">{tr('正在连接终端…')}</p>}
      </div>
    </>
  }
  if (page === 'settings') return <LaunchSettings walk={walk} agents={agents} back={() => setPage('list')} />
  if (page === 'manage' || page === 'external') {
    const conversations = agents.cards.filter(c => !c.terminal)
    return <>
      <div className="terminal-picker-head">
        <button type="button" autoFocus onClick={() => setPage('list')}><Icon name="left" />{tr('返回')}</button>
        <strong>{tr('终端管理')}</strong><span>{groupLabel(walk.group)}</span>
      </div>
      <HerdrHub initialScope={page === 'external' ? 'external' : 'workspace'} controller={agents} canvasTerminals={terminals} vaultRoot={walk.root}
        groupId={walk.group.id} groupName={groupLabel(walk.group)} allGroups={walk.groups}
        onMoveTerminalToGroup={move} openSettings={() => { close(); desk.openSettings('machines') }} />
      {conversations.length > 0 && (
        <section className="agent-conversations" aria-label={tr('助手会话')}>
          <h3>{tr('助手会话')}</h3>
          {conversations.map(c => {
            const title = (c.sourcePath && (notes.get(c.sourcePath)?.title || c.sourcePath)) ||
              c.messages[0]?.text.split('\n')[0] || providerDisplayName(c.provider, agents.providers) || tr('新建对话')
            const pending = c.permissions.length > 0 || c.status === 'blocked'
            return (
              <div key={c.tabId}>
                <button type="button" aria-current={c.id === agents.activeId} onClick={() => agents.activate(c.id)}>
                  <span>{title}</span>
                  {(pending || c.turnId) && <small>{pending ? tr('等待确认') : tr('运行中')}</small>}
                </button>
                <button type="button" className="icon-button" aria-label={tr('关闭会话 {0}', title)}
                  title={tr('关闭会话')} onClick={() => agents.close(c.id)}><Icon name="close" /></button>
              </div>
            )
          })}
        </section>
      )}
    </>
  }

  const empty = groups || herdr?.available ? tr('没有匹配项') : herdr ? tr('未检测到 Herdr (hc)') : tr('正在连接 Herdr…')
  const placeholder = groups ? tr('搜索工作组…') : tr('搜索终端、机器或目录…')
  return <>
    <div className="terminal-picker-head">
      <Icon name="search" />
      <input ref={input} autoFocus role="combobox" aria-expanded="true" aria-controls={id} aria-autocomplete="list"
        aria-activedescendant={selected ? id + '-' + active : undefined} placeholder={placeholder} aria-label={placeholder}
        value={query} readOnly={busy} onChange={e => { setQuery(e.target.value); setIndex(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape' && groups) { e.preventDefault(); showGroups(false) }
          if (!selected || busy) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((active + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length)
          } else if (e.key === 'Enter') {
            e.preventDefault(); void choose(selected, e.shiftKey)
          }
        }} />
      {!noteDraft && <button type="button" disabled={busy} title={groups ? tr('返回') : tr('切换工作组：{0}', groupLabel(walk.group))} onClick={() => showGroups(!groups)}>
        <span>{groups ? tr('返回') : groupLabel(walk.group)}</span><Icon name={groups ? 'left' : 'down'} />
      </button>}
    </div>
    {noteDraft && <div className="terminal-picker-head"><strong>{tr('选择接收终端')}</strong><span title={noteDraft}>{noteDraft}</span></div>}
    {!groups && !noteDraft && <div className="terminal-picker-head terminal-launch">
      <button type="button" disabled={busy} title={tr('启动设置') + ' · ' + destination} aria-label={tr('启动设置')} onClick={() => setPage('settings')}>
        <Icon name="settings" /><span>{profile.machine || tr('本机')}</span>
        {profile.yolo && <small className="terminal-yolo-mark">YOLO</small>}
      </button>
      {commands.map(command => <button key={command} type="button" disabled={busy || !herdr?.available}
        data-default={profile.command === command} title={[launchers[command], profile.yolo && command !== 'shell' && 'YOLO', destination].filter(Boolean).join(' · ')}
        onClick={e => void choose({key: command, title: launchers[command], launch: {...profile, command}}, e.shiftKey)}>
        <Icon name="plus" />{launchers[command]}
      </button>)}
    </div>}
    <div className="terminal-picker-list" ref={list} id={id} role="listbox" aria-label={groups ? tr('切换工作组') : tr('工作区终端')} aria-busy={busy}>
      {matches.map((row, i) => (
        <div key={row.key} role="option" id={id + '-' + i} aria-selected={active === i}
          title={[row.detail, row.status && labels[row.status]].filter(Boolean).join(' · ')}
          onPointerMove={() => setIndex(i)} onMouseDown={e => e.preventDefault()} onClick={e => void choose(row, e.shiftKey)}>
          {row.term ? <i className="herdr-status-dot" data-status={row.status} /> : <Icon name={row.group ? 'groups' : 'plus'} />}
          <span>{row.title}{row.detail && <small>{row.detail}</small>}</span>
          {row.hint && <code>{row.hint}</code>}
          {row.group === walk.group.id && <Icon name="check" />}
        </div>
      ))}
      {!matches.length && <p role="status">{empty}</p>}
    </div>
    {error && <p role="alert">{error}</p>}
    {noteDraft ? <div className="terminal-picker-foot">
      <button type="button" onClick={close}>{tr('取消')}</button>{tr('先预览，确认后填入，不自动回车')}
    </div> : <div className="terminal-picker-foot">
      {!groups && <button type="button" disabled={busy || !herdr?.available} title={tr('恢复历史会话')}
        onClick={() => { setError(''); setPage('resume') }}><Icon name="clock" />{tr('恢复会话')}</button>}
      {!groups && <button type="button" disabled={busy} onClick={() => { agents.setHubMachine(''); setPage('external') }}>{tr('关联终端')}</button>}
      <button type="button" disabled={busy} onClick={() => setPage('manage')}>{tr('终端管理')}<Icon name="right" /></button>
      {busy ? tr('正在连接终端…') : <span className="terminal-hints">
        <kbd>↵</kbd>{groups ? tr('切换工作组') : tr('放到画布')}
        {!groups && <><kbd>⇧ ↵</kbd>{tr('侧栏打开')}</>}
      </span>}
    </div>}
  </>
}
