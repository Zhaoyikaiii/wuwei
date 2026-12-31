import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type KeyboardEvent} from 'react'
import {useQuery} from '@tanstack/react-query'
import {
  catalogCommandLabel, getModelCatalog, groupModelOptions, loadAgentModels,
  normalizeAgentKey, normalizeModelMachine, subscribeModelCatalog, supportsModelCatalog, validModelId,
} from './agentModels'
import {agentApi} from './api'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {ModelChoice} from './mygo'

// Hydrate pre-warmed server/disk model catalogs as soon as a view mounts.
export function useWarmAgentModels(enabled = true) {
  useQuery({
    queryKey: ['agent', 'providers'],
    queryFn: () => agentApi.providers(),
    enabled,
    staleTime: 60_000,
    retry: false,
  })
}

export function useModelDisplayName(agent: string, model: string, machine = '') {
  const key = normalizeAgentKey(agent)
  const targetMachine = normalizeModelMachine(machine)
  const catalog = useSyncExternalStore(
    subscribeModelCatalog,
    () => getModelCatalog(key, targetMachine),
    () => getModelCatalog(key, targetMachine),
  )
  if (!model) return ''
  const hit = catalog.models?.find(m => m.id === model)?.name
  return hit || model
}

export type ModelPopoverAgent = {
  id: string
  label: string
  installed?: boolean
}

export type ModelPopoverProps = {
  label: string
  trigger: ComponentPropsWithoutRef<'button'>
  agent: string
  model: string
  agents?: readonly ModelPopoverAgent[]
  machine?: string
  machineLabel?: string
  hint?: string
  crossAgentNotice?: string
  extraAction?: {label: string; run: () => void}
  onSelect: (agent: string, model: string) => void
  fetchModels?: (provider: string, refresh: boolean, machine?: string) => Promise<ModelChoice[]>
}

