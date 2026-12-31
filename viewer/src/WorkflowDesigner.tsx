import {useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent} from 'react'
import {TraceWaterfall} from './TraceWaterfall'
import {defaultKeymap, history, historyKeymap, indentWithTab} from '@codemirror/commands'
import {yaml as yamlLang} from '@codemirror/lang-yaml'
import {editorHighlight} from './editorHighlight.ts'
import {Compartment, EditorState} from '@codemirror/state'
import {EditorView, highlightActiveLine, keymap, lineNumbers} from '@codemirror/view'
import {copyText, errorText, workflowApi} from './api'
import {useDesk} from './desk'
import {Icon} from './Icon'
import {SidebarSlot, useSidebarHost} from './shell/SidebarSlot'
import {DropdownMenu, TextField} from './ui'
import {tr} from './i18n.ts'
import {WorkflowAIChat} from './WorkflowAIChat'
import {WorkflowCanvas, WorkflowSteps, blockLabel, type Selection} from './WorkflowCanvas'
import {WorkflowInspector, entities, Field, relations, values} from './WorkflowInspector'
import {useWorkflowApprovalRecords, useWorkflowRoot, useWorkflowSnapshot} from './WorkflowControls'
import {WorkflowRunsView} from './WorkflowRunsView'
import {
  buildTraces, buildWorkflowAIPrompt, copyPositions, describeCron, describeRun, duplicateFlow,
  formatUpcomingRun, freshID, hasTrigger, ids, placeBlock, readDraft, removeNode, start, toFlow, writeDraft,
  type Block, type Draft, type Flow, type Position, type WorkflowTrace, type WorkflowFocusRequest,
} from './workflows'
import type {ScheduledJob, WorkflowPlan, WorkflowRecord, WorkflowSimulation, WorkflowView} from './mygo'

type LocateAction = (record: WorkflowRecord) => (() => void) | undefined

const setupBlocks: Block[] = ['trigger', 'guard']
const actionBlocks: Block[] = ['scaffold', 'set_property', 'agent_prompt']
const yamlReadOnly = new Compartment()

function YamlEditor({value, disabled, onChange}: {value: string; disabled: boolean; onChange: (next: string) => void}) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const syncingRef = useRef(false)
  const liveChange = useRef(onChange)
  liveChange.current = onChange
  const normalized = value.replace(/\r\n/g, '\n')
  const status = useMemo(() => {
    try {
      const parsed = readDraft(value)
      return {ok: true as const, count: parsed.workflows.length}
    } catch (e) {
      return {ok: false as const, message: errorText(e)}
    }
  }, [value])

  useEffect(() => {
    const parent = host.current
    if (!parent) return
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: normalized,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          history(),
          yamlLang(),
          editorHighlight,
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          yamlReadOnly.of(EditorState.readOnly.of(disabled)),
          EditorView.updateListener.of(u => {
            if (u.docChanged && !syncingRef.current) liveChange.current(u.state.doc.toString())
          }),
        ],
      }),
    })
    viewRef.current = view
    return () => { view.destroy(); viewRef.current = null }
  }, [])

  useEffect(() => {
    viewRef.current?.dispatch({effects: yamlReadOnly.reconfigure(EditorState.readOnly.of(disabled))})
  }, [disabled])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    if (cur !== normalized) {
      syncingRef.current = true
      view.dispatch({changes: {from: 0, to: cur.length, insert: normalized}})
      syncingRef.current = false
    }
  }, [normalized])

  return <div className="wf-yaml-wrap">
    <div className="wf-yaml-editor" ref={host} aria-label=".wuwei/workflows.yaml" />
    <div className="wf-yaml-foot" data-ok={status.ok}>
      <Icon name={status.ok ? 'check' : 'alert'} />
      <span>{status.ok ? tr('YAML 有效 · {0} 条工作流', status.count) : status.message}</span>
      <code>.wuwei/workflows.yaml</code>
    </div>
  </div>
}

function Trace({trace, newest, locate}: {trace: WorkflowTrace; newest: boolean; locate?: LocateAction}) {
  const [open, setOpen] = useState(newest || trace.running > 0 || trace.failed > 0 || trace.blocked > 0)
  useEffect(() => {
    if (trace.running > 0) setOpen(true)
  }, [trace.running])
  const issues = [
    trace.failed > 0 && tr('失败') + ' ' + trace.failed,
    trace.blocked > 0 && tr('已阻止') + ' ' + trace.blocked,
  ].filter(Boolean).join(' · ')
  const triggerText = trace.trigger === 'created'
    ? tr('新建时')
    : trace.trigger.startsWith('manual:') ? tr('手动立即执行')
    : trace.trigger.startsWith('schedule: ')
      ? describeCron(trace.trigger.slice('schedule: '.length))
      : trace.trigger
  return <details className="wf-trace" data-running={trace.running > 0} open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>
      <Icon name="right" /><b className="ui-meta">{trace.path}</b>
      <time dateTime={trace.time}>{new Date(trace.time).toTimeString().slice(0, 8)}</time>
      <span className="wf-trace-meta">
        {triggerText && <span>{triggerText}</span>}
        <span>{tr('{0} 步', trace.total)}</span>
        {issues ? <span className="wf-trace-issues">{issues}</span> : trace.running > 0 && tr('执行中')}
      </span>
    </summary>
    {open && <TraceWaterfall roots={trace.roots} locate={locate}/>}
  </details>
}

function Activity({traces, locate}: {traces: WorkflowTrace[]; locate?: LocateAction}) {
  return <div className="wf-traces">{traces.map((trace, i) =>
    <Trace key={trace.causation_id} trace={trace} newest={i === 0} locate={locate} />)}</div>
}

