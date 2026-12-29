import {useMemo, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, getTaskBriefing, type PersonalConfig} from './api'
import {useDesk} from './desk'
import {PathLabel} from './ui/path-label'
import {getLocale, tr} from './i18n'
import {Icon} from './Icon'
import {canMove} from './kanban'
import {KanbanReview, type FollowTask, type TaskReview} from './KanbanReview'
import {reverseMoves, writeBoardMoves} from './KanbanSelection'
import {trackingLabel} from './KanbanTask'
import type {BoardMoveRequest} from './mygo'
import {visibleAddress} from './PersonalSessions'
import {propertyRuleFor} from './queryBuilder'
import {Modal} from './Search'
import {DelayTask, useProjects} from './ProjectControls'
import {TaskPermission} from './TaskPermission'
import {briefingGroups, compareBriefing, completion, readBriefing, rememberBriefing} from './briefing'

type BriefingProps = {
  config: PersonalConfig; openNote: (path: string) => void
  follow: FollowTask
}

export function PersonalBriefing({config, openNote, follow}: BriefingProps) {
  const desk = useDesk()
  const later = useProjects()?.log.later
  const cache = useQueryClient()
  const heading = useRef<HTMLHeadingElement>(null)
  const [seen, setSeen] = useState(() => readBriefing(desk.root))
  const [open, setOpen] = useState<{previous: typeof seen; onlyChanges: boolean}>()
  const previous = open ? open.previous : seen
  const [review, setReview] = useState<TaskReview>()
  const tracking = ['personal', 'tracking', desk.root]
  const query = useQuery({
    queryKey: [...tracking, 'briefing', config.memory_root, config.ignored_paths],
    queryFn: ({signal}) => {
      // Include newly seen paths during this visit, too. A task may be
      // completed elsewhere while the user has the list open.
      const paths = new Set(seen?.keys())
      for (const path of open?.previous?.keys() ?? []) paths.add(path)
      return getTaskBriefing(desk.root, [...paths], signal)
    },
    retry: false, gcTime: 0, refetchInterval: 30000,
  })
  const data = query.isError ? undefined : query.data
  const groups = useMemo(() => briefingGroups(desk.schema, data?.tasks?.filter(t=>!later?.[t.path]), data?.links), [desk.schema, data, later])
  const selected = review && groups.flatMap(([, rows]) => rows).find(t => t.item.path === review.item.path)
  const finish = selected && completion(desk.schema, selected.item)
  const move = useMutation({
    retry: false, networkMode: 'always', gcTime: 0,
    mutationFn: async (request: BoardMoveRequest) => {
      if (desk.drafts.hasPending(request.moves[0].path)) throw Error(tr('请先处理笔记的草稿或冲突'))
      const hashes = await writeBoardMoves(desk, request)
      return request.moves[0].to === 'done' ? reverseMoves(desk.schema, request, hashes) ?? null : null
    },
    onSettled: () => cache.invalidateQueries({queryKey: tracking}),
  })
  const accepted = move.isSuccess && move.variables.moves[0].to === 'done' ? move.variables.moves[0].path : undefined
  const {all, snapshot, changes} = useMemo(() => compareBriefing(groups, previous,
    data?.completed?.filter(t => t.path !== accepted)), [groups, previous, data?.completed, accepted])
  const counts = all.map(([section, rows]) => tr(section) + ' ' + rows.length)
  if (changes.size) counts.unshift(tr('变化 {0}', changes.size))
  const summary = counts.join(' · ')
  const total = all.reduce((n, [, rows]) => n + rows.length, 0)
  const rest = total - (all[0]?.[1].length ?? 0)
  function show() {
    // Freeze the comparison for this visit. Polls and failed reads must
    // never acknowledge changes the user hasn't opened.
    setOpen({previous: seen, onlyChanges: changes.size > 0})
    if (data) {
      rememberBriefing(desk.root, snapshot)
      setSeen(snapshot)
    }
  }
  const title = tr('今日简报')
  const undo = move.data
  const date = new Date(query.dataUpdatedAt)
  function close() {
    heading.current?.closest('dialog')?.close()
    setOpen(undefined)
    setReview(undefined)
    move.reset()
  }
  if (!open && !summary && !query.isError) return null
  return <>
    <button type="button" className="personal-brief" aria-haspopup="dialog" aria-expanded={!!open} title={summary}
      aria-label={[title, query.isError ? tr('简报暂时不可用') : summary].join(' · ')} onClick={show}>
      <strong>{title}</strong>
      {query.isError ? <span>{tr('简报暂时不可用')}</span> : <>
        <span className="brief-summary">{summary}</span>
        <span className="brief-first">{counts[0]}{!changes.size && rest > 0 && ' +' + rest}</span>
      </>}
      <Icon name="right" />
    </button>
    {open && createPortal(<Modal title={title} close={close} className="personal-briefing">
      <header>
        <h2 ref={heading}>{title}</h2>
        {data && <time title={tr('上次刷新')} dateTime={date.toISOString()}>
          <span>{date.toLocaleDateString(getLocale(), {month: 'short', day: 'numeric'})} </span>
          {date.toTimeString().slice(0, 5)}
        </time>}
        <button className="icon-button" type="button" aria-label={tr('刷新简报')} title={tr('刷新简报')}
          disabled={query.isFetching || move.isPending} onClick={() => { move.reset(); void query.refetch() }}><Icon name="refresh" /></button>
        <button className="icon-button" type="button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
      </header>
      {previous && data && <div className="briefing-filter" role="group" aria-label={tr('自上次查看以来')}>
        <button type="button" aria-pressed={!open.onlyChanges} onClick={() => setOpen({...open, onlyChanges: false})}>
          {tr('全部')} {total}</button>
        <button type="button" aria-pressed={open.onlyChanges} onClick={() => setOpen({...open, onlyChanges: true})}>
          {tr('变化 {0}', changes.size)}</button>
        <small>{tr('自上次查看以来')}</small>
      </div>}
      {move.error && <p role="alert">{'status' in move.error && move.error.status === 409
        ? tr('笔记版本已变化，未移动卡片') : errorText(move.error)}
        <button className="text-button" type="button" onClick={() => openNote(move.variables.moves[0].path)}>{tr('查看笔记')}</button>
      </p>}
      {move.isSuccess && <p role="status">{move.variables.moves[0].to === 'done' ? tr('已移至「{0}」', tr('已完成')) : tr('已撤销移列')}
        {undo && !query.isError && <button className="text-button" type="button" onClick={() => move.mutate(undo)}>{tr('撤销移列')}</button>}
      </p>}
      <div className="briefing-list" aria-busy={move.isPending}>
        {query.isError ? <p role="alert">{tr('简报暂时不可用')}</p> : open.onlyChanges && !changes.size ?
          <p>{tr('自上次查看后暂无变化')}</p> : !all.length && <p>{tr('暂无需要跟进的任务')}</p>}
        {all.map(([section, rows]) => {
          const tasks = open.onlyChanges ? rows.filter(t => changes.has(t.item.path)) : rows
          return tasks.length > 0 && <section key={section}>
            <h3>{tr(section)} <code>{tasks.length}</code></h3>
            {tasks.map(({item, link, links}) => {
              const change = changes.get(item.path)
              const permission = section === '等待授权' && link?.machine && link.created_ms && !link.failed
              return <div className="briefing-row" key={item.path}>
                <button type="button" className="briefing-task" title={item.path} disabled={move.isPending}
                  onClick={() => link ? setReview({item, link, field: 'status'}) : openNote(item.path)}>
                  <span>{item.title || <PathLabel path={item.path}/>}
                    {change && <small className="briefing-change">{tr(change)}
                      {change !== '新增' && change !== '有更新' && ' → ' + tr(section)}</small>}
                  </span>
                  {link && <code title={visibleAddress(link.agent_id)}>@{visibleAddress(link.agent_id)}{links.length > 1 && ' +' + (links.length - 1)}</code>}
                  {!permission && <small>{link ? trackingLabel(link) : item.value === 'blocked' ? tr('已阻塞') : tr('查看笔记')}
                    {link?.state === 'working' && !link.stale && !!link.progress && ' ' + link.progress + '%'}</small>}
                  <Icon name="right" />
                </button>
                <DelayTask item={item} />
                {!!permission && link && <TaskPermission key={JSON.stringify([link.machine, link.agent_id, link.created_ms])}
                  root={desk.root} link={link} disabled={move.isPending || !!review} />}
              </div>
            })}
          </section>
        })}
      </div>
    </Modal>, document.body)}
    {review && <KanbanReview root={desk.root} review={review} close={() => setReview(undefined)}
      current={!!selected && selected.item.content_hash === review.item.content_hash && selected.item.value === review.item.value}
      links={selected?.links ?? []} open={(note, agent) => { close(); follow(note, agent) }}
      openNote={() => openNote(review.item.path)}
      finish={finish && (sessions => move.mutate({...finish, review_sessions: sessions}))}
      reversible={canMove(propertyRuleFor(desk.schema, 'status', 'task', review.item.path), 'done', review.item.value)} />}
  </>
}
