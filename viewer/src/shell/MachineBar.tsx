import {useState, type ReactNode} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, getPersonalConfig, savePersonalConfig, type Engine, type MachineModels} from '../api'
import {modelsFor, useBotMachine, type BotHost} from '../machineBot'
import {tr} from '../i18n'
import {Modal} from '../Search'

const paths = {
  plus: 'M8 2.5v11M2.5 8h11', back: 'M9.5 3 4.5 8l5 5', down: 'M3.5 6 8 10.5 12.5 6',
  close: 'M4 4l8 8M12 4l-8 8', up: 'M8 13V3M3 8l5-5 5 5',
  board: 'M2.5 2.5h4v11h-4zM10 2.5h3.5V10H10z', list: 'M2 3.5h12M2 8h12M2 12.5h12',
  terminal: 'M2.5 3.5 7 8l-4.5 4.5M8.5 12.5h5', chat: 'M3 2.5h10q1 0 1 1V10q0 1-1 1H7l-4.5 3v-3Q2 11 2 10V3.5q0-1 1-1z',
  models: 'M2 5h3m3 0h6M2 11h6m3 0h3M5 5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M8 11a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0',
  folder: 'M1.5 4Q1.5 3 3 3h3l1.5 2h5.8q1.2 0 1.2 1v6q0 1-1.2 1H2.7q-1.2 0-1.2-1z',
  clock: 'M8 2a6 6 0 1 0 .01 0M8 5v3l2 1.5',
}
export function Glyph({name}: {name: keyof typeof paths}) {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

export function hostLabel(host: BotHost) {
  return host.id === 'local' ? host.device?.host || tr('本机') : host.id
}

export function BotAvatar({host}: {host: BotHost}) {
  return <span className="mw-avatar" data-offline={!host.online} aria-hidden="true">
    {hostLabel(host).slice(0, 1).toUpperCase()}<i/>
  </span>
}

export function MachineBar({children, title}: {title: string; children?: ReactNode}) {
  const {host, hosts, select} = useBotMachine()
  const [models, showModels] = useState(false)
  return <header className="mw-bar">
    <strong>{title}</strong>
    <label className="mw-switch">
      <BotAvatar host={host}/>
      <span>{hostLabel(host)}</span><Glyph name="down"/>
      <select aria-label={tr('目标机器')} value={host.id} onChange={e => select(e.target.value)}>
        {hosts.map(h => <option key={h.id} value={h.id}>{hostLabel(h)} · {h.online ? tr('在线') : tr('离线')}</option>)}
      </select>
    </label>
    <span className="mw-presence" role="status">{host.online ? tr('在线') : tr('离线')}</span>
    <div className="mw-tools">
      <button type="button" title={tr('机器模型')} aria-label={tr('机器模型')} onClick={() => showModels(true)}><Glyph name="models"/><span>{tr('模型')}</span></button>
      {children}
    </div>
    {models && <MachineModelDialog key={host.id} close={() => showModels(false)}/>}
  </header>
}

export function useMachineConfig() {
  return useQuery({queryKey: ['personal', 'config'], queryFn: ({signal}) => getPersonalConfig(signal), staleTime: 15000})
}

export function MachineModelDialog({close, machine}: {close: () => void; machine?: BotHost}) {
  const current = useBotMachine()
  const host = machine ?? current.host
  const config = useMachineConfig()
  const cache = useQueryClient()
  const [edits, setEdits] = useState<MachineModels>()
  const models = edits ?? modelsFor(config.data?.config, host.id)
  const save = useMutation({
    mutationKey: ['personal', 'config'], mutationFn: savePersonalConfig,
    onSuccess: data => {cache.setQueryData(['personal', 'config'], data); close()},
  })
  return <Modal className="mw-models" title={tr('机器模型')} close={close}>
    <style>{dialogStyles}</style>
    <form onSubmit={e => {
      e.preventDefault()
      save.mutate({machines: {[host.id]: models}})
    }}>
      <header><strong>{tr('机器模型')} · {hostLabel(host)}</strong>
        <button type="button" aria-label={tr('关闭')} onClick={close}><Glyph name="close"/></button>
      </header>
      <p>{tr('使用这台机器上已登录的命令行工具。模型留空时使用工具默认值。')}</p>
      {(['bot', 'agent'] as const).map(key => {
        const label = key === 'bot' ? 'Personal Bot' : 'Agent'
        const engine = models[key]
        const update = (patch: Partial<Engine>) => setEdits({...models, [key]: {...engine, ...patch}})
        return <div key={key}>
          <span>{label}</span>
          <select aria-label={label + ' CLI'} value={engine.provider} onChange={e => update({provider: e.target.value as Engine['provider'], model: ''})}>
            <option value="codex">Codex</option><option value="claude">Claude</option>
            <option value="gemini">Gemini</option><option value="agy">Antigravity</option>
          </select>
          <input aria-label={label + ' ' + tr('模型 ID')} spellCheck={false} value={engine.model}
            onChange={e => update({model: e.target.value})} placeholder={tr('使用默认模型')}/>
        </div>
      })}
      {(save.error || config.error) && <p role="alert">{errorText(save.error || config.error)}</p>}
      <footer><small>{tr('对后续 Bot 消息和新建 Agent 生效。')}</small>
        <button type="submit" disabled={save.isPending || !config.data}>{tr('保存')}</button>
      </footer>
    </form>
  </Modal>
}

const dialogStyles = `
.mw-models{--ui-line:rgba(0,0,0,.08);width:min(460px,94vw);container-type:inline-size;border-radius:10px;font:12.5px/1.5 var(--sans);color:var(--ink);background:var(--raised);padding:0}
:is(.dark,[data-theme=dark]) .mw-models{--ui-line:rgba(255,255,255,.08)}
.mw-models form{padding:14px 16px}
.mw-models :is(header,footer){display:flex;align-items:center;justify-content:space-between;gap:10px}
.mw-models strong{font-size:13.5px;font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mw-models :is(small,p){color:var(--muted);font-size:12px}
.mw-models p{margin:5px 0 14px}
.mw-models form>div{display:grid;grid-template-columns:92px 110px 1fr;gap:8px;align-items:center;margin-block:8px}
.mw-models :is(select,input){font:inherit;min-width:0;width:100%;height:32px;padding:0 8px;border-radius:7px;border:1px solid var(--ui-line);color:inherit;background:var(--aui-subtle)}
.mw-models input{font:11.5px var(--mono)}
.mw-models footer{margin-top:16px}
.mw-models button{height:26px;display:inline-flex;align-items:center;border:0;padding:0 6px;background:transparent;color:inherit;border-radius:7px;font:inherit;white-space:nowrap}
.mw-models footer button{padding:0 10px;background:var(--aui-primary);color:var(--aui-on-primary)}
.mw-models :focus-visible{outline:1.5px solid currentColor;outline-offset:-2px}
@container(max-width:390px){.mw-models form>div{grid-template-columns:108px 1fr}.mw-models form>div>span{grid-column:1/-1}}
`

export function MachineWorkspace({children, label}: {children: ReactNode; label: string}) {
  return <section aria-label={label} className="mw"><style>{workspaceStyles}</style>{children}</section>
}

const workspaceStyles = `
.mw{--ui-line:rgba(0,0,0,.08);--ui-dim:var(--aui-muted);--ui-soft:var(--aui-subtle);--ui-text:var(--aui-ink);
  container-type:inline-size;min-height:0;min-width:0;flex:1;display:flex;flex-direction:column;overflow:hidden;
  background:var(--aui-surface);color:var(--ui-text);font:12.5px/1.5 var(--sans);font-variant-numeric:tabular-nums}
:is(.dark,[data-theme=dark]) .mw{--ui-line:rgba(255,255,255,.08)}
.mw :where(strong,h1,h2,h3){font-size:13.5px;font-weight:500}
.mw :where(button){color:inherit;background:none;border:none;font:inherit;display:inline-flex;align-items:center;gap:6px;justify-content:center;height:26px;padding:0 10px;border-radius:7px;white-space:nowrap}
.mw :where(button):enabled:hover{background:var(--ui-soft)}
.mw :where(button):disabled{opacity:.45}
.mw :focus-visible,.mw-switch:focus-within{outline:1.5px solid currentColor;outline-offset:-2px}
.mw .mw-primary{background:var(--aui-primary);color:var(--aui-on-primary)}
.mw .mw-primary:enabled:hover{background:var(--aui-primary);opacity:.85}
.mw-bar,.mw-tools,.mw-switch{display:flex;align-items:center;gap:8px;min-width:0}
.mw-bar{padding:0 16px;min-height:50px;border-bottom:1px solid var(--ui-line)}
.mw-bar>strong{white-space:nowrap}
.mw-bar>strong:after{content:"/";margin-left:12px;color:var(--faint);font-weight:400}
.mw-switch{height:34px;position:relative;white-space:nowrap;border-radius:8px;padding:0 6px;cursor:pointer}
.mw-switch:hover{background:var(--ui-soft)}
.mw-switch>span:nth-child(2){min-width:0;overflow:hidden;text-overflow:ellipsis;max-width:200px;font-weight:500}
.mw-switch select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.mw-switch svg,.mw-presence,.mw-tools{color:var(--ui-dim);flex:none}
.mw-tools{margin-left:auto;gap:3px}
.mw-avatar{position:relative;display:inline-grid;place-items:center;width:23px;height:23px;flex:none;background:var(--aui-primary);color:var(--aui-on-primary);border-radius:8px;font:500 12.5px var(--sans)}
.mw-avatar i,.mw-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--success);flex:none}
.mw-avatar i{position:absolute;bottom:-1px;right:-1px;outline:2px solid var(--aui-surface)}
.mw-avatar[data-offline=true]{filter:grayscale(1);color:var(--ui-dim);background:var(--ui-line)}
.mw-avatar[data-offline=true] i,.mw-dot[data-tone=neutral]{background:var(--faint)}
.mw-dot[data-tone=warning]{background:var(--warn)}
.mw-dot[data-tone=info]{background:var(--ui-dim)}
.mw-dot[data-tone=danger]{background:var(--danger)}
@container(max-width:680px){.mw-tools button>span{display:none}.mw-tools button{padding:0 7px}.mw-bar{padding:0 9px;gap:4px}}
@container(max-width:445px){.mw-bar>strong{display:none}.mw-switch{padding:0 3px;gap:4px}}
`