function Simulation({flow, plan, run, runNow, dirty, busy, reset, locate}: {
  flow: Flow; plan: WorkflowPlan | null; run: (event: WorkflowSimulation) => void; runNow: () => void; dirty: boolean; busy: boolean; reset: () => void; locate?: LocateAction
}) {
  const {nodes, schema} = useDesk()
  const t = flow.trigger, isSchedule = t.type === 'schedule', field = t.field || 'status', opts = values(schema, t.entity || '', field)
  const [path, setPath] = useState(''), [from, setFrom] = useState(t.from || ''), [to, setTo] = useState(t.to || '')
  const paths = nodes.filter(n => n.node_type === t.entity).map(n => n.path)
  return <section className="wf-inspector">
    <div className="wf-inspect-head">
      <span className="wf-node-badge neutral"><Icon name={isSchedule ? 'clock' : 'play'} /></span>
      <div>
        <h3>{tr('模拟运行')}</h3>
        <small>{isSchedule ? `${tr('定时执行')} · ${describeCron(t.cron)}` : `${t.entity} · ${t.type === 'created' ? tr('新建时') : field}`}</small>
      </div>
    </div>
    <p className="wf-hint">{isSchedule ? tr('预览定时触发时的提示词与派发目标，或立即执行一次已保存的定时工作流。') : tr('使用当前草稿，只预览本次事件的动作，不写入笔记。')}</p>
    <div className="wf-section">
      {!isSchedule && <>
        <Field label={tr('触发笔记')} options={paths} empty={tr('模拟笔记')} value={path} set={p => { setPath(p); reset() }} />
        {t.type !== 'created' && <div className="wf-field-grid">
          <Field label={tr('原值')} options={opts} empty={path ? tr('当前值') : tr('空值')} value={from} set={v => { setFrom(v); reset() }} />
          <Field label={tr('新值')} options={opts} value={to} set={v => { setTo(v); reset() }} />
        </div>}
        {flow.guard?.relation && !path && <div className="wf-notice"><Icon name="alert" /><span>{tr('请选择真实笔记来检查关系。')}</span></div>}
      </>}
      <div className={isSchedule ? 'wf-field-grid' : undefined}>
        <button className="primary-button wf-run-btn" disabled={busy || (!isSchedule && t.type !== 'created' && !to)}
          onClick={() => run(isSchedule ? {type: 'schedule', workflow_id: flow.id} : {...t, path, from, to})}>
          {isSchedule ? tr('模拟预览') : tr('运行测试')}
        </button>
        {isSchedule && (
          <button className="plain-button wf-run-btn" disabled={busy || dirty} title={dirty ? tr('请先保存后再立即执行') : tr('立即派发执行该定时工作流')}
            onClick={runNow}>
            {tr('立即执行')}
          </button>
        )}
      </div>
    </div>
    {plan && <div className="wf-section" role="status">
      <div className="wf-sim-summary" data-matched={plan.matched.length > 0}>
        <Icon name={plan.matched.length ? 'check' : 'alert'} />
        <div>
          <h4>{plan.matched.length ? tr('匹配的工作流') : tr('没有匹配的工作流')}</h4>
          {!plan.matched.length && <p>{tr('请检查启用状态、属性变化和条件。')}</p>}
        </div>
      </div>
      <Activity traces={buildTraces(plan.actions)} locate={locate} />
    </div>}
  </section>
}

function navigateTabs(e: KeyboardEvent<HTMLDivElement>) {
  const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled')]
  const current = tabs.indexOf(e.target as HTMLButtonElement)
  if (current < 0) return
  let next: number
  if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = tabs.length - 1
  else if (e.key === 'ArrowRight') next = (current + 1) % tabs.length
  else if (e.key === 'ArrowLeft') next = (current + tabs.length - 1) % tabs.length
  else return
  e.preventDefault()
  tabs[next].focus()
  tabs[next].click()
}

