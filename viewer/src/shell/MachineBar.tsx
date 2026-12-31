import {useState, type ReactNode} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, getPersonalConfig, savePersonalConfig, type Engine, type MachineModels} from '../api'
import {cliNames, cliProviders, detectedCLI, modelsFor, useBotMachine, type BotHost} from '../machineBot'
import {tr} from '../i18n'
import {Modal} from '../Search'
import {DropdownMenu, type MenuAction} from '../ui'
import {Icon} from '../Icon'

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

export function MachinePicker({disabled}: {disabled?: boolean}) {
  const {host, hosts, select} = useBotMachine()
  return <>
    <label className="mw-switch">
      <span>{hostLabel(host)}</span><Glyph name="down"/>
      <select aria-label={tr('目标机器')} value={host.id} disabled={disabled} onChange={e => select(e.target.value)}>
        {hosts.map(h => <option key={h.id} value={h.id}>{hostLabel(h)}{!h.online && ' · ' + tr('离线')}</option>)}
      </select>
    </label>
    {!host.online && <span className="mw-presence" role="status">{tr('离线')}</span>}
  </>
}

export function MachineBar({title, portrait, children, actions = [], tools}: {
  title: string; portrait?: ReactNode; children?: ReactNode; actions?: MenuAction[]; tools?: ReactNode
}) {
  const {host} = useBotMachine()
  const [models, showModels] = useState(false)
  return <header className="mw-bar">
    {portrait}
    <strong>{title}</strong>
    <MachinePicker/>
    <div className="mw-tools">
      {children}
      <DropdownMenu label={tr('更多操作')} button={{className: 'icon-button', children: <Icon name="more" />}}
        actions={[...actions, {label: tr('机器模型'), run: () => showModels(true)}]} />
      {tools}
    </div>
    {models && <MachineModelDialog key={host.id} close={() => showModels(false)}/>}
  </header>
}

export function useMachineConfig(enabled = true) {
  return useQuery({queryKey: ['personal', 'config'], queryFn: ({signal}) => getPersonalConfig(signal), staleTime: 15000, enabled})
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
      <header><strong>{tr('机器模型')} · <code>{hostLabel(host)}</code></strong>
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
            {cliProviders.map(id =>
              <option key={id} value={id}>{cliNames[id]}{key === 'bot' && id !== engine.provider &&
                detectedCLI(host, config.data, id) === false ? ' · ' + tr('未检测到') : ''}</option>)}
          </select>
          <input aria-label={label + ' ' + tr('模型 ID')} spellCheck={false} value={engine.model}
            onChange={e => update({model: e.target.value})} placeholder={tr('使用默认模型')}/>
        </div>
      })}
      {detectedCLI(host, config.data, models.bot.provider) === false &&
        <p role="status">{tr('未检测到 {0} CLI。请安装并登录，或检查服务的 PATH。', cliNames[models.bot.provider])}</p>}
      {(save.error || config.error) && <p role="alert">{errorText(save.error || config.error)}</p>}
      <footer><small>{tr('对后续 Bot 消息和新建 Agent 生效。')}</small>
        <button type="submit" disabled={save.isPending || !config.data}>{tr('保存')}</button>
      </footer>
    </form>
  </Modal>
}

const dialogStyles = `
.mw-models{width:min(460px,94vw);container-type:inline-size;border-radius:var(--aui-radius-lg);font:var(--aui-text-base)/1.55 var(--aui-font);color:var(--aui-ink);background:var(--aui-panel);padding:0}
.mw-models form{padding:var(--aui-gutter)}
.mw-models :is(header,footer){display:flex;align-items:center;justify-content:space-between;gap:10px}
.mw-models strong{font-size:var(--aui-text-sm);font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mw-models :is(small,p){color:var(--aui-muted);font-size:var(--aui-text-xs)}
.mw-models p{margin:5px 0 14px}
.mw-models form>div{display:grid;grid-template-columns:92px 110px 1fr;gap:8px;align-items:center;margin-block:8px}
.mw-models :is(select,input){font:inherit;min-width:0;width:100%;height:32px;padding:0 8px;border-radius:var(--aui-radius);border:1px solid var(--aui-border);color:inherit;background:var(--aui-row-hover)}
.mw-models :is(input,select,code){font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums}
.mw-models footer{margin-top:16px}
.mw-models button{height:34px;display:inline-flex;align-items:center;border:0;padding:0 6px;background:transparent;color:inherit;border-radius:var(--aui-radius);font:inherit;white-space:nowrap}
.mw-models footer button{padding:0 10px;background:var(--aui-ink);color:var(--aui-surface);}
.mw-models :focus-visible{outline:1.5px solid currentColor;outline-offset:-2px}
@container(max-width:390px){.mw-models form>div{grid-template-columns:108px 1fr}.mw-models form>div>span{grid-column:1/-1}}
`

