import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi} from './api'
import {selectedModel} from './agentModels'
import {tr} from './i18n'
import {quotaProvider, quotaWindows} from './quota'
import type {AgentController} from './useAgentCards'
import type {CanvasTerminalsController} from './useCanvasTerminals'
import type {Walk} from './useWalk'

export function quotaSource(walk: Walk, agents: AgentController, terminals: CanvasTerminalsController, filter?: string) {
  const panel = agents.panelOpen && agents.cards.find(c => c.id === agents.activeId)
  const canvas = terminals.items.find(c => c.id === terminals.activeId && !c.minimized)
  const address = (panel && panel.terminal) || canvas?.terminal
  const term = agents.herdr?.terminals?.find(t => t.address === address)
  const profile = walk.group.launch
  const current = term ? term.machine || '' : !panel && canvas ? canvas.machine : profile?.machine || ''
  const machine = filter ?? current
  const fallback = panel ? panel.provider : canvas?.program
  const provider = quotaProvider(current === machine ? term?.agent : '', current === machine ? term?.program || fallback : '',
    profile?.command, agents.config.default_provider)
  const online = !machine || agents.herdr?.machines?.some(m => !m.local && m.name === machine && m.state === 'connected')
  return {machine, provider, online: !!online, model: provider === 'agy' ? selectedModel(walk.root, 'herdr:agy') : ''}
}

export function QuotaStrip({source, selectable}: {source: ReturnType<typeof quotaSource>; selectable?: boolean}) {
  const [choice, setChoice] = useState('')
  const {machine} = source
  const provider = !choice ? source.provider : choice === 'codex' ? 'codex' : 'agy'
  const model = choice || source.model
  const query = useQuery({
    queryKey: ['quota', machine, provider],
    // 切换 Inbox 和状态栏时复用正在读取的快照。
    queryFn: () => agentApi.quota(machine, provider),
    enabled: source.online && (provider === 'codex' || provider === 'agy'),
    retry: false, staleTime: 60_000, refetchInterval: 120_000, networkMode: 'always',
  })
  const windows = quotaWindows(!source.online || query.isError ? [] : query.data?.buckets || [], model, Date.now())
  const name = provider === 'agy' ? (/claude|gpt/i.test(model) ? 'AGY · Claude/GPT' : 'AGY · Gemini')
    : provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : 'Gemini'
  const label = [machine || tr('本机'), name].join(' · ')
  const detail = [label, query.data?.updated_at && new Date(query.data.updated_at).toLocaleString(),
    windows.every(w => w.percent == null) && tr('暂无额度数据')].filter(Boolean).join(' · ')
  return <div className="quota-strip" title={detail}>
    {selectable ? <select aria-label={tr('额度来源')} value={choice} onChange={e => setChoice(e.target.value)}>
      <option value="">{choice ? tr('跟随当前终端') : label + ' · ' + tr('自动')}</option>
      <option value="codex">{machine || tr('本机')} · Codex</option>
      <option value="gemini">{machine || tr('本机')} · AGY · Gemini</option>
      <option value="claude">{machine || tr('本机')} · AGY · Claude/GPT</option>
    </select> : <span>{label}</span>}{tr('剩余')}
    {windows.map(({window, percent, reset}) => <span key={window} className="quota-window"
      title={reset && percent != null ? tr('重置时间 · {0}', new Date(reset).toLocaleString()) : detail}>
      {window === 'weekly' ? tr('周') : '5h'}
      <b data-level={percent == null ? 'unknown' : percent <= 10 ? 'low' : percent <= 25 ? 'warn' : 'ok'}>
        {query.isLoading ? '…' : percent == null ? '—' : percent + '%'}
      </b>
    </span>)}
  </div>
}
