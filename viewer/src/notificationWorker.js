self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
    const url = new URL('../?view=inbox', self.location.href)
    const page = windows.find(client => new URL(client.url).pathname === url.pathname)
    if (!page) return self.clients.openWindow(url.href)
    page.postMessage('wuwei:open-inbox')
    return page.focus()
  })())
})
