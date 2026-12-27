import {createContext, useContext, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {previewPersonalDraft, type DraftAction, type PersonalChatMessage, type PersonalDraftRef} from './api'
import {getLocale, tr} from './i18n'
import {Markdown} from './PersonalCards'
import {Icon} from './Icon'

export function reviewBatch(messages: PersonalChatMessage[]) {
  const batch = messages.slice().reverse().find(m => m.status === 'topic' || (m.role === 'assistant' && !m.review && !m.review_hint))
  if (!batch?.drafts?.length) return
  const reviewed = new Map<number, DraftAction>()
  for (const {review} of messages) {
    if (review && review.for === batch.id) reviewed.set(review.index, review.action)
  }
  return {id: batch.id, reviewed}
}

export const ReviewContext = createContext<{
  batch: ReturnType<typeof reviewBatch>
  disabled: boolean
  send: (message: string) => void
} | undefined>(undefined)

const commands = {fact: 'approve', decision: 'decision', dismiss: 'dismiss'}
const labels = {fact: '存为事实', decision: '存为决定', dismiss: '不采纳'} as const
const outcomes = {fact: '已存为事实', decision: '已存为决定', dismiss: '已忽略'} as const

function ReviewItem({item, index}: {item: PersonalDraftRef; index: number}) {
  const context = useContext(ReviewContext)!
  const reviewed = context.batch?.reviewed.get(index)
  const [expanded, setExpanded] = useState(false)
  const preview = useQuery({
    queryKey: ['personal', 'draft', item.path, item.version],
    queryFn: ({signal}) => previewPersonalDraft(item.path, signal),
    enabled: !reviewed, retry: false, gcTime: 0,
  })
  const draft = preview.data
  function submit(action: DraftAction) {
    if (getLocale() === 'en') context.send('/' + commands[action] + ' ' + index)
    else context.send(action === 'dismiss' ? '忽略第 ' + index + ' 条' : '第 ' + index + ' 条' + labels[action])
  }
  return <li>
    <code className="personal-ordinal">{index}</code>
    <div>
      {reviewed ? <span className="personal-outcome">{tr(outcomes[reviewed])}</span>
        : preview.isError ? <div className="flex-row">
          <span role="status">{tr('请求失败')}</span>
          <button className="plain-button" type="button" disabled={preview.isFetching} onClick={() => void preview.refetch()}>{tr('重试')}</button>
        </div>
        : !draft ? <span role="status">{tr('正在读取预览…')}</span>
          : draft.version !== item.version ? <span>{tr('草稿已变化，发送 /drafts 刷新。')}</span> : <>
            <button className="personal-review-menu icon-button" type="button" aria-expanded={expanded}
              aria-label={tr('处理第 {0} 条草稿', index)} title={tr('处理第 {0} 条草稿', index)} onClick={() => setExpanded(!expanded)}>
              <Icon name="more" />
            </button>
            {draft.title && <h4>{draft.title}</h4>}
            <Markdown text={draft.body} />
            {expanded && <div className="personal-review-actions">
              {(['fact', 'decision', 'dismiss'] as const).map(action =>
                <button type="button" key={action} disabled={context.disabled || preview.isFetching}
                  onClick={() => submit(action)}>{tr(labels[action])}</button>)}
            </div>}
          </>}
    </div>
  </li>
}

export function PersonalReview({message}: {message: PersonalChatMessage}) {
  const context = useContext(ReviewContext)
  if (!message.drafts?.length || !context) return null
  if (context.batch?.id !== message.id) return <p className="personal-outcome">{tr('此列表已过期，发送 /drafts 查看最新草稿。')}</p>
  const batch = context.batch
  const next = message.drafts.findIndex((_, i) => !batch.reviewed.has(i + 1)) + 1
  return <section className="personal-review" aria-label={tr('待处理草稿')}>
    <ol>{message.drafts.map((item, i) => <ReviewItem key={item.path} item={item} index={i + 1} />)}</ol>
    {next > 0 && <p>{tr('回复「第 {0} 条存为事实」「第 {0} 条存为决定」或「忽略第 {0} 条」。', next)}</p>}
  </section>
}
