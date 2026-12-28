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
      <section aria-labelledby="welcome-title">
        <header className="vault-welcome-brand">
          <h1 id="welcome-title">{tr('欢迎使用 Wuwei')}</h1>
          <LanguageSelect />
        </header>
          {(vaultError || indexIssue) && (
            <p className="inline-error" role="alert" style={{marginBottom: 12}}>
              {vaultError || indexIssue}
            </p>
          )}
          <VaultControls root="" choose={choose} busy={busy} recent={recent} removeRecent={removeRecent} />
      </section>
    </div>
  )
}
