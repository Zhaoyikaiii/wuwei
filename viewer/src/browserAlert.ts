// Android requires persistent notifications. The worker only handles taps,
// and has no fetch handler, cache, or background polling.
export async function showBrowserAlert(title: string, options: NotificationOptions, action: string) {
  if (navigator.serviceWorker) {
    try {
      const registration = await navigator.serviceWorker.register('./assets/notificationWorker.js')
      if (!registration.active && registration.installing) {
        const worker = registration.installing
        await new Promise<void>((resolve, reject) => worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') resolve()
          if (worker.state === 'redundant') reject()
        }))
      }
      await registration.showNotification(title, options)
      return
    } catch { /* Some browsers support only page notifications. */ }
  }
  const alert = new Notification(title, options)
  alert.onclick = () => { window.focus(); alert.close(); window.dispatchEvent(new Event(action)) }
}