export function ModelPopover({
  label,
  trigger,
  agent,
  model,
  agents,
  machine,
  machineLabel,
  hint,
  crossAgentNotice,
  extraAction,
  onSelect,
  fetchModels = agentApi.herdrModels,
}: ModelPopoverProps) {
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const customRef = useRef<HTMLInputElement>(null)
  const railRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const currentAgent = normalizeAgentKey(agent)
  const targetMachine = normalizeModelMachine(machine)
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState(currentAgent)
  const [query, setQuery] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const [draft, setDraft] = useState(model)
  const [invalid, setInvalid] = useState(false)

  const split = (agents?.length ?? 0) > 1
  const activeAgent = open ? browsing : currentAgent
  const activeEntry = agents?.find(item => normalizeAgentKey(item.id) === activeAgent)
  const activeMissing = activeEntry?.installed === false
  const catalog = useSyncExternalStore(
    subscribeModelCatalog,
    () => getModelCatalog(activeAgent, targetMachine),
    () => getModelCatalog(activeAgent, targetMachine),
  )

  const supportsCli = supportsModelCatalog(activeAgent)
  const rawModels = useMemo(
    () => !activeMissing && catalog.models?.length ? catalog.models.map(m => ({value: m.id, label: m.name || m.id})) : [],
    [activeMissing, catalog.models],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rawModels
    return rawModels.filter(m => m.label.toLowerCase().includes(q) || m.value.toLowerCase().includes(q))
  }, [rawModels, query])

  const groups = useMemo(() => groupModelOptions(activeAgent, filtered), [activeAgent, filtered])
  const showDefault = !activeMissing && !query.trim()
  const isSameAgent = activeAgent === currentAgent
  const activeModel = isSameAgent ? model : ''
  const showSkeleton = !activeMissing && supportsCli && catalog.loading && !catalog.models?.length
  const showCustom = !activeMissing && (customOpen || !supportsCli || (!!catalog.error && !rawModels.length))
  const commandText = activeMissing ? '' : catalogCommandLabel(activeAgent)
  const countText = !activeMissing && catalog.models?.length ? String(catalog.models.length) : ''

  useEffect(() => {
    if (!open || activeMissing) return
    if (supportsModelCatalog(activeAgent)) {
      void loadAgentModels(activeAgent, fetchModels, false, targetMachine)
    }
  }, [open, activeAgent, activeMissing, targetMachine, fetchModels])

  useLayoutEffect(() => {
    if (!open) return
    const dialog = panelRef.current
    const anchor = buttonRef.current
    if (!dialog || !anchor) return
    function place() {
      const rect = anchor!.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom
      const above = below < dialog!.scrollHeight + 20 && rect.top > below
      dialog!.dataset.side = above ? 'above' : 'below'
      dialog!.style.maxHeight = Math.max(180, (above ? rect.top : below) - 16) + 'px'
      const width = dialog!.offsetWidth
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      const top = above ? Math.max(8, rect.top - dialog!.offsetHeight - 8) : rect.bottom + 8
      dialog!.style.left = left + 'px'
      dialog!.style.top = top + 'px'
      const tailX = Math.max(18, Math.min(width - 18, rect.left + rect.width / 2 - left))
      dialog!.style.setProperty('--ui-mp-tail-x', Math.round(tailX) + 'px')
    }
    place()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : undefined
    observer?.observe(dialog)
    observer?.observe(anchor)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, activeAgent, showCustom, catalog.loading, filtered.length])

  function close() {
    panelRef.current?.hidePopover?.()
    setOpen(false)
    buttonRef.current?.focus({preventScroll: true})
  }

  function handleShow() {
    let startAgent = normalizeAgentKey(agent)
    const startEntry = agents?.find(item => normalizeAgentKey(item.id) === startAgent)
    if (startEntry?.installed === false) {
      const available = agents?.find(item => item.installed !== false)
      if (available) startAgent = normalizeAgentKey(available.id)
    }
    const startMissing = agents?.find(item => normalizeAgentKey(item.id) === startAgent)?.installed === false
    setBrowsing(startAgent)
    setQuery('')
    setDraft(startAgent === currentAgent ? model : '')
    setInvalid(false)
    setCustomOpen(!startMissing && !supportsModelCatalog(startAgent))
    if (!startMissing && supportsModelCatalog(startAgent)) {
      void loadAgentModels(startAgent, fetchModels, false, targetMachine)
    }
  }

  function focusInitial() {
    const dialog = panelRef.current
    if (!dialog) return
    const target = dialog.querySelector<HTMLElement>('[aria-pressed=true]:enabled, [role=option][aria-selected=true]:enabled')
      ?? searchRef.current
      ?? dialog.querySelector<HTMLElement>('button:enabled, input:enabled')
    if (target) target.focus({preventScroll: true})
    else dialog.focus({preventScroll: true})
  }

  function switchAgent(nextId: string) {
    const next = normalizeAgentKey(nextId)
    setBrowsing(next)
    setQuery('')
    setInvalid(false)
    setDraft(next === currentAgent ? model : '')
    setCustomOpen(!supportsModelCatalog(next))
  }

  function commit(nextModel: string) {
    const cleaned = nextModel.trim()
    if (!validModelId(cleaned)) {
      setInvalid(true)
      return
    }
    if (trigger.disabled) return
    onSelect(activeAgent, cleaned)
    close()
  }

  function moveFocus(container: HTMLElement | null, delta: number) {
    if (!container) return
    const items = Array.from(container.querySelectorAll<HTMLButtonElement>('button:enabled'))
    if (!items.length) return
    const index = items.findIndex(el => el === document.activeElement)
    const next = index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length
    items[next].focus({preventScroll: true})
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const inRail = !!railRef.current?.contains(target)
      if (inInput && target === searchRef.current) {
        event.preventDefault()
        moveFocus(listRef.current, delta)
        return
      }
      if (!inInput) {
        event.preventDefault()
        moveFocus(inRail ? railRef.current : listRef.current, delta)
      }
      return
    }
    if (split && !inInput && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      const inRail = !!railRef.current?.contains(target)
      if (event.key === 'ArrowRight' && inRail) {
        event.preventDefault()
        const first = listRef.current?.querySelector<HTMLButtonElement>('button:enabled[aria-selected=true], button:enabled')
        first?.focus({preventScroll: true})
      } else if (event.key === 'ArrowLeft' && !inRail) {
        event.preventDefault()
        const active = railRef.current?.querySelector<HTMLButtonElement>('button:enabled[aria-pressed=true], button:enabled')
        active?.focus({preventScroll: true})
      }
    }
  }

  function toggleFallback() {
    const dialog = panelRef.current
    if (!dialog) return
    if (typeof dialog.showPopover === 'function') return
    if (open) {
      setOpen(false)
    } else {
      handleShow()
      setOpen(true)
    }
  }

  return <>
    <style href="wuwei-model-popover" precedence="default">{css}</style>
    <button
      {...trigger}
      ref={buttonRef}
      type="button"
      className={trigger.className ?? 'ui-mp-trigger'}
      popoverTarget={id}
      aria-controls={id}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={trigger['aria-label'] ?? label}
      onPointerEnter={event => {
        trigger.onPointerEnter?.(event)
        const currentMissing = agents?.find(item => normalizeAgentKey(item.id) === currentAgent)?.installed === false
        if (!open && !trigger.disabled && !currentMissing && supportsModelCatalog(currentAgent) && !getModelCatalog(currentAgent, targetMachine).models?.length) {
          void loadAgentModels(currentAgent, fetchModels, false, targetMachine)
        }
      }}
      onClick={event => {
        trigger.onClick?.(event)
        if (!event.defaultPrevented) toggleFallback()
      }}
    />
    <div
      id={id}
      ref={panelRef}
      className="ui-mp"
      data-split={split || undefined}
      data-open={open || undefined}
      popover="auto"
      role={open ? 'dialog' : undefined}
      aria-label={open ? label : undefined}
      tabIndex={-1}
      onBeforeToggle={event => {
        const nextOpen = event.newState === 'open'
        setOpen(nextOpen)
        if (nextOpen) handleShow()
      }}
      onToggle={event => {
        if (event.newState === 'open') focusInitial()
      }}
      onKeyDown={handleKeyDown}
      onBlur={event => {
        const next = event.relatedTarget as Node | null
        if (next && next !== buttonRef.current && !event.currentTarget.contains(next)) {
          panelRef.current?.hidePopover?.()
          setOpen(false)
        }
      }}
    >
      {open && <div className="ui-mp-shell">
        {split && <aside ref={railRef} className="ui-mp-rail" aria-label={tr('本机智能体')}>
          <div className="ui-mp-rail-list">
            <span className="ui-mp-rail-head">{tr('本机智能体')}</span>
            {agents!.map(item => {
              const key = normalizeAgentKey(item.id)
              const selected = key === activeAgent
              const isCurrent = key === currentAgent
              const entry = getModelCatalog(key, targetMachine)
              const missing = item.installed === false
              const count = missing
                ? tr('未装')
                : entry.loading && !entry.models?.length
                  ? '…'
                  : entry.models?.length
                    ? String(entry.models.length)
                    : ''
              return (
                <button
                  key={item.id}
                  type="button"
                  className="ui-mp-agent"
                  aria-pressed={selected}
                  data-current={isCurrent || undefined}
                  data-missing={missing || undefined}
                  disabled={missing}
                  onClick={() => switchAgent(key)}
                >
                  <span className="ui-mp-agent-name">
                    {item.label}
                    {isCurrent && !selected && <i className="ui-mp-dot" aria-hidden="true" />}
                  </span>
                  {count && <span className="ui-mp-count">{count}</span>}
                </button>
              )
            })}
          </div>
          {machineLabel && <div className="ui-mp-host" title={machineLabel}>{machineLabel}</div>}
        </aside>}

        <div className="ui-mp-pane">
          {!activeMissing && <div className="ui-mp-top">
            {supportsCli ? <>
              <div className="ui-mp-search">
                <Icon name="search" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={tr('筛选模型…')}
                  aria-label={tr('筛选模型')}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && filtered.length > 0) {
                      e.preventDefault()
                      commit(filtered[0].value)
                    }
                  }}
                />
              </div>
              <button
                type="button"
                className="ui-mp-refresh"
                aria-label={tr('刷新模型列表')}
                title={tr('刷新模型列表')}
                disabled={catalog.loading}
                onClick={() => void loadAgentModels(activeAgent, fetchModels, true, targetMachine)}
              >
                <Icon name="refresh" />
              </button>
            </> : <div className="ui-mp-fallback-note">{tr('不支持列出模型 · 可输入模型 ID')}</div>}
          </div>}

          {activeMissing ? <div className="ui-mp-alert" role="status">
            <span>{tr('当前机器未安装 {0}，请切换可用机器或智能体', activeAgent)}</span>
          </div> : catalog.error && <div className="ui-mp-alert" role="status">
            <span>{catalog.models?.length
              ? tr('刷新失败，已保留上次列表')
              : catalog.error !== 'empty' ? catalog.error : tr('未能读取模型列表')}</span>
            <button type="button" onClick={() => void loadAgentModels(activeAgent, fetchModels, true, targetMachine)}>{tr('重试')}</button>
          </div>}

          <div ref={listRef} className="ui-mp-list" role="listbox" aria-label={tr('可用模型')}>
            {showSkeleton ? <div className="ui-mp-skeleton" role="status" aria-label={tr('正在读取智能体模型…')}>
              <span className="ui-mp-loading-copy">{tr('正在读取智能体模型…')}</span>
              <div className="ui-mp-skel-row" /><div className="ui-mp-skel-row" /><div className="ui-mp-skel-row" />
            </div> : <>
              {showDefault && (
                <button
                  type="button"
                  role="option"
                  className="ui-mp-option ui-mp-default"
                  aria-selected={isSameAgent && !activeModel}
                  onClick={() => commit('')}
                >
                  <span className="ui-mp-option-copy">
                    <span className="ui-mp-option-title">{tr('默认模型')}</span>
                    <span className="ui-mp-option-id">{tr('跟随 {0} CLI 默认配置', activeAgent)}</span>
                  </span>
                  <span className="ui-mp-option-side">
                    {isSameAgent && !activeModel ? <Icon name="check" /> : 'default'}
                  </span>
                </button>
              )}

              {groups.map(group => (
                <div key={group.label || 'all'} className="ui-mp-group">
                  {group.label && <div className="ui-mp-group-head">
                    <span>{group.label}</span>
                    <span className="ui-mp-count">{group.items.length}</span>
                  </div>}
                  {group.items.map(item => {
                    const checked = isSameAgent && activeModel === item.value
                    return (
                      <button
                        key={item.value}
                        type="button"
                        role="option"
                        className="ui-mp-option"
                        aria-selected={checked}
                        onClick={() => commit(item.value)}
                      >
                        <span className="ui-mp-option-copy">
                          <span className="ui-mp-option-title">{item.label}</span>
                          {item.label !== item.value && <span className="ui-mp-option-id">{item.value}</span>}
                        </span>
                        {checked && <span className="ui-mp-option-side"><Icon name="check" /></span>}
                      </button>
                    )
                  })}
                </div>
              ))}

              {!filtered.length && !showDefault && (
                <p className="ui-mp-empty" role="status">{tr('没有匹配的模型')}</p>
              )}
            </>}
          </div>

          {!isSameAgent && crossAgentNotice && (
            <div className="ui-mp-handoff" role="status">{crossAgentNotice}</div>
          )}

          {showCustom && <div className="ui-mp-custom">
            <input
              ref={customRef}
              value={draft}
              spellCheck={false}
              autoComplete="off"
              aria-label={tr('模型 ID')}
              placeholder={tr('自定义模型 ID')}
              aria-invalid={invalid}
              aria-describedby={invalid ? id + '-err' : undefined}
              onChange={e => { setDraft(e.target.value); setInvalid(false) }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  commit(draft)
                }
              }}
            />
            <button type="button" className="ui-mp-apply" onClick={() => commit(draft)}>{tr('应用')}</button>
          </div>}
          {invalid && <p id={id + '-err'} className="ui-mp-err" role="alert">
            {tr('模型 ID 最多 128 个字符，须以英文字母或数字开头，只能包含英文字母、数字和 . _ : @ / + -。')}
          </p>}

          <div className="ui-mp-foot">
            <span className="ui-mp-source">
              {commandText
                ? `${commandText}${countText ? ' · ' + countText : ''}`
                : hint || tr('实际可用模型取决于智能体和账号。')}
            </span>
            <div className="ui-mp-foot-actions">
              {!activeMissing && supportsCli && (
                <button
                  type="button"
                  className="ui-mp-link"
                  aria-expanded={customOpen}
                  onClick={() => {
                    setCustomOpen(v => !v)
                    requestAnimationFrame(() => customRef.current?.focus({preventScroll: true}))
                  }}
                >
                  {tr('自定义 ID')}
                </button>
              )}
              {extraAction && (
                <button
                  type="button"
                  className="ui-mp-link"
                  onClick={() => { close(); extraAction.run() }}
                >
                  {extraAction.label}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>}
    </div>
  </>
}

