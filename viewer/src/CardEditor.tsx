import {useLanguage} from './Language'
import {tr} from './i18n.ts'
import {useLayoutEffect, useRef, type RefObject} from 'react'
import {autocompletion, completionStatus, currentCompletions, type CompletionContext} from '@codemirror/autocomplete'
import {EditorView, keymap, lineNumbers, highlightActiveLine} from '@codemirror/view'
import {Compartment, EditorState, Prec, type Text} from '@codemirror/state'
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands'
import {SearchQuery, search, searchKeymap, setSearchQuery} from '@codemirror/search'
import {isCaseSensitiveQuery} from './noteFind'
import {editorHighlight} from './editorHighlight.ts'
import {markdown} from '@codemirror/lang-markdown'
import {syntaxTree} from '@codemirror/language'
import {useView} from './store'
import {centerLine, completionLayer, followCaret, slashIcon} from './writingViewport'
import {formats, pasteAddress, slashCommands, writingKeys} from './writingCommands'
import {previewSelection} from './previewSelection'
import {inlinePreview, previewMarkdown} from './inlinePreview'
import {yamlFrontmatter} from '@codemirror/lang-yaml'
import {lintGutter, openLintPanel, setDiagnostics} from '@codemirror/lint'
import {errorText, uploadAsset} from './api'
import type {CanvasDraft} from './canvasDraft'
import {useDesk, type useWorkspace} from './desk'
import {resolveWiki, suggestions} from './vault'
import {betweenParagraphs, cursorKey, draftBody, draftPosition, liveBlock, normalize, pendingGap, previewChanged, previewDecorations, previewKeys, type ActiveBlock, type writingBody} from './livePreview'