export function WorkflowDesigner({focusRequest, onOpenNote, onDirtyChange, close, phone}: {
  phone?: boolean
  focusRequest?: WorkflowFocusRequest
  onOpenNote?: (path: string) => void
  onDirtyChange: (dirty: boolean) => void
  close: () => void
}) {
  const {root, groupId, schema} = useDesk()
  const snapshot = useWorkflowSnapshot(root)
  const rootRef = useWorkflowRoot(root)
  const winRef = useRef<HTMLDivElement>(null)
  const [pane, setPane] = useState<'steps' | 'list' | 'add' | 'details' | 'canvas'>('steps')
  const [width, setWidth] = useState(0)
  const compact = phone || width > 0 && width <= 820
  const [leftOpen, setLeftOpen] = useState(true)
  const [filter, setFilter] = useState('')
  const [rightOpen, setRightOpen] = useState(true)
  const [rightWidth, setRightWidth] = useState<number>()
  const splitDrag = useRef<{atX: number; baseW: number} | null>(null)

  const [view, setView] = useState<WorkflowView>()
  useWorkflowApprovalRecords('designer', view?.recent)
  const [draft, setDraft] = useState<Draft>({workflows: []})
  const [past, setPast] = useState<Draft[]>([])
  const [future, setFuture] = useState<Draft[]>([])
  const [index, setIndex] = useState(0), [selected, setSelected] = useState<Selection>(null)
  const [canvasKey, setCanvasKey] = useState(0)
  const [source, setSource] = useState('')
  const [viewMode, setViewMode] = useState<'canvas' | 'runs' | 'yaml'>(() => focusRequest?.panel === 'activity' ? 'runs' : 'canvas')
  const raw = viewMode === 'yaml'
  const [panel, setPanel] = useState<'inspect' | 'simulate' | 'ai'>('inspect')
  const [plan, setPlan] = useState<WorkflowPlan | null>(null), [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false)
  const editVersion = useRef(0)
  const renderedVersion = editVersion.current
  useLayoutEffect(() => onDirtyChange(dirty), [dirty, renderedVersion, onDirtyChange])
  useLayoutEffect(() => () => onDirtyChange(false), [onDirtyChange])
  const [synced, setSynced] = useState(false), [externalUpdate, setExternalUpdate] = useState<WorkflowView | null>(null)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null)
  const [pendingRunJob, setPendingRunJob] = useState<{root: string; job: ScheduledJob} | null>(null)
  const [launchedRunId, setLaunchedRunId] = useState<string>()
  const flow = draft.workflows[index]
  const runs = useMemo(() => buildTraces(view?.recent ?? []).map(describeRun)
    .sort((a, b) => b.rank - a.rank || Date.parse(b.trace.time) - Date.parse(a.trace.time)), [view?.recent])
  const alertCount = runs.filter(r => r.alert).length
  const scheduled = view?.scheduled ?? []
  const workflowNames = useMemo(() => new Map(draft.workflows.map(w => [w.id, w.name || w.id])), [draft.workflows])
  const workflowRecords = useMemo(() => new Map(draft.workflows.filter(w => w.record?.note).map(w => [w.id, w.record!.note!])), [draft.workflows])
  const latestRecord = runs[0]?.main
  const latestOutcome = latestRecord?.acknowledged ? null : runs[0]?.outcome

  const handledFocus = useRef<number | undefined>(undefined)
  const ready = !!view && !busy
  useEffect(() => {
    if (!ready || !focusRequest || handledFocus.current === focusRequest.seq) return
    handledFocus.current = focusRequest.seq
    const {panel, workflowId} = focusRequest
    const next = panel === 'activity' ? 'runs' : panel === 'inspect' ? 'canvas' : viewMode
    if (switchMode(next, {workflowId}) && panel === 'inspect') {
      setRightOpen(true); setPanel('inspect'); setPane('details')
    }
  }, [focusRequest?.seq, ready])

  function toggleAIChat() {
    if (!switchMode('canvas')) return
    if (compact) {
      setPane('details')
      setPanel('ai')
    } else if (rightOpen && panel === 'ai' && viewMode === 'canvas') {
      setPanel('inspect')
    } else {
      setRightOpen(true)
      setPanel('ai')
    }
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(winRef.current!)
    return () => observer.disconnect()
  }, [])
  const minRight = 240
  const maxRight = Math.max(280, Math.min(620, Math.round(width * 0.56)))
  const defaultRight = panel === 'ai' ? Math.max(320, Math.min(430, width * 0.34)) : Math.max(284, Math.min(380, width * 0.28))
  const clampRight = (size: number) => Math.round(Math.max(minRight, Math.min(maxRight, size)))
  const panelWidth = clampRight(rightWidth ?? defaultRight)

  function resizeFromKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 64 : 16
    if (e.key === 'ArrowLeft') setRightWidth(clampRight(panelWidth + step))
    else if (e.key === 'ArrowRight') setRightWidth(clampRight(panelWidth - step))
    else if (e.key === 'Home') setRightWidth(minRight)
    else if (e.key === 'End') setRightWidth(maxRight)
    else if (e.key === 'Enter') setRightWidth(undefined)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  function beginSplitResize(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    splitDrag.current = {atX: e.clientX, baseW: panelWidth}
  }
  function onSplitResize(e: PointerEvent<HTMLDivElement>) {
    const d = splitDrag.current
    if (!d) return
    setRightWidth(clampRight(d.baseW + d.atX - e.clientX))
  }
  function endSplitResize() { splitDrag.current = null }

  async function copyAIPrompt() {
    const prompt = buildWorkflowAIPrompt({root, schema, flow, error})
    try {
      await copyText(prompt)
      setCopiedPrompt(true)
      window.setTimeout(() => setCopiedPrompt(false), 1800)
    } catch (e) { setError(errorText(e)) }
  }

  function showWorkflow(i: number, replaced = false) {
    if (i !== index || replaced) setCanvasKey(k => k + 1)
    setIndex(i); setSelected(null); setPlan(null)
  }
  function load(v: WorkflowView, fromExternal = false) {
    setConfirm(null); setExternalUpdate(null); setView(v); setSource(v.yaml || 'workflows: []\n'); setError(v.error || '')
    setPast([]); setFuture([])
    if (fromExternal) {
      setSynced(true)
      window.setTimeout(() => setSynced(false), 2600)
    }
    if (v.error) { switchMode('yaml', {fromLoad: true}); return }
    setDraft({max_depth: v.max_depth, workflows: v.workflows.map(toFlow)})
    const i = Math.max(0, Math.min(index, v.workflows.length - 1))
    showWorkflow(i, flow?.id !== v.workflows[i]?.id || fromExternal)
    setDirty(false)
  }
  function updateMetadata(v: WorkflowView) {
    setView(current => current && {...current, recent: v.recent, scheduled: v.scheduled})
  }
  // The button retains the callback from the render that started its save.
  function scheduleSaved(v: WorkflowView) {
    snapshot.setView(v)
    if (dirty || editVersion.current !== renderedVersion) {
      updateMetadata(v)
      setExternalUpdate(v)
    } else load(v)
  }
  const refresh = useEffectEvent((v: WorkflowView) => {
    if (!view) { load(v); return }
    const changed = v.content_hash !== view.content_hash || v.error !== view.error
    const editing = dirty || editVersion.current !== renderedVersion
    if (changed && !editing && !busy) load(v, true)
    else {
      if (changed && editing) setExternalUpdate(v)
      updateMetadata(v)
    }
  })
  useEffect(() => {
    if (snapshot.view) refresh(snapshot.view)
    else if (snapshot.loadError) setError(snapshot.loadError)
  }, [snapshot.view, snapshot.loadError])

  function modified() {
    editVersion.current++
    setDirty(true); setSaved(false); setSynced(false); setPlan(null); setError('')
  }
  function edit(next: Draft) {
    setPast(prev => [...prev.slice(-49), draft])
    setFuture([])
    modified()
    setDraft(next)
    setSource('')
  }
  function undo() {
    if (!past.length || raw || busy) return
    const prev = past[past.length - 1]
    setPast(p => p.slice(0, -1))
    setFuture(f => [draft, ...f.slice(0, 49)])
    setDraft(prev); setSource(''); modified()
    setIndex(i => Math.max(0, Math.min(i, prev.workflows.length - 1)))
    setSelected(null)
  }
  function redo() {
    if (!future.length || raw || busy) return
    const [next, ...rest] = future
    setFuture(rest)
    setPast(p => [...p.slice(-49), draft])
    setDraft(next); setSource(''); modified()
    setIndex(i => Math.max(0, Math.min(i, next.workflows.length - 1)))
    setSelected(null)
  }
  function change(next: Flow) { edit({...draft, workflows: draft.workflows.map((w, i) => i === index ? next : w)}) }
  function select(s: Selection) {
    setSelected(s)
    if (panel !== 'ai') setPanel('inspect')
    if (s && !rightOpen) setRightOpen(true)
  }
  function inspect(s: Selection) {
    select(s)
    if (compact) { setPane('details'); setPanel('inspect') }
  }
  function choose(i: number) {
    showWorkflow(i)
    if (panel !== 'ai') setPanel('inspect')
    setPane('steps')
  }
  function locate(record: WorkflowRecord) {
    const i = draft.workflows.findIndex(w => w.id === record.workflow_id)
    if (i < 0) return
    return () => {
      showWorkflow(i, true)
      inspect(draft.workflows[i].actions.find(a => a.id === record.action.id)?.id ?? null)
    }
  }
  function create() {
    const id = freshID('workflow', draft.workflows.map(w => w.id))
    const rule = toFlow({id, name: tr('新工作流') + ' ' + id.split('-')[1], enabled: true, trigger: {entity: ''}, actions: []})
    edit({...draft, workflows: [...draft.workflows, rule]}); choose(draft.workflows.length)
  }
  function duplicate(targetIndex = index) {
    const item = draft.workflows[targetIndex]
    if (!item) return
    const copy = duplicateFlow(item, draft.workflows.map(w => w.id))
    const next = [...draft.workflows]
    next.splice(targetIndex + 1, 0, copy)
    edit({...draft, workflows: next})
    choose(targetIndex + 1)
  }
  function addScheduleTrigger() {
    if (!flow) return
    const edges = flow.ui.edges.filter(e => e.to !== 'guard').map(e => e.from === 'guard' ? {...e, from: 'trigger'} : e)
    for (const a of flow.actions) if (!edges.some(e => e.to === a.id)) edges.push({from: 'trigger', to: a.id})
    const positions = copyPositions(flow.ui.positions)
    delete positions.guard
    const next: Flow = {
      ...flow,
      trigger: {type: 'schedule', cron: flow.trigger.cron || '0 9 * * 1-5'},
      guard: undefined,
      ui: {edges, positions},
    }
    if (!positions.trigger) next.ui.positions = placeBlock(next, 'trigger')
    change(next); inspect('trigger')
  }

  function add(kind: Block, position?: Position, fromNode?: string) {
    if (!flow || (kind === 'trigger' && hasTrigger(flow)) || (kind === 'guard' && (flow.guard || flow.trigger.type === 'schedule'))) return
    if (flow.trigger.type === 'schedule' && (kind === 'scaffold' || kind === 'set_property')) return
    const next = {...flow}
    let id: string = kind
    let edges = flow.ui.edges.slice()
    const entity = flow.trigger.entity || entities(schema)[0]
    if (kind === 'trigger') {
      next.trigger = {entity, type: values(schema, entity, 'status').length ? 'transition' : 'created'}
      const children = flow.guard ? ['guard'] : flow.actions.map(a => a.id)
      for (const to of children) if (!edges.some(e => e.to === to)) edges.push({from: 'trigger', to})
    } else if (kind === 'guard') {
      next.guard = {type: 'property', field: 'status', value: flow.trigger.to || values(schema, entity, 'status')[0] || ''}
      edges = edges.map(e => e.from === 'trigger' ? {...e, from: 'guard'} : e)
      edges.unshift({from: 'trigger', to: 'guard'})
    } else {
      id = freshID('action', ids(flow))
      const child = entities(schema).find(e => relations(schema, e, entity).length && e !== entity) || entity
      const props = kind === 'agent_prompt'
        ? {prompt: flow.trigger.type === 'schedule' ? tr('请整理 {{date}} 的项目进展与待办事项。') : tr('请检查 {{path}} 并列出下一步。')}
        : kind === 'scaffold' ? {entity: child, relation: relations(schema, child, entity)[0], title: '{{title}} - ' + child}
          : {field: 'status', value: values(schema, entity, 'status').find(v => v !== flow.trigger.to) || ''}
      next.actions = [...flow.actions, {type: kind, id, ...props}]
      const from = fromNode ?? (typeof selected === 'string' && selected !== 'trigger' ? selected : start(flow))
      edges.push({from, to: id})
    }
    next.ui = {edges, positions: flow.ui.positions}
    next.ui.positions = placeBlock(next, id, position)
    change(next); inspect(id)
  }
  function remove() {
    if (!flow || busy) return
    if (typeof selected === 'string') change(removeNode(flow, selected))
    else if (selected) change({...flow, ui: {...flow.ui, edges: flow.ui.edges.filter(e => e !== selected)}})
    else setConfirm('delete')
    select(null)
  }
  function accept() {
    if (confirm === 'discard') return close()
    edit({...draft, workflows: draft.workflows.filter((_, i) => i !== index)})
    showWorkflow(Math.max(0, index - 1), true); setConfirm(null)
  }
  const yaml = () => viewMode === 'yaml' ? source : source || writeDraft(draft)
  function switchMode(next: typeof viewMode, {workflowId, fromLoad}: {workflowId?: string; fromLoad?: boolean} = {}) {
    if (!ready && !fromLoad) return false
    try {
      const leavingYaml = raw && next !== 'yaml'
      const doc = leavingYaml ? readDraft(source) : draft
      if (leavingYaml) setDraft(doc)
      // Resolve external selections against the just-parsed draft, even after a reorder.
      const target = workflowId ? doc.workflows.findIndex(w => w.id === workflowId) : -1
      if (target >= 0) showWorkflow(target, true)
      else if (leavingYaml) showWorkflow(Math.max(0, Math.min(index, doc.workflows.length - 1)))
      if (next === viewMode) return true
      if (!fromLoad) {
        if (next === 'yaml') setSource(yaml())
        setError('')
      }
      setViewMode(next)
      if (next === 'canvas') { setPanel('inspect'); setPane('steps') }
      return true
    } catch (e) { setError(errorText(e)); return false }
  }
  async function save() {
    const targetRoot = root
    if (busy || !view || !dirty || rootRef.current !== targetRoot) return
    setBusy(true); setError('')
    try {
      if (raw) readDraft(source)
      const ver = editVersion.current
      const result = await workflowApi.save({root: targetRoot, expected_hash: view.content_hash, yaml: yaml()})
      if (rootRef.current !== targetRoot) return
      snapshot.setView(result)
      if (editVersion.current !== ver) {
        // The expanded prompt can still be edited while the canvas is inert.
        setView(result)
        setExternalUpdate(v => v?.content_hash === result.content_hash ? null : v)
        return
      }
      load(result); setSaved(true)
    } catch (e) {
      if (rootRef.current === targetRoot) setError(errorText(e))
    } finally {
      if (rootRef.current === targetRoot) setBusy(false)
    }
  }
  async function simulate(event: WorkflowSimulation) {
    setBusy(true); setPlan(null); setError('')
    try { setPlan(await workflowApi.simulate({...event, root, yaml: yaml()})) }
    catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  async function executeRunNow(workflowID: string, skipNext: boolean, origin: string) {
    const targetRoot = root
    if (!workflowID || busy || dirty || origin !== targetRoot || rootRef.current !== targetRoot) return
    setPendingRunJob(null)
    setBusy(true); setPlan(null); setError('')
    try {
      const res = await workflowApi.run({root: targetRoot, workflow_id: workflowID, skip_next: skipNext})
      if (rootRef.current !== targetRoot) return
      setPlan(res)
      setLaunchedRunId(res.actions?.[0]?.causation_id)
      switchMode('runs')
      void snapshot.refresh(true)
    } catch (e) {
      if (rootRef.current === targetRoot) setError(errorText(e))
    } finally {
      if (rootRef.current === targetRoot) setBusy(false)
    }
  }
  function runNow(workflowID = flow?.id) {
    if (!workflowID || busy || dirty) return
    const job = scheduled.find(j => j.workflow_id === workflowID)
    if (job && job.enabled && job.next_run) {
      setPendingRunJob({root, job})
      return
    }
    void executeRunNow(workflowID, false, root)
  }
  function dismiss() {
    if (confirm) setConfirm(null)
    else if (!busy && dirty) {
      setConfirm('discard')
    } else if (!busy) close()
  }

  function renderPaletteBlock(kind: Block) {
    const triggered = !!flow && hasTrigger(flow)
    const isSchedule = flow?.trigger.type === 'schedule'
    const disabled = !flow || (kind === 'trigger' ? triggered : !triggered || (kind === 'guard' && (!!flow.guard || isSchedule)) || (isSchedule && (kind === 'scaffold' || kind === 'set_property')))
    return <button className="wf-block" key={kind} data-kind={kind} disabled={disabled} draggable={!disabled}
      onDragStart={e => { e.dataTransfer.setData('application/x-wuwei-workflow', kind); e.dataTransfer.effectAllowed = 'copy' }}
      onClick={() => add(kind)}>
      <span>{blockLabel(kind)}</span>
    </button>
  }

  const sidebarHost = useSidebarHost()
  const docked = !compact && !!sidebarHost
  const matches = draft.workflows.map((workflow, i) => ({workflow, i})).filter(({workflow}) =>
    [workflow.name, workflow.id].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const alertsByFlow = useMemo(() => {
    const counts = new Map<string, number>()
    for (const run of runs) {
      if (run.alert) {
        counts.set(run.main.workflow_id, (counts.get(run.main.workflow_id) ?? 0) + 1)
      }
    }
    return counts
  }, [runs])
  const scheduledMatches = matches.filter(({workflow}) => workflow.trigger.type === 'schedule')
  const eventMatches = matches.filter(({workflow}) => workflow.trigger.type !== 'schedule')
  const groupedFlows = docked && scheduledMatches.length > 0 && eventMatches.length > 0
  const renderFlowItem = ({workflow: r, i}: {workflow: Flow; i: number}) => {
    const flowAlerts = alertsByFlow.get(r.id) ?? 0
    const eventMeta = [r.trigger.type, r.trigger.entity].filter(Boolean).join(' · ')
    const meta = r.trigger.type === 'schedule'
      ? [r.trigger.cron ? describeCron(r.trigger.cron) : tr('定时执行'), r.enabled === false && tr('已停用')].filter(Boolean).join(' · ')
      : [eventMeta || tr('事件驱动'), r.enabled === false && tr('已停用')].filter(Boolean).join(' · ')
    return (
      <div className="wf-list-item" key={r.id + ':' + i} data-active={index === i}>
        <button aria-pressed={index === i} onClick={() => choose(i)}>
          <i className="wf-dot" data-enabled={r.enabled !== false} aria-hidden="true" />
          <span className="wf-list-text">
            <span className="wf-list-name">{r.name || r.id}</span>
            <small className="wf-list-sub ui-meta">{meta}</small>
          </span>
          {flowAlerts > 0 && <small className="wf-list-alert ui-meta">{flowAlerts}</small>}
        </button>
        <button className="icon-button wf-list-copy row-actions" title={tr('复制工作流')} aria-label={tr('复制工作流')}
          onClick={e => { e.stopPropagation(); duplicate(i) }}><Icon name="copy" /></button>
      </div>
    )
  }
  const libraryAside = <aside className="wf-library">
    {(!compact || pane === 'list') && <div className="wf-rail-section">
      <h3>
        <span>{tr('工作流')}<em>{draft.workflows.length}</em></span>
        <button className="icon-button" title={tr('新建工作流')} aria-label={tr('新建工作流')} onClick={create}><Icon name="plus" /></button>
      </h3>
      <TextField type="search" value={filter} onEdit={setFilter} placeholder={tr('搜索工作流')}
        leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>
      <div className="wf-list">
        {!matches.length && !!filter && <p role="status">{tr('没有匹配的工作流')}</p>}
        {groupedFlows ? <>
          <span className="wf-group-label">{tr('定时计划')}</span>
          {scheduledMatches.map(renderFlowItem)}
          <span className="wf-group-label">{tr('事件驱动')}</span>
          {eventMatches.map(renderFlowItem)}
        </> : matches.map(renderFlowItem)}
      </div>
    </div>}

    {viewMode === 'canvas' && (!compact || pane === 'add') && <>
    <div className="wf-rail-section">
      <h3><span>{tr('触发与条件')}</span></h3>
      <div className="wf-block-group">
        {setupBlocks.map(renderPaletteBlock)}
        <button className="wf-block" data-kind="trigger" disabled={!flow || flow.trigger.type === 'schedule'}
          onClick={addScheduleTrigger}>
          <span>{tr('定时触发')}</span>
        </button>
      </div>
    </div>

    <div className="wf-rail-section">
      <h3><span>{tr('执行动作')}</span></h3>
      <div className="wf-block-group">{actionBlocks.map(renderPaletteBlock)}</div>
    </div>
    </>}
  </aside>
  return <div ref={winRef} className="wf-window" role="region" aria-label={tr('工作流设计器')}>
    {docked && !!view && <SidebarSlot active>{libraryAside}</SidebarSlot>}
    <div className="wf-designer" data-compact={compact} onKeyDown={e => {
      if (confirm) return
      const mod = e.metaKey || e.ctrlKey
      const inField = !!(e.target as HTMLElement).closest('textarea,input,select,.cm-editor')
      if (e.key === 'Escape' && !inField) {
        if (document.querySelector(':popover-open')) return
        e.preventDefault()
        if (compact && viewMode === 'canvas' && pane !== 'steps') setPane('steps')
        else dismiss()
        return
      }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return }
      if (viewMode === 'canvas' && !inField && mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
        return
      }
      if (viewMode === 'canvas' && !inField && mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return }
      if (viewMode === 'canvas' && (!compact || pane === 'canvas') && selected && ['Backspace', 'Delete'].includes(e.key) && !inField) { e.preventDefault(); remove() }
    }}>
      <header className="wf-head" inert={!!confirm}>
        <div className="wf-brand">
          {!compact && !docked && viewMode === 'canvas' && <button className="icon-button" aria-pressed={leftOpen} title={leftOpen ? tr('收起左侧列表') : tr('展开左侧列表')} aria-label={tr('切换左侧列表')}
            onClick={() => setLeftOpen(v => !v)}><Icon name="menu" /></button>}
          <h2>{!compact && flow ? (flow.name || flow.id) : tr('工作流设计器')}</h2>
          {!compact && flow?.id && <code className="wf-brand-id ui-meta">{flow.id}</code>}
          {dirty && <small>{tr('未保存')}</small>}
          <span role="status">{!dirty && (synced ? tr('已从磁盘同步') : saved ? tr('已保存') : '')}</span>
        </div>
        <div className="wf-mode-switch" role="tablist" onKeyDown={navigateTabs} aria-label={tr('编辑模式')}>
          <button role="tab" aria-label={compact ? tr('编辑') : tr('画布')} aria-selected={viewMode === 'canvas'} tabIndex={viewMode === 'canvas' ? 0 : -1} disabled={!view || busy} onClick={() => switchMode('canvas')}>
            <span>{compact ? tr('编辑') : tr('画布')}</span>
          </button>
          <button role="tab" aria-label={tr('运行')} aria-selected={viewMode === 'runs'} tabIndex={viewMode === 'runs' ? 0 : -1} disabled={!view || busy} onClick={() => switchMode('runs')}>
            <span>{tr('运行')}</span>
            {alertCount > 0 && <small className="wf-mode-count" title={tr('提醒、警告和异常')}>{alertCount}</small>}
          </button>
          <button role="tab" aria-label="YAML" aria-selected={viewMode === 'yaml'} tabIndex={viewMode === 'yaml' ? 0 : -1} disabled={!view || busy} onClick={() => switchMode('yaml')}>
            <span>YAML</span>
          </button>
        </div>
        <div className="wf-head-actions">
          {!compact && <>
          <button className="plain-button wf-ai-btn" aria-pressed={viewMode === 'canvas' && rightOpen && panel === 'ai'}
            aria-label={tr('AI 设计')} title={tr('打开设计器内置 AI 对话')} onClick={toggleAIChat}>
            <span>{tr('AI 设计')}</span>
          </button>
          <button className="icon-button" title={copiedPrompt ? tr('已复制 AI 设计提示词') : tr('复制 AI 设计提示词')} aria-label={tr('复制 AI 设计提示词')}
            onClick={() => void copyAIPrompt()}><Icon name={copiedPrompt ? 'check' : 'copy'} /></button>
          {viewMode === 'canvas' && <>
            <i className="divider" />
            <button className="icon-button" disabled={!past.length || busy} title={tr('撤销')} aria-label={tr('撤销')} onClick={undo}><Icon name="undo" /></button>
            <button className="icon-button" disabled={!future.length || busy} title={tr('重做')} aria-label={tr('重做')} onClick={redo}><Icon name="redo" /></button>
            <button className="icon-button" aria-pressed={rightOpen} title={rightOpen ? tr('收起属性栏') : tr('展开属性栏')} aria-label={tr('切换属性栏')}
              onClick={() => setRightOpen(v => !v)}><Icon name="panelRight" /></button>
          </>}
          <i className="divider" />
          </>}
          <button className="primary-button" aria-label={tr('保存')} disabled={!view || busy || !dirty} onClick={save}><span>{tr('保存')}</span></button>
          {compact ? <DropdownMenu label={tr('工作流操作')} button={{className:'icon-button', children:<Icon name="more"/>}}
            actions={[
              {label:tr('AI 设计'), run:toggleAIChat},
              {label:copiedPrompt ? tr('已复制 AI 设计提示词') : tr('复制 AI 设计提示词'), run:() => void copyAIPrompt()},
              ...(viewMode === 'canvas' ? [
                {label:tr('撤销'), disabled:!past.length || busy, run:undo},
                {label:tr('重做'), disabled:!future.length || busy, run:redo},
              ] : []),
              {label:tr('关闭'), run:dismiss},
            ]}/> : <button className="icon-button" title={tr('关闭')} aria-label={tr('关闭')} onClick={dismiss}><Icon name="close" /></button>}
        </div>
      </header>

      {pendingRunJob?.root === root && <div className="wf-sync-bar wf-run-choice" role="group"
        aria-label={tr('确认立即执行')} onKeyDown={e => {
          if (e.key === 'Escape') {e.stopPropagation(); setPendingRunJob(null)}
        }}>
        <span>{pendingRunJob.job.name || pendingRunJob.job.workflow_id} · {tr('下次计划执行')} {formatUpcomingRun(pendingRunJob.job.next_run)?.clock} · {describeCron(pendingRunJob.job.cron)}</span>
        <button type="button" className="plain-button" disabled={busy} onClick={() => void executeRunNow(pendingRunJob.job.workflow_id, true, pendingRunJob.root)}>{tr('执行并跳过下次')}</button>
        <button type="button" className="plain-button" disabled={busy} onClick={() => void executeRunNow(pendingRunJob.job.workflow_id, false, pendingRunJob.root)}>{tr('仅立即执行')}</button>
        <button autoFocus type="button" className="text-button" disabled={busy} onClick={() => setPendingRunJob(null)}>{tr('取消')}</button>
      </div>}
      {confirm && <div className="wf-confirm" role="alert">
        <span>{confirm === 'discard' ? tr('放弃未保存的工作流更改？') : tr('删除工作流“{0}”？', flow.name || flow.id)}</span>
        <button className="plain-button" autoFocus onClick={() => setConfirm(null)}>{tr('取消')}</button>
        <button className="plain-button" onClick={accept}>{confirm === 'discard' ? tr('放弃更改') : tr('删除工作流')}</button>
      </div>}
      {externalUpdate && <div className="wf-sync-bar" role="status">
        <Icon name="refresh" />
        <span>{tr('磁盘上的 workflows.yaml 已被外部更新')}</span>
        <button className="plain-button" onClick={() => load(externalUpdate, true)}>{tr('加载最新')}</button>
        <button className="icon-button" title={tr('忽略')} onClick={() => setExternalUpdate(null)}><Icon name="close" /></button>
      </div>}
      {error && <div role="alert" className="inline-error wf-error"><Icon name="alert" /><span>{error}</span></div>}

      {view && (
          <WorkflowRunsView
            key={root}
            visible={viewMode === 'runs'}
            root={root}
            view={view}
            onScheduleSaved={scheduleSaved}
            onRunUpdated={snapshot.setView}
            onError={setError}
            runs={runs}
            workflowNames={workflowNames}
            workflowRecords={workflowRecords}
            preferredWorkflowId={focusRequest?.workflowId || flow?.id}
            focusRequest={focusRequest}
            launchedRunId={launchedRunId}
            dirty={dirty}
            busy={busy}
            onRunJob={id => runNow(id)}
            onOpenNote={onOpenNote}
            onEditWorkflow={id => {
              if (!switchMode('canvas', {workflowId: id})) return
              setRightOpen(true); setPanel('inspect'); setPane('details')
            }}
          />
        )}
      {!view ? !error && <p className="wf-empty">{tr('正在读取工作流…')}</p>
        : viewMode === 'yaml' ? <YamlEditor value={source} disabled={busy || !!confirm} onChange={next => { modified(); setSource(next) }} />
        : viewMode === 'runs' ? null : <div className="wf-workspace" data-left={!docked && leftOpen} data-right={rightOpen}
          style={{'--ui-wf-right': panelWidth + 'px'} as CSSProperties}
          inert={busy || !!confirm}>
          {compact && pane !== 'steps' && <div className="wf-pane-nav">
            <button className="text-button" onClick={() => setPane('steps')}>{tr('返回步骤')}</button>
            {pane === 'canvas' && <button className="plain-button" onClick={() => inspect(selected)}>{tr('配置')}</button>}
            {pane === 'add' && <h3>{tr('添加步骤')}</h3>}
          </div>}
          {!docked && (compact ? pane === 'list' || pane === 'add' : leftOpen) && libraryAside}

          {(!compact || pane === 'steps' || pane === 'canvas') && <main className="wf-main">
            {flow && compact && pane === 'steps' ? (
              <WorkflowSteps flow={flow} change={change} inspect={inspect}
                library={() => setPane('list')} canvas={() => setPane('canvas')} add={() => setPane('add')}/>
            ) : flow ? (
              <WorkflowCanvas key={canvasKey} flow={flow} change={change} selected={selected} select={select} add={add} plan={plan} warn={setError} />
            ) : (
              <div className="wf-empty">
                <b>{tr('创建第一个工作流')}</b>
                <p>{tr('选择一个实体变化，连接要自动执行的动作。')}</p>
                <div className="wf-empty-actions">
                  <button className="primary-button" onClick={create}>{tr('新建工作流')}</button>
                  <button className="plain-button wf-ai-btn" onClick={toggleAIChat}>{tr('用 AI 对话生成')}</button>
                </div>
              </div>
            )}
            {!compact && latestRecord && latestOutcome && (
              <button type="button" className="wf-canvas-live" data-verdict={latestOutcome.verdict}
                onClick={() => switchMode('runs')}>
                {latestOutcome.verdict !== 'ok' && <small>{latestOutcome.badge}</small>}
                <span className="wf-canvas-live-text">{latestOutcome.headline}</span>
                <span className="wf-canvas-live-cta">{tr('展开运行视图')} <Icon name="right" /></span>
              </button>
            )}
          </main>}

          {(rightOpen || compact) && <aside className="wf-details" hidden={compact && pane !== 'details'}>
            <div className="wf-right-split" role="separator" aria-orientation="vertical" tabIndex={0}
              aria-label={tr('属性栏宽度')} aria-valuemin={minRight} aria-valuemax={maxRight} aria-valuenow={panelWidth}
              title={tr('拖动调整右侧宽度，双击恢复')} onKeyDown={resizeFromKey}
              onPointerDown={beginSplitResize} onPointerMove={onSplitResize} onPointerUp={endSplitResize} onLostPointerCapture={endSplitResize}
              onDoubleClick={() => setRightWidth(undefined)} />
            <div className="wf-tabs wf-tabs-3" role="tablist" onKeyDown={navigateTabs} aria-label={tr('侧栏视图')}>
              <button role="tab" aria-selected={panel === 'inspect'} tabIndex={panel === 'inspect' ? 0 : -1} onClick={() => setPanel('inspect')}>
                {tr('配置')}
              </button>
              <button role="tab" aria-selected={panel === 'simulate'} tabIndex={panel === 'simulate' ? 0 : -1} disabled={!flow || !hasTrigger(flow)}
                onClick={() => { setPanel('simulate'); setSelected(null) }}>
                {tr('模拟')}
              </button>
              <button role="tab" aria-selected={panel === 'ai'} tabIndex={panel === 'ai' ? 0 : -1} onClick={() => setPanel('ai')}>
                AI
              </button>
            </div>
            <WorkflowAIChat key={groupId} active={panel === 'ai' && (!compact || pane === 'details')} flow={flow} error={error} dirty={dirty} />
            <div className="wf-details-body" hidden={panel === 'ai'}>
              {!flow ? <section className="wf-inspector">
                <div className="wf-inspect-head">
                  <div><h3>{tr('工作流设置')}</h3></div>
                </div>
                <p className="wf-hint">{tr('选择工作流或节点以查看设置。')}</p>
              </section>
                : panel === 'simulate' ? <Simulation flow={flow} plan={plan} busy={busy} dirty={dirty} run={simulate} runNow={() => void runNow()} reset={() => setPlan(null)} locate={locate} />
                : <WorkflowInspector flow={flow} change={change} selected={selected} remove={remove} duplicate={() => duplicate(index)} maxDepth={draft.max_depth ?? 5} setDepth={max_depth => edit({...draft, max_depth})} />}
            </div>
          </aside>}
        </div>}
    </div>
  </div>
}
