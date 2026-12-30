import {useMemo, useState} from 'react'
import {terminalName} from '../agentLabels'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {tr} from '../i18n'
import {Icon} from '../Icon'
import {inboxKey, type InboxRow} from '../inboxModel'
import {sessionOffline, useBotMachine} from '../machineBot'
import {useExecution} from '../PersonalExecution'
import {Button, IconButton, PathLabel} from '../ui'
import {agentKey, sessionBadge} from './agentFeed'

export interface SessionCompareProps {
  root: string
  current: InboxRow
  currentModel?: string
  currentProvider?: string
  currentStatus: string
  currentTurn?: number
  currentReply?: string
  peers: InboxRow[]
  initialPeerKey?: string
  embedded?: boolean
  stale?: boolean
  onPick: (key: string) => void
  onHandoffFrom: (key: string) => void
  onClose: () => void
}

export function SessionCompare({
  root,
  current,
  currentModel,
  currentProvider,
  currentStatus,
  currentTurn,
  currentReply,
  peers,
  initialPeerKey,
  embedded = false,
  stale,
  onPick,
  onHandoffFrom,
  onClose,
}: SessionCompareProps) {
  const {hosts} = useBotMachine()
  const [selectedPeerKey, setSelectedPeerKey] = useState(() => initialPeerKey || (peers[0] ? inboxKey(peers[0].terminal) : ''))
  const peer = useMemo(
    () => peers.find(item => inboxKey(item.terminal) === selectedPeerKey) ?? peers[0],
    [peers, selectedPeerKey],
  )
  const peerKey = peer ? agentKey(root, peer) : ''
  const peerOffline = !peer || !!stale || sessionOffline(peer, hosts)
  const peerExec = useExecution(peer?.terminal.address ?? '', {
    session: peerKey,
    live: false,
    fetchOnce: !!peer && !peerOffline,
  })
  const peerData = peerExec.data
  const peerName = peer ? terminalName(peer.terminal) : ''
  const peerMachine = peer?.terminal.machine && peer.terminal.machine !== 'local' ? peer.terminal.machine : tr('本机')
  const peerEngine = peer ? (peerData?.agent.provider || peer.terminal.agent || 'Agent') : '—'
  const peerTurn = peerData?.turn ?? peer?.terminal.turn
  const peerStatus = !peer ? '—' : peerOffline ? tr('离线') : sessionBadge(peer).label
  const peerReply = peerData?.replies?.at(-1)?.text || peer?.message || ''
  const peerToolCount = peerData?.tools?.length ?? 0
  const currentMachine = current.terminal.machine && current.terminal.machine !== 'local' ? current.terminal.machine : tr('本机')
  const currentEngine = [currentProvider || current.terminal.agent || 'Agent', currentModel].filter(Boolean).join(' / ')

  if (!peer) return null

  return <aside className="sc-drawer" data-embedded={embedded || undefined} aria-label={tr('多轮对照')}>
    <style href="session-compare" precedence="default">{styles}</style>
    {!embedded && <div className="sc-head">
      <h2>{tr('多轮对照')}</h2>
      <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={onClose}/>
    </div>}
    <label className="sc-pick">
      <span>{tr('对照会话')}</span>
      <select className="ui-meta" value={inboxKey(peer.terminal)} onChange={e => setSelectedPeerKey(e.target.value)}>
        {peers.map(item => {
          const id = inboxKey(item.terminal)
          const label = terminalName(item.terminal)
          const host = item.terminal.machine && item.terminal.machine !== 'local' ? item.terminal.machine : tr('本机')
          return <option key={id} value={id}>{label} · {host}</option>
        })}
      </select>
    </label>
    <div className="sc-table" role="region" aria-label={tr('关键差异')}>
      <div className="sc-row sc-row-head">
        <span/>
        <strong>{tr('当前')}</strong>
        <strong>{tr('对照')}</strong>
      </div>
      <div className="sc-row">
        <span>{tr('会话')}</span>
        <span title={terminalName(current.terminal)}>{terminalName(current.terminal)}</span>
        <span title={peerName}>{peerName}</span>
      </div>
      <div className="sc-row">
        <span>{tr('模型')}</span>
        <code className="ui-meta" title={currentEngine}>{currentEngine}</code>
        <code className="ui-meta" title={peerEngine}>{peerEngine}</code>
      </div>
      <div className="sc-row">
        <span>{tr('机器')}</span>
        <code className="ui-meta">{currentMachine}</code>
        <code className="ui-meta">{peerMachine}</code>
      </div>
      <div className="sc-row">
        <span>{tr('状态')}</span>
        <span>{currentStatus}</span>
        <span>{peerStatus}</span>
      </div>
      <div className="sc-row">
        <span>{tr('轮次')}</span>
        <code className="ui-meta">{currentTurn != null ? tr('第 {0} 轮', currentTurn) : '—'}</code>
        <code className="ui-meta">{peerTurn != null ? tr('第 {0} 轮', peerTurn) : '—'}</code>
      </div>
    </div>
    {peer.terminal.cwd && <div className="sc-folder">
      <span>{tr('对照目录')}</span>
      <PathLabel path={peer.terminal.cwd}/>
    </div>}
    <div className="sc-preview">
      <div className="sc-preview-head">
        <strong>{tr('对照最新结论')}</strong>
        {peerToolCount > 0 && <code className="ui-meta">{tr('工具调用 {0} 次', peerToolCount)}</code>}
      </div>
      <div className="sc-output">
        {peerExec.isPending && !peerReply ? <p role="status">{tr('正在读取执行状态…')}</p>
          : peerReply ? <ConsoleMarkdown text={peerReply}/>
          : <p>{tr('暂无回复内容')}</p>}
      </div>
      {currentReply && <details className="sc-current-reply">
        <summary>{tr('查看当前会话结论')}</summary>
        <div className="sc-output">
          <ConsoleMarkdown text={currentReply}/>
        </div>
      </details>}
    </div>
    <div className="sc-actions">
      <Button type="button" variant="accent" onClick={() => {onPick(peerKey); onClose()}}>
        {tr('切换到此会话')}
      </Button>
      <Button type="button" onClick={() => onHandoffFrom(peerKey)}>
        {tr('基于此轮换模型')}
      </Button>
    </div>
  </aside>
}

