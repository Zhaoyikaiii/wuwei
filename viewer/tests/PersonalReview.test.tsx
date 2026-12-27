// @vitest-environment jsdom
import {expect, test, vi} from 'vitest'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import * as api from '../src/api'
import {tr} from '../src/i18n'
import {PersonalReview, ReviewContext, reviewBatch} from '../src/PersonalReview'

test('a failed preview can be retried without approving or refreshing the draft list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const preview = vi.spyOn(api, 'previewPersonalDraft')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({version: 'v1', body: 'Recovered preview'})
  const message: api.PersonalChatMessage = {
    id: 'batch', role: 'assistant', content: '', time: '', drafts: [{path: 'draft.md', version: 'v1'}],
  }
  const send = vi.fn()
  const client = new QueryClient()
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <ReviewContext value={{batch: reviewBatch([message]), disabled: false, send}}>
        <PersonalReview message={message} />
      </ReviewContext>
    </QueryClientProvider>))
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(container.querySelector('[role=status]')?.textContent).toBe(tr('请求失败'))
    expect(container.textContent).not.toContain('/drafts')
    expect(container.querySelector('.personal-review-menu')).toBeNull()
    const retry = container.querySelector('button')!
    expect(retry.textContent).toBe(tr('重试'))
    await act(async () => { retry.click(); await vi.advanceTimersByTimeAsync(1) })
    expect(preview).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('Recovered preview')
    expect(container.querySelector('.personal-review-menu')).not.toBeNull()
    expect(send).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
