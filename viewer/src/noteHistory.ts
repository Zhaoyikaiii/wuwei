type Version = {root: string; path: string; time: number; content: string}
const prefix = 'wuwei.draft.v1.'

export function recoveryDrafts(root: string) {
  const result: {path: string; content: string}[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(prefix)) continue
    try {
      const [vault, path] = JSON.parse(key.slice(prefix.length))
      if (vault !== root || typeof path !== 'string') continue
      const value = JSON.parse(localStorage.getItem(key) || 'null')
      if (typeof value?.content === 'string') result.push({path, content: value.content})
    } catch {}
  }
  return result
}

function versions<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, result: (v: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open('wuwei.versions', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('notes', {autoIncrement: true})
      store.createIndex('vault', ['root', 'time', 'path', 'bytes'])
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('notes', mode)
      db.close()
      let value: T
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(tx.error)
      run(tx.objectStore('notes'), v => { value = v })
    }
  })
}

// 只遍历索引元数据。每库最多 100 版、约 16 MiB，同一文件最多 15 版。
function scan(store: IDBObjectStore, root: string, trim: boolean, done: (entries: {id: number; path: string; time: number}[]) => void) {
  const query = store.index('vault').openKeyCursor(IDBKeyRange.bound([root], [root, []]), 'prev')
  const entries: {id: number; path: string; time: number}[] = []
  const counts = new Map<string, number>()
  let size = 0
  query.onsuccess = () => {
    const row = query.result
    if (!row) return done(entries)
    const [, time, path, bytes] = row.key as [string, number, string, number]
    const count = counts.get(path) || 0
    if (trim && (entries.length >= 100 || size + bytes > 16 * 1024 * 1024 || count >= 15)) store.delete(row.primaryKey)
    else {
      size += bytes
      counts.set(path, count + 1)
      entries.push({id: Number(row.primaryKey), path, time})
    }
    row.continue()
  }
}

export function remember(root: string, path: string, content: string) {
  if (content.length > 8 * 1024 * 1024) return Promise.reject(new RangeError())
  return versions<void>('readwrite', (store, done) => {
    store.add({root, path, time: Date.now(), content, bytes: content.length * 2})
    scan(store, root, true, () => done())
  })
}

export const listHistory = (root: string) => versions<{id: number; path: string; time: number}[]>('readonly',
  (store, done) => scan(store, root, false, done))

export const readHistory = (root: string, id: number) => versions<string | undefined>('readonly', (store, done) => {
  const req = store.get(id)
  req.onsuccess = () => {
    const item: Version | undefined = req.result
    done(item?.root === root ? item.content : undefined)
  }
})
