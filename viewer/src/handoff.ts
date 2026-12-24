import type {HerdrTerminal} from './api'
import {isLiveTerminal} from './agentLabels.ts'

// 默认工作组的 ID 在所有库都相同，需要本机明确配置的目录才能匹配。
export function handoffTerminals(list: HerdrTerminal[], group: string, machine: string, cwd: string) {
  if (!machine) return []
  return list.filter(t => isLiveTerminal(t) && t.machine === machine &&
    (group === 'default' ? !!cwd && t.cwd === cwd && (!t.group_id || t.group_id === group) : t.group_id === group))
}
