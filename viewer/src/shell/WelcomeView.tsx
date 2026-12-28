import {Card, CardContent, CardHeader} from '../ui'
import {LanguageSelect} from '../Language'
import {VaultControls} from '../WorkspaceDialogs'
import {tr} from '../i18n.ts'

export interface WelcomeViewProps {
  vaultError?: string
  indexIssue?: string
  choose: (pick: (signal: AbortSignal) => Promise<string>, removing?: string) => void
  busy: boolean
  recent: string[]
  removeRecent: (path: string) => void
}

export function WelcomeView({vaultError, indexIssue, choose, busy, recent, removeRecent}: WelcomeViewProps) {
  return (
    <div className="vault-welcome">
      <Card as="section" className="vault-welcome-card" aria-labelledby="welcome-title">
        <CardHeader
          title={
            <div className="vault-welcome-brand">
              <img src="./assets/wuwei.svg" width="24" height="24" alt="" />
              <h1 id="welcome-title">{tr('欢迎使用 Wuwei')}</h1>
            </div>
          }
          description={tr('本地优先的知识工作区与 AI Agent 指挥中心。笔记 100% 保存在本地标准 Markdown 文件夹中。')}
          action={<LanguageSelect />}
        />
        <CardContent>
          {(vaultError || indexIssue) && (
            <p className="inline-error" role="alert" style={{marginBottom: 12}}>
              {vaultError || indexIssue}
            </p>
          )}
          <VaultControls root="" choose={choose} busy={busy} recent={recent} removeRecent={removeRecent} />
        </CardContent>
      </Card>
    </div>
  )
}
