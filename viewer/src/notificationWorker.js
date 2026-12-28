self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
    const monitor = event.notification.data?.target === 'monitor'
    const url = new URL(monitor ? '../?monitor=1' : '../?view=inbox', self.location.href)
    const eligible = windows.filter(client => {
      const target = new URL(client.url)
      return target.pathname === url.pathname && target.searchParams.get('view') !== 'kanban' && client.frameType !== 'nested'
    })
    const page = eligible.find(client => ['inbox', 'herdr', 'mobile'].includes(new URL(client.url).searchParams.get('view'))) ?? eligible[0]
    if (!page) return self.clients.openWindow(url.href)
    try {
      page.postMessage(monitor ? 'wuwei:open-monitor' : 'wuwei:open-inbox')
      return await page.focus()
    } catch { return self.clients.openWindow(url.href) }
  })())
})
