import type {HerdrInboxItem, HerdrMachine} from './mygo'
import {isLiveTerminal} from './agentLabels.ts'

export const deviceBytes = (n: number) => n >= 2 ** 30 ? (n / 2 ** 30).toFixed(1) + ' GiB' : Math.round(n / 2 ** 20) + ' MiB'
export const deviceUptime = (s: number) => s < 60 ? s + ' s' : s < 3600 ? Math.floor(s / 60) + ' min' :
  Math.floor(s / 3600) + ' h ' + Math.floor(s / 60) % 60 + ' min'

export function platform(m?: HerdrMachine) {
  const os = m?.os
  if (os === 'darwin' || os === 'macos') return 'macOS'
  if (os === 'windows') return 'Windows'
  if (os === 'wsl') return 'WSL'
  if (os === 'linux') return 'Linux'
  return os || ''
}

export function platformDetails(m?: HerdrMachine) {
  const arch = m?.arch
  return [platform(m), arch === 'x86_64' || arch === 'amd64' ? 'x64' : arch === 'aarch64' ? 'arm64' : arch].filter(Boolean).join(' · ')
}

export function machineOption(m: HerdrMachine) {
  return [m.name, platform(m)].filter(Boolean).join(' · ')
}

export function terminalHost(m: HerdrMachine) {
  return m.state === 'connected' && !m.collect_only && m.metrics?.collector?.herdr !== false
}

export function terminalCounts(rows: HerdrInboxItem[], connected: ReadonlySet<string>) {
  const machines = new Map<string, number>()
  let live = 0, current = 0
  for (const {terminal, current_vault, machine_state} of rows) {
    if (!isLiveTerminal(terminal)) continue
    const name = terminal.machine || ''
    if (name && (!connected.has(name) || machine_state && machine_state !== 'connected')) continue
    machines.set(name, (machines.get(name) || 0) + 1)
    live++
    if (current_vault) current++
  }
  return {machines, live, current}
}

export function sameHostdVersion(a?: string, b?: string) {
  if (!a || !b) return false
  return a.split('+', 1)[0] === b.split('+', 1)[0]
}

export function versionCounts(clients: HerdrMachine[], target: string) {
  let different = 0, unknown = 0
  for (const {hostd_version: version} of clients) {
    if (!version) unknown++
    else if (!sameHostdVersion(version, target)) different++
  }
  return {different, unknown, matched: clients.length - different - unknown}
}

export function upgrading(status?: string) {
  return status === 'queued' || status === 'downloading' || status === 'verifying' || status === 'restarting'
}