const css = `
.ui-mp-trigger {
  display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 240px;
  height: 30px; padding: 0 8px; border: 0; border-radius: var(--aui-radius);
  background: transparent; color: var(--aui-muted);
  font: 500 var(--aui-text-xs)/1.4 var(--font-mono); font-variant-numeric: tabular-nums;
  transition: background-color var(--aui-dur-fast) var(--aui-ease), color var(--aui-dur-fast) var(--aui-ease);
}
.ui-mp-trigger:is(:enabled:hover, [aria-expanded=true]) { background: var(--aui-row-hover); color: var(--aui-ink); }
.ui-mp-trigger:focus-visible { outline: 2px solid var(--aui-muted); outline-offset: 1px; }
.ui-mp-trigger > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-mp-trigger .icon { width: 12px; height: 12px; flex: none; color: var(--aui-muted); }

.ui-mp {
  --ui-mp-bg: var(--aui-surface);
  --ui-mp-rail: var(--aui-panel);
  --ui-mp-tail-x: 48px;
  container: ui-mp / inline-size;
  position: fixed; inset: auto; margin: 0; padding: 0;
  width: min(336px, 100dvw - 16px);
  max-width: none; overflow: visible;
  border: 0; border-radius: var(--aui-radius-lg);
  background: var(--ui-mp-bg); color: var(--aui-ink);
  outline: 1px solid var(--aui-border-strong);
  box-shadow: var(--aui-shadow-popover);
  font: 400 var(--aui-text-sm)/1.45 var(--aui-font);
  text-align: start;
}
.ui-mp[data-split=true] { width: min(468px, 100dvw - 16px); }
.ui-mp:not(:popover-open):not([data-open=true]) { display: none; }
.ui-mp:popover-open, .ui-mp[data-open=true] { display: block; }
@media (prefers-reduced-motion: no-preference) {
  .ui-mp:popover-open { animation: ui-mp-in var(--aui-dur-fast) var(--aui-ease); transform-origin: var(--ui-mp-tail-x) top; }
  .ui-mp[data-side=above]:popover-open { transform-origin: var(--ui-mp-tail-x) bottom; }
}
@keyframes ui-mp-in {
  from { opacity: 0; transform: translateY(4px) scale(0.98); }
  to { opacity: 1; transform: none; }
}
.ui-mp::after {
  content: ""; position: absolute; left: calc(var(--ui-mp-tail-x) - 5px); width: 10px; height: 10px;
  background: var(--ui-mp-bg); transform: rotate(45deg); pointer-events: none;
}
.ui-mp[data-side=above]::after { bottom: -5px; border-right: 1px solid var(--aui-border-strong); border-bottom: 1px solid var(--aui-border-strong); }
.ui-mp[data-side=below]::after { top: -5px; border-left: 1px solid var(--aui-border-strong); border-top: 1px solid var(--aui-border-strong); }

.ui-mp-shell {
  display: flex; min-width: 0; max-height: inherit;
  border-radius: var(--aui-radius-lg); overflow: hidden;
  background: var(--ui-mp-bg);
}
.ui-mp-rail {
  flex: none; width: 136px; display: flex; flex-direction: column; justify-content: space-between;
  padding: 8px; gap: 8px; background: var(--ui-mp-rail);
  border-inline-end: 1px solid var(--aui-border);
}
.ui-mp-rail-list { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ui-mp-rail-head { padding: 4px 8px 6px; font-size: var(--aui-text-xs); font-weight: 500; color: var(--aui-muted); }
.ui-mp-agent {
  position: relative; display: flex; align-items: center; justify-content: space-between; gap: 6px;
  width: 100%; min-height: 34px; padding: 0 8px 0 10px; border: 0; border-radius: var(--aui-radius);
  background: transparent; color: var(--aui-nav); font: 400 var(--aui-text-sm)/1.4 var(--aui-font);
  transition: background-color var(--aui-dur-fast) var(--aui-ease), color var(--aui-dur-fast) var(--aui-ease);
}
.ui-mp-agent:enabled:hover { background: var(--aui-row-hover); color: var(--aui-ink); }
.ui-mp-agent[aria-pressed=true] { background: var(--ui-al-selected); color: var(--aui-ink); font-weight: 500; }
.ui-mp-agent[aria-pressed=true]::before {
  content: ""; position: absolute; left: 2px; top: 50%; width: 2px; height: 14px;
  transform: translateY(-50%); border-radius: var(--aui-radius-sm); background: var(--wuwei-accent);
}
.ui-mp-agent[data-missing=true] { opacity: 0.48; cursor: default; }
.ui-mp-agent-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-mp-dot { width: 5px; height: 5px; border-radius: var(--aui-radius-round); background: var(--aui-muted); flex: none; }
.ui-mp-count { flex: none; font: var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric: tabular-nums; color: var(--aui-muted); }
.ui-mp-host {
  padding: 4px 8px 2px; font: var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric: tabular-nums;
  color: var(--aui-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.ui-mp-pane { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; padding: 10px; max-height: inherit; }
.ui-mp-top { display: flex; align-items: center; gap: 6px; flex: none; }
.ui-mp-search { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
.ui-mp-search .icon {
  position: absolute; left: 9px; width: 13px; height: 13px; pointer-events: none; color: var(--aui-muted);
}
.ui-mp-search input {
  width: 100%; min-width: 0; height: 32px; padding: 0 9px 0 28px;
  border-radius: var(--aui-radius); background: var(--aui-panel); border: 1px solid var(--aui-border);
  color: var(--aui-ink); font: 400 var(--aui-text-sm)/1.4 var(--aui-font);
}
.ui-mp-search input:focus-visible { outline: none; border-color: var(--aui-muted); }
.ui-mp-refresh {
  flex: none; width: 32px; height: 32px; display: grid; place-items: center; border: 0;
  border-radius: var(--aui-radius); background: var(--aui-panel); color: var(--aui-muted);
  transition: background-color var(--aui-dur-fast) var(--aui-ease), color var(--aui-dur-fast) var(--aui-ease);
}
.ui-mp-refresh:enabled:hover { background: var(--aui-row-hover); color: var(--aui-ink); }
.ui-mp-refresh .icon { width: 13px; height: 13px; }
.ui-mp-fallback-note {
  flex: 1; padding: 6px 9px; border-radius: var(--aui-radius); background: var(--aui-panel);
  color: var(--aui-muted); font-size: var(--aui-text-xs);
}

.ui-mp-alert {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 9px; border-radius: var(--aui-radius); background: var(--ui-al-amber-soft); color: var(--ui-al-amber-ink);
  font-size: var(--aui-text-xs); flex: none;
}
.ui-mp-alert button {
  flex: none; height: 24px; padding: 0 8px; border: 0; border-radius: var(--aui-radius);
  background: var(--ui-al-amber-bg); color: var(--ui-al-amber-ink); font-size: var(--aui-text-xs); font-weight: 500;
}

.ui-mp-list {
  flex: 1; min-height: 0; max-height: 268px; overflow: auto; overscroll-behavior: contain;
  display: flex; flex-direction: column; gap: 2px;
}
.ui-mp-group { display: flex; flex-direction: column; gap: 2px; }
.ui-mp-group + .ui-mp-group { margin-top: 6px; }
.ui-mp-group-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 4px 9px 2px; font: var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric: tabular-nums;
  color: var(--aui-muted); letter-spacing: 0.04em;
}
.ui-mp-option {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;
  min-height: 36px; padding: 6px 9px; border: 0; border-radius: var(--aui-radius);
  background: transparent; color: var(--aui-ink); text-align: left;
  transition: background-color var(--aui-dur-fast) var(--aui-ease);
}
.ui-mp-option:enabled:hover, .ui-mp-option:focus-visible { background: var(--aui-row-hover); outline: none; }
.ui-mp-option[aria-selected=true] { background: var(--aui-control); font-weight: 500; }
.ui-mp-option-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ui-mp-option-title { font-size: var(--aui-text-sm); line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-mp-option-id {
  font: var(--aui-text-xs)/1.45 var(--font-mono); font-variant-numeric: tabular-nums;
  color: var(--aui-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ui-mp-option-side {
  flex: none; display: inline-flex; align-items: center; color: var(--aui-muted);
  font: var(--aui-text-xs)/1.45 var(--font-mono); font-variant-numeric: tabular-nums;
}
.ui-mp-option[aria-selected=true] .ui-mp-option-side { color: var(--aui-ink); }
.ui-mp-option-side .icon { width: 14px; height: 14px; }

.ui-mp-skeleton { display: flex; flex-direction: column; gap: 6px; padding: 4px 2px; }
.ui-mp-loading-copy { padding: 0 6px; font-size: var(--aui-text-xs); color: var(--aui-muted); }
.ui-mp-skel-row { height: 38px; border-radius: var(--aui-radius); background: var(--aui-panel); }
.ui-mp-empty { margin: 0; padding: 14px 9px; font-size: var(--aui-text-xs); color: var(--aui-muted); text-align: center; }

.ui-mp-handoff {
  padding: 6px 9px; border-radius: var(--aui-radius); background: var(--ui-al-amber-soft); color: var(--ui-al-amber-ink);
  font-size: var(--aui-text-xs); flex: none;
}

.ui-mp-custom { display: flex; align-items: center; gap: 6px; padding-top: 4px; flex: none; }
.ui-mp-custom input {
  flex: 1; min-width: 0; height: 32px; padding: 0 9px; border-radius: var(--aui-radius);
  border: 1px solid var(--aui-border); background: var(--aui-panel); color: var(--aui-ink);
  font: var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric: tabular-nums;
}
.ui-mp-custom input:focus-visible { outline: none; border-color: var(--aui-muted); }
.ui-mp-apply {
  flex: none; height: 32px; padding: 0 11px; border: 0; border-radius: var(--aui-radius);
  background: var(--aui-primary); color: var(--aui-on-primary); box-shadow: var(--aui-shadow-specular);
  font: 500 var(--aui-text-xs)/1 var(--aui-font);
}
.ui-mp-err { margin: 0; padding: 0 2px; font-size: var(--aui-text-xs); color: var(--aui-danger); overflow-wrap: anywhere; }

.ui-mp-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 4px; flex: none;
}
.ui-mp-source {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric: tabular-nums; color: var(--aui-muted);
}
.ui-mp-foot-actions { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.ui-mp-link {
  border: 0; padding: 2px 4px; border-radius: var(--aui-radius); background: transparent;
  color: var(--aui-muted); font: 500 var(--aui-text-xs)/1.4 var(--aui-font);
}
.ui-mp-link:enabled:hover { background: var(--aui-row-hover); color: var(--aui-ink); }
.ui-mp :focus-visible { outline: 2px solid var(--aui-muted); outline-offset: -2px; }

@container ui-mp (max-width: 360px) {
  .ui-mp-shell { flex-direction: column; }
  .ui-mp-rail { width: 100%; border-inline-end: 0; padding: 8px 10px 4px; gap: 4px; }
  .ui-mp-rail-head, .ui-mp-host { display: none; }
  .ui-mp-rail-list { flex-direction: row; overflow-x: auto; gap: 4px; scrollbar-width: none; }
  .ui-mp-rail-list::-webkit-scrollbar { display: none; }
  .ui-mp-agent { width: auto; flex: 1 0 auto; justify-content: center; gap: 4px; min-height: 30px; padding: 0 7px; font-size: var(--aui-text-xs); }
  .ui-mp-agent[aria-pressed=true]::before { display: none; }
}
@media (pointer: coarse) {
  .ui-mp-option, .ui-mp-agent { min-height: 44px; }
  .ui-mp-refresh, .ui-mp-apply { min-height: 38px; }
}
`
