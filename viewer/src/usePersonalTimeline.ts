import {useCallback, useEffect, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {cancelPersonalQueueItem, getPersonalChat, sendPersonalChat, subscribePersonalEvents, type PersonalChatHistory, type PersonalChatMessage, type PersonalChatRequest, type PersonalEvent} from './api'

export const idle: PersonalChatHistory = {
  state: 'idle', queued_count: 0, active_turn_id: '', activity: '', streaming_text: '', messages: [],
}

function applyEvent(current: PersonalChatHistory, event: PersonalEvent): PersonalChatHistory {
  switch (event.type) {
    case 'snapshot': return event.data
    case 'cleared': return idle
    case 'state': {
      const next = event.data
      const sameTurn = next.state === 'working' && next.active_turn_id === current.active_turn_id
      let messages = next.state === 'working' && !sameTurn
        ? current.messages.map(m => m.id === next.active_turn_id ? {...m, status: 'running' as const} : m)
        : current.messages
      // The server retains a bounded log. Keep long-lived tabs aligned with
      // a fresh snapshot when older rows age out.
      if (next.message_count != null && next.message_count < messages.length) {
        messages = messages.slice(messages.length - next.message_count)
      }
      // Queue-only updates may omit the trace. New turns and idle states
      // must never inherit the previous turn's progress.
      return {
        ...current, ...next, messages, error: next.error,
        phases: next.phases ?? (sameTurn ? current.phases : []),
        tools: next.tools ?? (sameTurn ? current.tools : []),
        streaming_text: sameTurn ? current.streaming_text : '',
      }
    }
    case 'message': {
      const row = event.data
      // A queued user can be between an original question and its reply.
      // Match by ID, including when the HTTP acknowledgement arrived first.
      const messages = current.messages.map(m => {
        if (m.id === row.id) return row
        if (row.turn_id === m.id) return {...m, status: row.status}
        return m
      })
      if (!messages.includes(row)) messages.push(row)
      return {...current, messages}
    }
    case 'delta':
      if (event.data.turn_id !== current.active_turn_id) return current
      return {...current, streaming_text: current.streaming_text + event.data.delta}
    case 'activity':
      if (event.data.turn_id !== current.active_turn_id) return current
      return {
        ...current, activity: event.data.activity, streaming_text: event.data.reset ? '' : current.streaming_text,
        phases: current.phases?.includes(event.data.activity) ? current.phases : [...current.phases ?? [], event.data.activity],
      }
  }
}

export function usePersonalTimeline(bot = 'local', root?: string) {
  const cache = useQueryClient()
  const [timeline, setTimeline] = useState<PersonalChatHistory>()
  const [connection, setConnection] = useState<'connecting' | 'online' | 'polling' | 'offline'>('connecting')
  const [pending, setPending] = useState<string>()
  const [readError, setReadError] = useState<unknown>()
  const revision = useRef(0)
  const awaiting = useRef<{id: string; accepted: boolean} | undefined>(undefined)
  const acknowledge = useCallback((messages: PersonalChatMessage[]) => {
    const ticket = awaiting.current
    if (ticket && messages.some(m => m.role === 'user' && m.request_id === ticket.id)) {
      ticket.accepted = true
      awaiting.current = undefined
      setPending(undefined)
    }
  }, [])
  const post = useCallback(async (req: PersonalChatRequest) => {
    const ticket = {id: req.request_id, accepted: false}
    awaiting.current = ticket
    setPending(req.message)
    try {
      return await sendPersonalChat(req, undefined, bot)
    } catch (error) {
      // The server may have persisted the turn even though the connection
      // dropped. Reconcile once, without ever automatically resending it.
      const status = error instanceof Error && 'status' in error ? Number(error.status) : 0
      if (!ticket.accepted && (!status || status >= 500)) {
        const before = revision.current
        const snapshot = await getPersonalChat(AbortSignal.timeout(3000), root, bot).catch(() => undefined)
        if (snapshot && awaiting.current === ticket) {
          acknowledge(snapshot.messages)
          if (ticket.accepted && before === revision.current) {
            revision.current++
            setTimeline(snapshot)
          }
        }
      }
      if (!ticket.accepted) throw error
      return undefined
    } finally {
      if (awaiting.current === ticket) {
        awaiting.current = undefined
        setPending(undefined)
      }
    }
  }, [acknowledge, bot, root])
  const withdraw = useCallback(async (id: string) => {
    const before = revision.current
    try {
      const result = await cancelPersonalQueueItem(id, bot)
      if (!result.ok || result.turn_id !== id) throw Error('Unexpected queue response')
      // A live message may already have removed this item. In polling mode,
      // update only the requested row, preserving the active stream.
      setTimeline(current => {
        if (!current?.messages.some(m => m.id === id && m.status === 'queued')) return current
        return {...current, queued_count: Math.max(0, current.queued_count - 1),
          messages: current.messages.map(m => m.id === id ? {...m, status: 'stopped' as const} : m)}
      })
      revision.current++
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 409 && before === revision.current) {
        const next = await getPersonalChat(undefined, root, bot)
        if (revision.current === before) setTimeline(next)
      }
      throw error
    }
  }, [bot, root])
  useEffect(() => {
    let closed = false
    let poll: ReturnType<typeof setTimeout> | undefined
    let request: AbortController | undefined
    const refreshMemory = () => {
      void cache.invalidateQueries({queryKey: ['personal', 'config']})
      void cache.invalidateQueries({queryKey: ['personal', 'context']})
      void cache.invalidateQueries({queryKey: ['personal', 'overview']})
    }
    // Browsers normally recover via EventSource. Keep the log usable if a
    // proxy closes the stream permanently or the browser lacks SSE.
    async function fallback() {
      if (closed || request) return
      clearTimeout(poll)
      const controller = new AbortController()
      request = controller
      const before = revision.current
      try {
        const snapshot = await getPersonalChat(controller.signal, root, bot)
        if (controller.signal.aborted) return
        setConnection('polling')
        acknowledge(snapshot.messages)
        if (before === revision.current) setTimeline(snapshot)
        setReadError(undefined)
      } catch (err) {
        if (!controller.signal.aborted) {
          setConnection('offline')
          setReadError(err)
        }
      } finally {
        if (!controller.signal.aborted) {
          request = undefined
          poll = setTimeout(fallback, 3000)
        }
      }
    }
    const unsubscribe = subscribePersonalEvents(event => {
      if (closed) return
      if (event.type === 'snapshot') {
        request?.abort()
        request = undefined
        clearTimeout(poll)
        if (revision.current) {
          refreshMemory()
          void cache.invalidateQueries({queryKey: ['personal', 'tracking']})
        }
        acknowledge(event.data.messages)
        setConnection('online')
        setReadError(undefined)
      }
      if (event.type === 'message') acknowledge([event.data])
      if (event.type === 'message' && event.data.host_snapshot) {
        void cache.invalidateQueries({queryKey: ['personal', 'tracking']})
        void cache.invalidateQueries({queryKey: ['personal', 'agents']})
        void cache.invalidateQueries({queryKey: ['personal', 'overview']})
      }
      if (event.type === 'message' && event.data.skill_list) void cache.invalidateQueries({queryKey: ['personal', 'skills']})
      if (event.type === 'message' && (event.data.review || event.data.triggered_skills?.some(s => s.draft_path))) refreshMemory()
      if (event.type === 'cleared' || event.type === 'snapshot' || event.type === 'message') revision.current++
      setTimeline(current => applyEvent(current ?? idle, event))
    }, fallback, root, bot)
    return () => {
      closed = true
      clearTimeout(poll)
      request?.abort()
      unsubscribe()
    }
  }, [cache, acknowledge, root, bot])
  return {timeline, setTimeline, revision, connection, readError, pending, post, withdraw}
}
