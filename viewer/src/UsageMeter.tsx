import {getLocale, tr} from './i18n'
import {tokenKinds} from './fleetModel'
import type {AgentUsage} from './mygo'

type MeterProps = {label: string; percent: number} | {usage: AgentUsage}

export function UsageMeter(props: MeterProps) {
  if ('usage' in props) {
    const {breakdown, tokens} = props.usage
    if (!breakdown || !tokens || tokenKinds.some(k => !Number.isSafeInteger(breakdown[k]) || breakdown[k] < 0) ||
      tokenKinds.reduce((sum, k) => sum + breakdown[k], 0) !== tokens) return null
    const labels = {input:tr('普通输入'), cached_input:tr('缓存读取'), cache_write:tr('缓存写入'), output:tr('输出')}
    const segments = tokenKinds.filter(k => breakdown[k]).map(k => ({
      kind:k, amount:breakdown[k], text:labels[k] + ' ' + breakdown[k].toLocaleString(getLocale()),
    }))
    const legend = segments.map(s => s.text).join(' · ')
    return <span className="usage-meter" role="img" aria-label={legend} title={legend}>
      <style href="wuwei-meter" precedence="default">{styles}</style>
      {segments.map(s => <i key={s.kind} data-kind={s.kind} style={{flex:s.amount}}/>)}
    </span>
  }
  if (!Number.isFinite(props.percent)) return null
  const value = Math.max(0,Math.min(100,props.percent))
  return <span className="usage-meter" role="meter" aria-label={props.label} aria-valuemin={0}
    aria-valuemax={100} aria-valuenow={value} title={props.label + ' · ' + value.toFixed(1) + '%'}>
    <style href="wuwei-meter" precedence="default">{styles}</style>
    {Array.from({length:20}, (_,i) => <i key={i}>
      <b style={{width:Math.min(100,Math.max(0,(value - i*5)*20))+'%'}}/>
    </i>)}
  </span>
}

const styles = `
.usage-meter{--ui-meter-fill:var(--aui-secondary);display:flex;align-items:stretch;gap:1px;height:8px;min-width:0;flex:1 1 80px;overflow:hidden;border-radius:var(--aui-radius-sm);font-variant-numeric:tabular-nums}
.usage-meter>i{background:var(--aui-border);flex:1;min-width:0}
.usage-meter b,.usage-meter i[data-kind]{display:block;height:100%;background:var(--ui-meter-fill)}
.usage-meter i[data-kind=input]{background:var(--aui-ink)}
.usage-meter i[data-kind=cached_input]{background:var(--aui-muted)}
.usage-meter i[data-kind=cache_write]{background:var(--aui-placeholder)}
.usage-meter b{transition:width 200ms var(--aui-ease)}
@media(prefers-reduced-motion:reduce){.usage-meter b{transition:none}}
@media(forced-colors:active){.usage-meter b,.usage-meter i[data-kind]{background:currentColor}}
`
