import {useEffect, useState} from 'react'
import {formatResetCountdown} from './quotaCountdown'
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

function useQuota(machine: string, provider: string, online: boolean) {
  return useQuery({
    queryKey: ['quota', machine, provider],
    queryFn: () => agentApi.quota(machine, provider),
    enabled: online && (provider === 'codex' || provider === 'agy'),
    retry: false, staleTime: 60_000, refetchInterval: 120_000, networkMode: 'always',
  })
}

function QuotaDetails({machine, provider, model}: {machine: string; provider: string; model: string}) {
  const query = useQuota(machine, provider, true)
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return <div className="quota-details">
    <strong title={machine}>{machine || tr('本机')}</strong>
    {quotaWindows(query.isError ? [] : query.data?.buckets || [], model, now).map(({window, reset, percent}) =>
      <div key={window} data-low={percent != null && percent <= 10}>
        {window === 'weekly' ? tr('周') : '5h'} <b>{query.isLoading ? '…' : percent == null ? '—' : percent + '%'}</b>
        {percent != null && percent <= 10 && <em>{tr('额度低')}</em>}
        <small>{reset && percent != null ? formatResetCountdown(new Date(reset).toISOString()) : query.isError ? tr('读取失败') : ''}</small>
      </div>)}
  </div>
}

export function QuotaStrip({source, machines}: {source: ReturnType<typeof quotaSource>; machines?: string[]}) {
  const [choice, setChoice] = useState('')
  const [expanded, expand] = useState(false)
  const {machine} = source
  const provider = !choice ? source.provider : choice === 'codex' ? 'codex' : 'agy'
  const model = choice || source.model
  const query = useQuota(machine, provider, source.online)
  const windows = quotaWindows(!source.online || query.isError ? [] : query.data?.buckets || [], model, Date.now())
  const name = provider === 'agy' ? (/claude|gpt/i.test(model) ? 'AGY · Claude/GPT' : 'AGY · Gemini')
    : provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : 'Gemini'
  const label = [machine || tr('本机'), name].join(' · ')
  const detail = [label, query.data?.updated_at && new Date(query.data.updated_at).toLocaleString(),
    windows.every(w => w.percent == null) && tr('暂无额度数据')].filter(Boolean).join(' · ')
  const supported = provider === 'codex' || provider === 'agy'
  return <>
    {machines && expanded && supported && <div className="quota-comparison" aria-label={tr('已连接机器的剩余额度')}>
      {machines.map(m => <QuotaDetails key={m} provider={provider} model={model} machine={m} />)}
    </div>}
    <div className="quota-strip" title={detail}>
    {machines ? <select aria-label={tr('额度来源')} value={choice} onChange={e => setChoice(e.target.value)}>
      <option value="">{choice ? tr('跟随当前终端') : label + ' · ' + tr('自动')}</option>
      <option value="codex">{machine || tr('本机')} · Codex</option>
      <option value="gemini">{machine || tr('本机')} · AGY · Gemini</option>
      <option value="claude">{machine || tr('本机')} · AGY · Claude/GPT</option>
    </select> : <span>{label}</span>}{tr('剩余')}
    {windows.map(({window, percent, reset}) => <span key={window} className="quota-window"
      title={reset && percent != null ? formatResetCountdown(new Date(reset).toISOString()) + ' · ' + new Date(reset).toLocaleString() : detail}>
      {window === 'weekly' ? tr('周') : '5h'}
      <b data-level={percent == null ? 'unknown' : percent <= 10 ? 'low' : percent <= 25 ? 'warn' : 'ok'}>
        {query.isLoading ? '…' : percent == null ? '—' : percent + '%'}
      </b>
    </span>)}
    {machines && supported && <button className="quota-compare" aria-expanded={expanded} title={tr('已连接机器的剩余额度')}
      onClick={() => expand(!expanded)}>{expanded ? tr('收起') : tr('明细')}</button>}
    </div>
  </>
}
