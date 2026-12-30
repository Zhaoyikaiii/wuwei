import {createContext, useContext} from 'react'
import type {HerdrInboxItem} from './mygo'
import {approvalArgs, type SessionApproval} from './sessionApproval.ts'
import type {Engine, HerdrMachine, MCPStatusSnapshot, PersonalConfig, PersonalConfigResponse, MachineModels} from './api'

export type BotHost = {id: string; online: boolean; device?: HerdrMachine}
export const localBot: BotHost = {id: 'local', online: true}
export const MachineContext = createContext<{
  host: BotHost
  hosts: BotHost[]
  select: (id: string) => void
}>({host: localBot, hosts: [localBot], select: () => {}})
export const useBotMachine = () => useContext(MachineContext)

export function botHosts(selected: string, snapshot: MCPStatusSnapshot | null, machines: HerdrMachine[] = [], disconnected = false) {
  const all = new Map<string, BotHost>()
  all.set('local', {id: 'local', online: !disconnected, device: machines.find(m => m.local)})
  function add(device: HerdrMachine, online: boolean) {
    const id = device.name
    if (!id || device.local || id === 'local' || device.collect_only) return
    all.set(id, {id, online: online && !disconnected, device})
  }
  for (const device of machines) add(device, !snapshot && device.state === 'connected')
  for (const device of snapshot?.offline ?? []) add(device, false)
  for (const device of snapshot?.clients ?? []) add(device, !device.state || device.state === 'connected')
  if (!all.has(selected)) all.set(selected, {id: selected, online: false})
  return Array.from(all.values())
}

export function sessionOffline({terminal, machine_state}: HerdrInboxItem, hosts: BotHost[]) {
  const id = terminal.machine || 'local'
  return hosts.find(h => h.id === id)?.online === false ||
    (id !== 'local' && !!machine_state && machine_state !== 'connected')
}

export function modelsFor(config: PersonalConfig | undefined, machine: string): MachineModels {
  return config?.machines?.[machine] ?? {bot: {provider: 'codex', model: ''}, agent: {provider: 'codex', model: ''}}
}

export const cliNames = {codex: 'Codex', claude: 'Claude', gemini: 'Gemini', agy: 'Antigravity'} satisfies Record<Engine['provider'], string>
export const cliProviders = Object.keys(cliNames) as Engine['provider'][]

export function sessionEngine(configured: Engine, provider = configured.provider): Engine {
  return provider === configured.provider ? configured : {provider, model: ''}
}

// Detection says nothing about login. Older servers and peers may not report a CLI.
export function detectedCLI(host: BotHost, info: PersonalConfigResponse | undefined, provider: Engine['provider']) {
  if (!host.online) return
  if (host.id === 'local') return info?.local_bot_clis?.[provider]
  const sample = host.device?.metrics
  if (!sample || Date.now() - sample.sample_ms > 35000) return
  return sample.agents?.[provider]?.installed
}

export function agentLaunch(engine: MachineModels['agent'], prompt?: string, approval: SessionApproval = 'default') {
  const args = engine.model ? ['--model', engine.model] : []
  args.push(...approvalArgs(engine.provider, approval))
  if (engine.provider === 'gemini' && prompt) args.push('-i')
  return {command: engine.provider, args, prompt}
}