const styles = `
.sc-drawer {
  width: clamp(320px, 34cqi, 408px);
  flex: none;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 18px 20px;
  background: var(--ui-sh-surface);
  border-inline-start: 1px solid var(--aui-border);
  overflow: auto;
  overscroll-behavior: contain;
}
.sc-drawer[data-embedded=true] {
  width: 100%;
  flex: 1;
  border-inline-start: 0;
  background: var(--aui-surface);
  padding: 16px;
}
.sc-drawer[data-embedded=true] .sc-row:not(.sc-row-head):nth-child(even),
.sc-drawer[data-embedded=true] .sc-output {
  background: var(--aui-panel);
}
.sc-head, .sc-preview-head, .sc-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sc-head, .sc-preview-head {
  justify-content: space-between;
}
.sc-head h2 {
  margin: 0;
  font-size: var(--aui-text-base);
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--aui-ink);
}
.sc-pick, .sc-folder, .sc-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.sc-pick > span, .sc-folder > span {
  font-size: var(--aui-text-xs);
  font-weight: 500;
  color: var(--aui-muted);
}
.sc-pick select {
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--aui-border);
  border-radius: var(--aui-radius-sm);
  background: var(--aui-surface);
  color: var(--aui-ink);
  font-size: var(--aui-text-xs);
}
.sc-table {
  display: grid;
  gap: 4px;
  font-size: var(--aui-text-xs);
}
.sc-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border-radius: var(--aui-radius-sm);
}
.sc-row:not(.sc-row-head):nth-child(even) {
  background: var(--aui-surface);
}
.sc-row > :first-child {
  color: var(--aui-muted);
}
.sc-row > :not(:first-child) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--aui-ink);
}
.sc-row-head strong {
  font-weight: 600;
  color: var(--aui-muted);
}
.sc-preview {
  flex: 1;
  min-height: 120px;
}
.sc-preview-head strong {
  font-size: var(--aui-text-xs);
  font-weight: 600;
  color: var(--aui-ink);
}
.sc-preview-head code {
  color: var(--aui-muted);
}
.sc-output {
  flex: 1;
  min-height: 72px;
  max-height: 280px;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 10px 12px;
  border-radius: var(--aui-radius);
  background: var(--aui-surface);
  font-size: var(--aui-text-sm);
  line-height: 1.65;
  color: var(--aui-ink);
  user-select: text;
}
.sc-output > p {
  margin: 0;
  color: var(--aui-muted);
  font-size: var(--aui-text-xs);
}
.sc-current-reply {
  margin-top: 4px;
}
.sc-current-reply > summary {
  cursor: pointer;
  font-size: var(--aui-text-xs);
  color: var(--aui-muted);
  padding: 4px 0;
}
.sc-current-reply > summary:hover {
  color: var(--aui-ink);
}
.sc-current-reply .sc-output {
  margin-top: 6px;
  max-height: 180px;
}
.sc-actions {
  flex-wrap: wrap;
  margin-top: auto;
  padding-top: 4px;
}
.sc-actions button:first-child {
  flex: 1 1 auto;
}
`