function completions(get: () => ReturnType<typeof useWorkspace>) {
  return autocompletion({
    tooltipClass: state => currentCompletions(state)[0]?.type === 'slash' ? 'writing-completion slash-menu' : 'writing-completion',
    addToOptions: [{position: 30, render: slashIcon}],
    override: [(ctx: CompletionContext) => {
      const slash = slashCommands(ctx)
      if (slash) return slash
      const {nodes, info, schema} = get()
      const wiki = ctx.matchBefore(/\[\[[^[\]\n|#]*$/)
      if (wiki) {
        return {
          from: wiki.from + 2, filter: false,
          options: suggestions(wiki.text.slice(2), nodes, info.aliases).map((n) => ({
            label: n.title, detail: n.path, type: 'text',
            apply(view: EditorView, _c: unknown, from: number, to: number) {
              const suffix = view.state.sliceDoc(to, to + 2)
              view.dispatch({changes: {from, to: to + (suffix === ']]' ? 2 : 0), insert: '/' + n.path + ']]'}, selection: {anchor: from + n.path.length + 3}})
            },
          })),
        }
      }
      const tag = ctx.matchBefore(/(?:^|\s)#[\p{L}\p{N}_/-]*$/u)
      if (tag) return {from: tag.from + tag.text.indexOf('#') + 1, options: info.tags.map((label) => ({label, type: 'keyword'}))}
      const field = ctx.matchBefore(/^[\p{L}\p{N}_-]*:?:?$/u)
      if (field && (ctx.explicit || field.text)) {
        const names = [...new Set([...(schema.relations || []).map((r) => r.name), ...(info.relations || [])])]
        if (names.length) return {from: field.from, options: names.map((name) => ({label: name + '::', type: 'property', apply: name + ':: '}))}
      }
      return null
    }],
  })
}

const editorLanguage = new Compartment()
const editorChinese = EditorState.phrases.of({
  Find: '查找', Replace: '替换', next: '下一处', previous: '上一处', all: '全部',
  'match case': '区分大小写', regexp: '正则表达式', 'by word': '全词匹配',
  replace: '替换', 'replace all': '全部替换', close: '关闭', 'current match': '当前匹配',
  'on line': '所在行', 'replaced match on line $': '已替换第 $ 行的匹配', 'replaced $ matches': '已替换 $ 处',
  'Go to line': '跳转到行', go: '跳转', Diagnostics: '诊断', 'No diagnostics': '没有诊断信息', Completions: '补全建议',
})
const encode = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(file)
})

export interface Edit {
  body: ReturnType<typeof writingBody>
  offset: number
  start?: (view: EditorView) => void
  view: RefObject<EditorView | null>
  preview: (doc: Text, block: ActiveBlock, pointer?: boolean) => void
}

export interface SourceFindTarget {
  query: string
  start: number
  end: number
  seq: number
}

export function CardEditor({groupId, session, open, edit, heading, finish, changed, cursor, lintPanel, find, jump}: {
  groupId: string; session: CanvasDraft; open: (path: string) => void; edit?: Edit; heading?: number; finish?: () => void
  changed?: (content: string) => void; cursor: RefObject<number>; lintPanel?: number; find?: SourceFindTarget | null; jump?: {line: number}
}) {
  const {locale} = useLanguage()
  const typewriter = useView(s => s.typewriter)
  const desk = useDesk(), mount = useRef<HTMLDivElement>(null), cm = useRef<EditorView | null>(null)
  const live = useRef({desk, open, changed}); live.current = {desk, open, changed}
  const {doc, issues} = session.snapshot(), content = doc!.content

  useLayoutEffect(() => {
    const {path} = doc!, lineBreak = content.includes('\r\n') ? '\r\n' : '\n'
    const raw = edit?.body.doc ?? normalize(content), offset = edit?.body.offset ?? 0
    const full = edit?.body.full ?? ((v: string) => v.replaceAll('\n', lineBreak))
    let destroyed = false, syncing = false
    let saveCursor: number | undefined
    const uploads = new Set<{at: number}>()

    function upload(view: EditorView, files: FileList | undefined, at: number) {
      const images = Array.from(files || []).filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type))
      if (!images.length) return false
      const cur = live.current.desk, ins = {at}
      uploads.add(ins); session.uploading(1)
      void Promise.all(images.map(async (f) => {
        if (f.size > 32 * 1024 * 1024) throw Error(tr('附件上限为 32 MiB'))
        return '![[' + (await uploadAsset(cur.root, cur.prefs.folder, 'image.' + f.type.slice(6), await encode(f))) + ']]'
      })).then((links) => {
        const insert = links.join('\n'), pos = ins.at
        if (!destroyed) view.dispatch({changes: {from: pos, insert}, selection: {anchor: pos + insert.length}})
        else {
          const text = draftBody(view.state)
          if (session.snapshot().doc?.content !== full(text)) return cur.setIssue(tr('正文已变化，请手动插入附件 · {0}', insert))
          session.replace(full(view.state.sliceDoc(0, pos) + insert + text.slice(pos)))
        }
      }).catch((e) => cur.setIssue(errorText(e))).finally(() => { uploads.delete(ins); session.uploading(-1) })
      return true
    }

    const view = new EditorView({
      parent: mount.current!,
      state: EditorState.create({
        doc: raw, selection: {anchor: Math.min(edit?.offset ?? cursor.current, raw.length)},
        extensions: [
          EditorView.lineWrapping, history(), completionLayer(mount.current!),
          edit ? [
            previewMarkdown, liveBlock, inlinePreview, pendingGap.init(() => edit.body.gap),
            betweenParagraphs, previewSelection(edit.body.prefix),
            EditorView.decorations.compute([liveBlock, 'doc'], previewDecorations),
            // Keyboard padding would make a drag accelerate before reaching the edge.
            EditorView.scrollMargins.of(v => v.contentDOM.matches(':active') ? null : {top: 24, bottom: 32}), previewKeys,
          ]
            : [lineNumbers(), highlightActiveLine(), yamlFrontmatter({content: markdown()}), lintGutter(), search()],
          editorLanguage.of([]),
          editorHighlight, completions(() => live.current.desk), writingKeys,
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, {key: 'Mod-s', run: () => { void session.save(); return true }}]),
          Prec.high(EditorView.domEventHandlers({
            compositionend(_event, view) {
              if (useView.getState().typewriter) centerLine(view)
              return false
            },
            paste: (e, v) => upload(v, e.clipboardData?.files, v.state.selection.main.from) ||
              pasteAddress(e.clipboardData?.getData('text/plain') || '')(v),
            drop: (e, v) => upload(v, e.dataTransfer?.files, v.posAtCoords({x: e.clientX, y: e.clientY}) ?? v.state.selection.main.from),
            click(e, v) {
              const pos = v.posAtCoords({x: e.clientX, y: e.clientY})
              if (pos === null) return false
              const line = v.state.doc.lineAt(pos), task = line.text.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/)
              if (task) {
                const at = line.from + task[0].indexOf('[') + 1
                if (Math.abs(pos - at) <= 1 && (!edit || syntaxTree(v.state).resolveInner(at).name === 'TaskMarker')) {
                  v.dispatch({changes: {from: at, to: at + 1, insert: task[1] === ' ' ? 'x' : ' '}})
                  return true
                }
              }
              if (!e.metaKey && !e.ctrlKey) return false
              for (const m of line.text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
                if (pos < line.from + m.index || pos > line.from + m.index + m[0].length) continue
                const w = live.current.desk, found = resolveWiki(m[1], path, w.nodes, w.info.aliases)
                if (found === null) w.setIssue(tr('有多个同名目标，请补全路径'))
                else if (found) live.current.open(found)
                else void w.missing(m[1], path)
                return true
              }
              return false
            },
          })),
          EditorView.updateListener.of((u) => {
            cursor.current = offset + draftPosition(u.state)
            if (u.docChanged || u.selectionSet) {
              clearTimeout(saveCursor)
              saveCursor = window.setTimeout(remember, 350)
            }
            if ((u.docChanged || u.selectionSet || u.focusChanged) && u.state.selection.main.empty &&
                useView.getState().typewriter) centerLine(u.view)
            if (edit && previewChanged(u)) {
              edit.preview(u.state.doc, u.state.field(liveBlock), u.transactions.some(tr => tr.isUserEvent('select.pointer')))
            }
            if (!u.docChanged) return
            for (const up of uploads) up.at = u.changes.mapPos(up.at, 1)
            if (syncing) return
            const val = full(draftBody(u.state))
            live.current.changed?.(val); session.replace(val)
          }),
        ],
      }),
    })
    cm.current = view; cursor.current = offset + view.state.selection.main.head
    if (edit) {
      edit.view.current = view
      edit.start?.(view)
    } else session.check()
    let prev = content
    const unsub = session.subscribe(() => {
      if (edit) return
      const next = session.snapshot().doc!.content
      if (prev === next) return
      prev = next
      const val = next.replace(/\r\n/g, '\n')
      if (val === view.state.doc.toString()) return
      syncing = true
      try { view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: val}, selection: {anchor: Math.min(val.length, cursor.current)}}) }
      finally { syncing = false }
    })
    view.focus(); view.dispatch({scrollIntoView: true})
    function remember() {
      clearTimeout(saveCursor)
      const current = session.snapshot().doc
      if (!current) return
      const length = normalize(current.content).length
      try {
        localStorage.setItem(cursorKey(desk.root, path, groupId), JSON.stringify([Math.min(cursor.current, length), length]))
      } catch {}
    }
    window.addEventListener('wuwei:flush-reading', remember)
    window.addEventListener('pagehide', remember)
    return () => {
      remember()
      window.removeEventListener('wuwei:flush-reading', remember)
      window.removeEventListener('pagehide', remember)
      if (edit) edit.view.current = null
      unsub(); destroyed = true; view.destroy(); cm.current = null
    }
  }, [session, edit, groupId])

  useLayoutEffect(() => {
    if (typewriter && cm.current) return followCaret(cm.current)
    return undefined
  }, [typewriter, session, edit])

  useLayoutEffect(() => {
    const attrs = EditorView.contentAttributes.of({'aria-label': edit ? tr('实时预览') : tr('编辑笔记源码')})
    cm.current?.dispatch({effects: editorLanguage.reconfigure(locale === 'zh-CN' ? [attrs, editorChinese] : attrs)})
  }, [locale, session, edit])

  useLayoutEffect(() => {
    const view = cm.current
    if (!view || edit) return
    const text = view.state.doc
    view.dispatch(setDiagnostics(view.state, (issues || []).map((i) => {
      const line = text.line(Math.max(1, Math.min(text.lines, i.line)))
      return {from: line.from, to: line.to, severity: i.warning ? ('warning' as const) : ('error' as const), message: i.message, source: i.code}
    })))
  }, [issues, edit])

  useLayoutEffect(() => { if (!edit && lintPanel && cm.current) openLintPanel(cm.current) }, [lintPanel, edit])

  useLayoutEffect(() => {
    const view = cm.current
    if (!view || edit) return
    const q = find?.query || ''
    const effects = [setSearchQuery.of(new SearchQuery({search: q, caseSensitive: isCaseSensitiveQuery(q)}))]
    if (find && find.query && find.start >= 0 && find.end <= view.state.doc.length) {
      view.dispatch({
        effects: [...effects, EditorView.scrollIntoView(find.start, {y: 'center'})],
        selection: {anchor: find.start, head: find.end},
      })
    } else {
      view.dispatch({effects})
    }
  }, [find, edit])

  useLayoutEffect(() => {
    const view = cm.current
    if (!view || !jump) return
    const {from, to} = view.state.doc.line(Math.max(1, Math.min(jump.line, view.state.doc.lines)))
    view.dispatch({selection: {anchor: from, head: to}, effects: EditorView.scrollIntoView(from, {y: 'center'})})
    view.focus()
  }, [jump])

  return (
    <>
      {!edit && <div className="source-tools">{formats.map(([title, key, run]) => <button key={key} title={tr(title) + ' · ' + key} onMouseDown={e => e.preventDefault()} onClick={() => { if (cm.current) { run(cm.current); cm.current.focus() } }}>{tr(title)}</button>)}</div>}
      <div ref={mount} data-heading={heading} className={edit ? 'inline-source' : 'source-editor'}
        onKeyDownCapture={(e) => {
          if (edit && e.key === 'Escape' && !e.nativeEvent.isComposing && cm.current && !cm.current.composing && !completionStatus(cm.current.state)) {
            e.preventDefault(); e.stopPropagation()
            e.currentTarget.closest<HTMLElement>('.card-body-scroll')?.focus({preventScroll: true})
            finish?.()
          }
        }} />
    </>
  )
}
