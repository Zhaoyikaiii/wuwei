import {useSyncExternalStore} from 'react'
import {chooseModel, modelKey, selectedModel, subscribeModels} from './agentModels'
import {Icon} from './Icon'
import {tr} from './i18n.ts'
import {ModelPopover, useModelDisplayName} from './ModelPopover'

// Herdr launches the selected CLI with --model. Opening the menu never starts a session.
export function AgentModelPicker({root, provider, disabled, hint, value: pending, onSelect}: {
  root: string; provider: string; disabled?: boolean; hint?: string; value?: string; onSelect?: (model: string) => void
}) {
  const key = modelKey(root, provider)
  const stored = useSyncExternalStore(subscribeModels, () => selectedModel(root, provider), () => '')
  const value = pending ?? stored
  const display = useModelDisplayName(provider, value) || tr('默认模型')
  const title = value || tr('默认模型')

  if (!provider?.startsWith('herdr:') || provider === 'herdr:shell' || provider === 'herdr:terminal') return null

  return <ModelPopover
    key={key}
    label={tr('选择模型')}
    agent={provider}
    model={value}
    hint={hint}
    trigger={{
      className: 'agent-model-button',
      disabled: disabled || !root,
      title: hint || provider + ' · ' + title,
      'aria-label': tr('选择模型') + ' · ' + provider + ' · ' + title,
      'aria-description': hint,
      children: <><span>{display}</span><Icon name="down" /></>,
    }}
    onSelect={(_agent, model) => {
      if (disabled) return
      if (onSelect) onSelect(model)
      else chooseModel(key, model)
    }}
  />
}
