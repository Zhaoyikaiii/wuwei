import {displayIdentity} from './agentLabels'
import {UsageMeter} from './UsageMeter'
import {useState} from 'react'
import {readStorage} from './api'
import {priceKey, checkedPrices, fleetSummary, tokenKinds, type ModelPrices} from './fleetModel'
import {getLocale, tr} from './i18n'
import {deviceBytes} from './machineModel'
import type {DeviceProfile, HerdrMachine, TokenBreakdown} from './mygo'

type Fleet = ReturnType<typeof fleetSummary>

function estimate(row: Pick<Fleet, 'usd' | 'priced' | 'sessions'>) {
  if (!row.priced) return tr('未估算')
  const price = row.usd > 0 && row.usd < 0.0001 ? '< $0.0001' :
    '$' + row.usd.toLocaleString(getLocale(), {minimumFractionDigits:2, maximumFractionDigits:4})
  return row.priced < row.sessions ? tr('部分 · {0}', price) : '≈ ' + price
}

function PriceEditor({models, prices, save}: {
  models:string[]; prices:ModelPrices; save:(next:ModelPrices) => void
}) {
  const [selected, choose] = useState(models[0])
  const model = selected || models[0]
  const labels = {input:tr('普通输入'), cached_input:tr('缓存读取'), cache_write:tr('缓存写入'), output:tr('输出')}
  return <form className="monitor-editor" onSubmit={e => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const rates: Partial<TokenBreakdown> = {}
    for (const k of tokenKinds) {
      const value = data.get(k)
      if (typeof value === 'string' && value !== '') rates[k] = Number(value)
    }
    save(checkedPrices({...prices,[model]:rates}))
  }}>
    <label>{tr('模型名称')}
      <select value={model} onChange={e => choose(e.target.value)}>
        {[...new Set([...models,model])].map(m => <option key={m}>{m}</option>)}
      </select>
    </label>
    <p>{tr('每百万 Token 的美元单价，仅保存在本机。留空表示未知，免费请填 0。')}</p>
    <div className="monitor-fields" key={model}>
      {tokenKinds.map(k => <label key={k}>{labels[k]}
        <input type="number" step="any" min="0" max="1000000" inputMode="decimal" name={k}
          placeholder="—" defaultValue={prices[model]?.[k]} />
      </label>)}
    </div>
    <div className="device-bar">
      <button className="primary-button" type="submit">{tr('保存单价')}</button>
      {prices[model] && <button className="text-button" type="button"
        onClick={() => save(checkedPrices({...prices,[model]:{}}))}>{tr('清除此模型单价')}</button>}
    </div>
  </form>
}

function ProjectRanking({fleet}: {fleet:Fleet}) {
  const [all, setAll] = useState(false)
  if (!fleet.sessions) return <p>{fleet.detailed ? tr('暂无可读取用量的关联会话。') :
    tr('在设备本机启用 --agent-details 可查看项目和会话用量。')}</p>
  return <>
    <div className="fleet-total">
      <strong>{tr('项目用量排行')}</strong>
      <code>{fleet.metered ? fleet.tokens.toLocaleString(getLocale()) + ' Token' : '—'}</code>
      <code>{estimate(fleet)}</code>
    </div>
    <p>{tr('活跃会话 {0} · 有用量 {1} · 已估算 {2}', fleet.sessions, fleet.metered, fleet.priced)}</p>
    <ol className="fleet-ranking">
      {fleet.projects.slice(0, all ? undefined : 5).map(row => <li key={row.key}>
        <div className="fleet-label">
          <strong>{row.name ? (row.repo ? row.name : tr('目录 {0}', row.name)) : tr('未归属')}</strong>
          <code>{[...row.hosts].join(' · ')}</code>
        </div>
        {fleet.tokens > 0n && row.metered ? <UsageMeter label={row.name || tr('未归属')}
          percent={100 * Number(row.tokens) / Number(fleet.tokens)}/> : <span/>}
        <div className="fleet-number">
          <code>{row.metered ? row.tokens.toLocaleString(getLocale()) + ' Token' : '—'}</code>
          <code>{estimate(row)}</code>
        </div>
      </li>)}
    </ol>
    {fleet.projects.length > 5 && <button type="button" className="text-button" onClick={() => setAll(!all)}>
      {all ? tr('仅显示前 5 项') : tr('查看全部 {0} 项', fleet.projects.length)}
    </button>}
    <p>{tr('按当前同名仓库或目录汇总活跃会话的累计用量。每台设备内去重，归属不明的会话单列。')}</p>
    {fleet.priced < fleet.sessions && <p>{tr('模型混用、分类不完整或缺少单价时跳过费用估算。')}</p>}
  </>
}

