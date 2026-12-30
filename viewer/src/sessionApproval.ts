import type {Engine} from './api'

type Provider = Engine['provider']
type ApprovalOption = {
  mode: 'auto' | 'edits'
  args: readonly string[]
  minimum?: [number, number, number]
}
export type SessionApproval = 'default' | ApprovalOption['mode']

// Only native, session-scoped modes. Never substitute a permission bypass.
const approvals: Record<Provider, readonly ApprovalOption[]> = {
  codex: [{mode: 'auto', args: ['--approve-for-me']}],
  agy: [
    {mode: 'auto', args: ['--mode', 'auto']},
    {mode: 'edits', args: ['--mode', 'accept-edits']},
  ],
  claude: [
    // Earlier builds required a separate auto-mode opt-in.
    {mode: 'auto', args: ['--permission-mode', 'auto'], minimum: [2, 1, 111]},
    {mode: 'edits', args: ['--permission-mode', 'acceptEdits']},
  ],
  gemini: [{mode: 'edits', args: ['--approval-mode', 'auto_edit']}],
}

export function approvalProvider(command: string): Provider | undefined {
  return Object.hasOwn(approvals, command) ? command as Provider : undefined
}

export function approvalOptions(provider: Provider, version?: string) {
  // Older peers may omit version information. The CLI still checks account eligibility.
  if (!approvalProvider(provider)) return []
  const installed = version?.match(/\bv?(\d+)\.(\d+)\.(\d+)\b/)?.slice(1).map(Number)
  return approvals[provider].map(({mode, minimum}) => {
    if (!installed || !minimum) return {mode, disabled: false}
    const i = minimum.findIndex((part, i) => part !== installed[i])
    return {mode, disabled: i >= 0 && installed[i] < minimum[i]}
  })
}

export function approvalArgs(provider: Provider, mode: SessionApproval) {
  if (mode === 'default') return []
  const option = approvals[provider].find(option => option.mode === mode)
  if (!option) throw new Error(`Unsupported approval mode for ${provider}`)
  return [...option.args]
}
