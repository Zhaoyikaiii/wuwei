import {useState} from 'react'
import type {Engine, HerdrMachine} from './api'
import {tr} from './i18n'
import {approvalOptions, type SessionApproval} from './sessionApproval'

type Target = {
  provider?: Engine['provider']
  machine?: HerdrMachine
  scope: string[]
  disabled: boolean
  yolo?: boolean
  className?: string
}

// An opt-in belongs to this launch only. Switching away and back must not restore it.
export function useSessionApproval({provider, machine, scope, disabled, yolo, className = ''}: Target) {
  const key = JSON.stringify([provider, ...scope])
  const [choice, setChoice] = useState<{key: string; mode: SessionApproval}>()
  const options = provider ? approvalOptions(provider, machine?.metrics?.agents?.[provider]?.version) : []
  const valid = choice?.key === key && options.some(o => o.mode === choice.mode && !o.disabled)
  if (choice && !valid) setChoice(undefined)
  const mode = valid ? choice.mode : 'default'
  const picker = options.length > 0 && <label className={`session-approval ${className}`.trim()}>
    <span>{tr('本次审批')}</span>
    <select aria-label={tr('本次审批')} value={mode} disabled={disabled}
      onChange={e => {
        const option = options.find(o => o.mode === e.target.value && !o.disabled)
        setChoice(option && {key, mode: option.mode})
      }}>
      <option value="default">{yolo ? tr('沿用 YOLO') : tr('跟随 Agent')}</option>
      {options.map(o => {
        const label = o.mode === 'auto' ? tr('智能审批') : tr('自动接受编辑')
        return <option key={o.mode} value={o.mode} disabled={o.disabled}>
          {o.disabled ? tr('{0}（需升级）', label) : label}
        </option>
      })}
    </select>
  </label>
  return {mode, picker}
}
