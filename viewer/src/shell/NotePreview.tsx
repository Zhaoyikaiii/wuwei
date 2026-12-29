import {useQuery} from '@tanstack/react-query'
import {useDesk} from '../desk'
import {readVaultNote} from '../api'
import {Reading} from '../Reading'
import {tr} from '../i18n'
import {PathLabel} from '../ui'

export function NotePreview({path, open}: {path: string; open: (path: string) => void}) {
  const desk = useDesk()
  const note = useQuery({
    queryKey: ['note-preview', desk.root, path, desk.revision],
    queryFn: ({signal}) => readVaultNote(desk.root, path, signal),
    gcTime: 0,
  })
  return <article className="knowledge-preview">
    <PathLabel path={path}/>
    {note.isPending && <p role="status">{tr('正在读取…')}</p>}
    {note.isError && <p role="alert">{tr('无法读取笔记')}</p>}
    {note.data && <Reading doc={note.data} open={open}/>}
  </article>
}
