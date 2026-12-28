import type {AgentProcess, AgentUsage, DeviceProfile, HerdrMachine, TokenBreakdown} from './mygo'

export const priceKey = 'wuwei.hostd.prices.v1'
export const tokenKinds = ['input', 'cached_input', 'cache_write', 'output'] as const
export type ModelPrices = Record<string, Partial<TokenBreakdown>>

export function checkedPrices(value: unknown): ModelPrices {
  const result: ModelPrices = {}
  if (!value || typeof value !== 'object') return result
  for (const [model,row] of Object.entries(value)) {
    if (model.length > 64 || !/^(?:(?:gpt-|codex-|claude-)[a-zA-Z0-9]|o[1-9])[a-zA-Z0-9._-]*$/.test(model) ||
      !row || typeof row !== 'object') continue
    const valid: Partial<TokenBreakdown> = {}
    for (const k of tokenKinds) {
      const n = row[k]
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000000) valid[k] = n
    }
    if (Object.keys(valid).length) result[model] = valid
  }
  return result
}

// Skip the whole session when a used category has no user-supplied rate.
// A blank price is different from an explicit zero.
export function estimatedUSD(u: AgentUsage, prices: ModelPrices) {
  const parts = u.breakdown
  const rates = u.model && prices[u.model]
  if (!parts || !rates || u.tokens == null) return
  let total = 0, usd = 0
  for (const k of tokenKinds) {
    const n = parts[k], rate = rates[k]
    if (!Number.isSafeInteger(n) || n < 0) return
    total += n
    if (n === 0) continue
    if (rate == null || !Number.isFinite(rate) || rate < 0) return
    usd += n * rate / 1e6
  }
  if (total === u.tokens && Number.isSafeInteger(total)) return usd
  return undefined
}

function totals() {
  return {sessions:0, metered:0, priced:0, tokens:0n, usd:0}
}
type Totals = ReturnType<typeof totals>
type Project = Totals & {key:string; name:string; repo:boolean; hosts:Set<string>}
type ProcessRow = {device:DeviceProfile; process:AgentProcess}

function add(t: Totals, usage: AgentUsage, usd?: number) {
  t.sessions++
  if (usage.tokens != null) {
    t.metered++
    t.tokens += BigInt(usage.tokens)
  }
  if (usd != null) {
    t.priced++
    t.usd += usd
  }
}

// Session IDs never leave the collector. A terminal address is only unique
// within its own device. Group by display name without inventing a Git URL.
export function fleetSummary(devices: DeviceProfile[], clients: HerdrMachine[], now: number, prices: ModelPrices) {
  const connected = new Map(clients.filter(c => c.state === 'connected').map(c => [c.device_id,c]))
  const projects = new Map<string,Project>(), models = new Set<string>()
  const processes: ProcessRow[] = []
  const summary = {...totals(), online:0, sampled:0, detailed:0, omitted:0}
  for (const device of devices) {
    const m = connected.get(device.device_id)
    if (!m || device.disabled) continue
    summary.online++
    const sample = m.metrics
    const a = sample?.activity
    if (!a || !sample || now - sample.sample_ms > 35000) continue
    summary.sampled++
    summary.omitted += a.omitted
    const bindings = new Map<string,AgentProcess | null>()
    for (const process of a.processes || []) {
      processes.push({device,process})
      if (!process.terminal || !a.details || a.omitted) continue
      const key = process.kind + '/' + process.terminal
      bindings.set(key, bindings.has(key) ? null : process)
    }
    if (!a.details) continue
    summary.detailed++
    for (const u of a.usage || []) {
      const proc = bindings.get(u.kind + '/' + u.terminal)
      const name = proc?.repo || proc?.project || ''
      const key = (proc?.repo ? 'git/' : 'dir/') + name
      const row = projects.get(key) ?? {...totals(), name, key, repo:!!proc?.repo, hosts:new Set<string>()}
      row.hosts.add(device.name)
      const usd = estimatedUSD(u, prices)
      if (u.model) models.add(u.model)
      add(summary,u,usd)
      add(row,u,usd)
      projects.set(key,row)
    }
  }
  return {
    ...summary, models:[...models].sort(), count:processes.length + summary.omitted, processes,
    projects:[...projects.values()].sort((a,b) => a.tokens === b.tokens ? a.name.localeCompare(b.name) : a.tokens > b.tokens ? -1 : 1),
  }
}