export function MachineWorkspace({children, label}: {children: ReactNode; label: string}) {
  return <section aria-label={label} className="mw"><style>{workspaceStyles}</style>{children}</section>
}

const workspaceStyles = `
.mw{
  container-type:inline-size;min-height:0;min-width:0;flex:1;display:flex;flex-direction:column;overflow:hidden;
  background:var(--aui-surface);color:var(--aui-ink);font:var(--aui-text-base)/1.55 var(--aui-font);font-variant-numeric:tabular-nums}
.mw :where(strong,h1,h2,h3){font-size:var(--aui-text-sm);font-weight:500}
:where(.mw) :where(button:not(.icon-button, [role=radio], [role=menuitem])){color:inherit;background:none;border:none;font:inherit;display:inline-flex;align-items:center;gap:6px;justify-content:center;height:34px;padding:0 10px;border-radius:var(--aui-radius);white-space:nowrap}
:where(.mw) :where(button:enabled:hover){background:var(--aui-row-hover)}
.mw :where(button):disabled{opacity:.45}
.mw-switch:has(select:focus-visible){outline: 1px solid var(--aui-muted); outline-offset: -1px;}
.mw .mw-primary{color:var(--aui-on-primary);font-weight:500;font-size:var(--aui-text-sm);background:var(--aui-primary);box-shadow:var(--aui-shadow-specular);padding-inline:14px;}
.mw .mw-primary:enabled:hover{opacity:.9}
.mw-tools,.mw-switch,.bot-tools{display:flex;align-items:center;gap:6px;min-width:0}
.mw-bar>strong{white-space:nowrap;font-size:var(--aui-text-section);font-weight:600;letter-spacing:-.02em}
.mw-bar>strong::after{content:"/";margin-left:14px;color:var(--aui-placeholder)}
.mw-switch:has(:focus-visible){box-shadow:var(--aui-shadow-focus)}
.mw-switch{height:32px;position:relative;white-space:nowrap;border-radius:var(--aui-radius);padding:0 8px;cursor:pointer;color:var(--aui-muted)}
.mw-switch:hover{background:var(--aui-row-hover)}
.mw-switch>span{min-width:0;overflow:hidden;text-overflow:ellipsis;max-width:200px}
.mw-switch :is(span,select){font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums}
.mw-switch select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.mw-switch svg,.mw-presence,.mw-tools{color:var(--aui-muted);flex:none}
.mw-tools{margin-left:auto}
.bot-tools{font-size:var(--aui-text-sm)}
.bot-tools>span{color:var(--aui-muted);font-size:var(--aui-text-xs);white-space:nowrap}
.bot-tools>span:empty{display:none}
.bot-tools .personal-brief{width:auto;height:32px;margin:0;padding:0 6px}
.bot-tools .personal-brief strong{color:inherit;font:inherit}
.bot-tools .personal-brief :is(.icon,span){display:none}
.mw-dot{display:inline-block;width:6px;height:6px;border-radius:var(--aui-radius-round);background:var(--aui-muted);flex:none}
.mw-dot[data-tone=warning]{background:var(--aui-warning)}
.mw-dot[data-tone=info]{background:var(--aui-muted)}
.mw-dot[data-tone=danger]{background:var(--aui-danger)}
@container(max-width:640px){
  .mw-bar>strong{display:none}
  .mw-tools,.bot-tools{gap:2px}
  .mw-bar .mw-presence{display:none}
}
@container(max-width:460px){
  .mw-switch{padding:0 4px;gap:3px}
  .bot-tools>span{max-width:16cqi;overflow:hidden;text-overflow:ellipsis}
  .mw-tools .icon-button{width:28px}
}
`
