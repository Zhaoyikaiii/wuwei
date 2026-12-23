import {frontmatter, yamlDoc} from './vault.ts'
import {tr} from './i18n.ts'

export function skillVersion(content: string) {
  try {
    const fields = yamlDoc(frontmatter(content).source)
    const value = fields.getIn(['metadata', 'version']) ?? fields.get('version')
    return typeof value === 'number' || typeof value === 'string' ? String(value).trim().slice(0, 64) : ''
  } catch { return '' }
}

// 只读取已经脱敏的入口配置，检查时不执行第三方命令。
export function checkEntry(skill: boolean, preview: string) {
  if (!skill) {
    if (!/^\s*(?:"(?:command|url|serverUrl)"\s*:|(?:command|url|serverUrl)\s*=)/m.test(preview)) return tr('缺少启动命令或地址')
    return ''
  }
  const {source, body} = frontmatter(preview)
  try {
    const fields = yamlDoc(source)
    if (!['name', 'description'].every(k => typeof fields.get(k) === 'string' && String(fields.get(k)).trim())) return tr('缺少名称或描述')
    if (!body.trim()) return tr('缺少使用说明')
    return ''
  } catch { return tr('属性格式错误') }
}