export function DeviceFleet({devices, clients, now}: {devices:DeviceProfile[]; clients:HerdrMachine[]; now:number}) {
  const [prices,setPrices] = useState(() => checkedPrices(readStorage(priceKey, {})))
  const [editor,edit] = useState(false)
  const [unsaved,unsavedPrices] = useState(false)
  const [order,sort] = useState<'cpu' | 'memory'>('cpu')
  const [all,setAll] = useState(false)
  const fleet = fleetSummary(devices,clients,now,prices)
  const models = [...new Set([...fleet.models,...Object.keys(prices)])]
  const list = fleet.processes.sort((a,b) => b.process[order]-a.process[order] || a.device.name.localeCompare(b.device.name))
  if (!fleet.sampled && !models.length) return null
  return <details className="device-details fleet-panel">
    <summary>{tr('Agent 总览')}<span className="device-time">{tr('{0} 个进程',fleet.count)}</span></summary>
    <div className="fleet-content">
      <p>{tr('在线 {0} 台 · 已采样 {1} 台 · 开启详情 {2} 台',fleet.online,fleet.sampled,fleet.detailed)}</p>
      <ProjectRanking fleet={fleet} />
      {!!models.length && <button className="text-button" type="button" aria-expanded={editor}
        onClick={() => edit(!editor)}>{editor ? tr('关闭单价设置') : tr('设置模型单价')}</button>}
      {editor && !!models.length && <PriceEditor prices={prices} models={models} save={next => {
        setPrices(next)
        edit(false)
        try { localStorage.setItem(priceKey,JSON.stringify(next)); unsavedPrices(false) }
        catch { unsavedPrices(true) }
      }} />}
      {unsaved && <p role="status">{tr('无法写入本机存储，单价只在当前页面生效。')}</p>}
      {!!list.length && <>
        <div className="fleet-sort">
          <strong>{tr('进程占用排行')}</strong>
          {(['cpu','memory'] as const).map(k => <button type="button" className="text-button" key={k}
            aria-pressed={order === k} onClick={() => sort(k)}>{k === 'cpu' ? 'CPU' : tr('内存')}</button>)}
        </div>
        <ol className="fleet-ranking">
          {list.slice(0,all ? undefined : 5).map(({device,process:p}) =>
            <li key={device.device_id + '/' + p.pid + '/' + p.started_sec}>
              <div className="fleet-label"><strong>{p.kind} · {device.label || device.name}</strong>
                <code>PID {p.pid}{p.terminal && ' · ' + displayIdentity(p.terminal)}</code>
              </div>
              <div className="fleet-number"><code>CPU {p.cpu.toFixed(1)}%</code><code>{deviceBytes(p.memory)}</code></div>
            </li>)}
        </ol>
        {list.length > 5 && <button type="button" className="text-button" onClick={() => setAll(!all)}>
          {all ? tr('仅显示前 5 项') : tr('查看全部 {0} 项',list.length)}
        </button>}
      </>}
      {fleet.omitted > 0 && <p>{tr('另有 {0} 个进程缺少明细，未参与排行。',fleet.omitted)}</p>}
    </div>
  </details>
}
