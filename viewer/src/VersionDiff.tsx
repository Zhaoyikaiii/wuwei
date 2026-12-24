import {tr} from './i18n'
import {editDocument, type Document} from './api'
import {remember} from './noteHistory'
import {agentFileDiff} from './agentFileDiff'

export function VersionDiff({current, previous}: {current: string; previous: string}) {
  const large = current.split('\n', 5001).length + previous.split('\n', 5001).length > 5000
  return <>
    <div className="agent-columns"><strong>{tr('当前版本')}</strong><strong>{tr('历史版本')}</strong></div>
    <div className="agent-diff version-diff" tabIndex={0}>
      {large ? <div className="agent-columns"><pre>{current}</pre><pre>{previous}</pre></div> :
        agentFileDiff(current, previous).map((row, i) => <div className="agent-columns" key={i} data-change={row.changed}>
          <code>{row.left}</code><code>{row.right}</code></div>)}
    </div>
  </>
}

// Back up once, then validate both the live draft and the disk revision.
export async function restoreVersion(root: string, current: Document, content: string, clean: () => boolean) {
  if (!clean()) throw Error(tr('请先处理未保存的笔记'))
  try { await remember(root, current.path, current.content) }
  catch { throw Error(tr('本机未能保存笔记历史版本')) }
  if (!clean()) throw Error(tr('请先处理未保存的笔记'))
  const result = await editDocument(root, {path: current.path, content, expected_hash: current.content_hash})
  if (result.conflict) throw Error(tr('文件已变化，请重新读取'))
}
