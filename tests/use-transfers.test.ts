import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/i18n', () => ({ t: (key: string) => key }))

import { useTransfers } from '../src/renderer/src/composables/useTransfers'
import type { TransferItem } from '../src/shared/types'
import type { ConfirmationRequest } from '../src/renderer/src/composables/useConfirmation'

function transfer(overrides: Partial<TransferItem> = {}): TransferItem {
  return {
    id: 'transfer-1',
    batchId: 'batch-1',
    batchTotal: 1000,
    batchDone: 0,
    direction: 'upload',
    name: 'example.txt',
    progress: 0,
    status: 'running',
    ...overrides
  }
}

describe('useTransfers', () => {
  it('explains that clearing all tasks cancels transfers without deleting files', () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.confirmDeleteAllTransfers()
    expect(confirmation?.title).toBe('清除全部任务')
    expect(confirmation?.description).toContain('文件不会被删除')
    expect(cancelAll).not.toHaveBeenCalled()
  })
  it.each([
    ['upload', 'running'],
    ['upload', 'done'],
    ['upload', 'error'],
    ['download', 'paused'],
    ['download', 'cancelled']
  ] as const)('ignores %s/%s events from the previous account', (direction, status) => {
    let accept = true
    const state = useTransfers(
      () => undefined,
      () => accept
    )
    state.initializeTransfers()
    listener(transfer({ direction }))
    state.resetTransfers()
    const oldEvent = transfer({ direction, status, progress: 0.5 })
    listener(oldEvent)
    expect(state.transfers.value).toEqual([])
    accept = false
    listener(transfer({ batchId: 'new-batch' }))
    expect(state.transfers.value).toEqual([])
    accept = true
    listener(transfer({ batchId: 'new-batch' }))
    listener(oldEvent)
    expect(state.transfers.value.map((item) => item.batchId)).toEqual(['new-batch'])
  })
  let listener: (item: TransferItem) => void
  let confirmation: ConfirmationRequest | undefined
  const cancelAll = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    confirmation = undefined
    cancelAll.mockClear()
    vi.stubGlobal('window', {
      ossBrowser: {
        onTransfer: (nextListener: (item: TransferItem) => void) => {
          listener = nextListener
          return vi.fn()
        },
        transfers: {
          restartUpload: vi.fn().mockResolvedValue(undefined),
          retry: vi.fn().mockResolvedValue(undefined),
          retryFailed: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn().mockResolvedValue(undefined),
          pauseAll: vi.fn().mockResolvedValue(undefined),
          resumeAll: vi.fn().mockResolvedValue(undefined),
          cancelAll
        }
      }
    })
  })

  it('requires confirmation before clearing a failed upload checkpoint', async () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.confirmRestartUpload(transfer({ status: 'running' }))
    expect(confirmation).toBeUndefined()
    state.confirmRestartUpload(transfer({ direction: 'download', status: 'error' }))
    expect(confirmation).toBeUndefined()
    state.confirmRestartUpload(transfer({ status: 'error' }))
    expect(window.ossBrowser.transfers.restartUpload).not.toHaveBeenCalled()
    expect(confirmation?.destructive).toBe(true)
    await confirmation?.action()
    expect(window.ossBrowser.transfers.restartUpload).toHaveBeenCalledWith('transfer-1')
  })

  it('separates paused tasks from failed retries and preserves checkpoints for ordinary retry', async () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.initializeTransfers()
    listener(transfer({ status: 'error' }))
    expect(state.canResumeTransfers.value).toBe(false)
    expect(state.canRetryTransfers.value).toBe(true)
    await state.retryTransfer('transfer-1')
    await state.retryFailedTransfers()
    expect(window.ossBrowser.transfers.retry).toHaveBeenCalledWith('transfer-1')
    expect(window.ossBrowser.transfers.retryFailed).toHaveBeenCalledWith('upload')
    expect(window.ossBrowser.transfers.restartUpload).not.toHaveBeenCalled()
    expect(confirmation).toBeUndefined()
    listener(transfer({ status: 'paused' }))
    expect(state.canResumeTransfers.value).toBe(true)
    expect(state.canRetryTransfers.value).toBe(false)
    await state.resumeAllTransfers()
    expect(window.ossBrowser.transfers.resumeAll).toHaveBeenCalledWith('upload')
    state.activeTransferTab.value = 'download'
    await state.retryFailedTransfers()
    expect(window.ossBrowser.transfers.retryFailed).toHaveBeenLastCalledWith('download')
  })

  it('only opens the panel automatically for a new batch', () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.initializeTransfers()

    listener(transfer())
    expect(state.showTransfers.value).toBe(true)
    expect(state.transferSummaries.value.upload.total).toBe(1000)

    state.showTransfers.value = false
    listener(transfer({ progress: 0.5 }))
    listener(transfer({ id: 'transfer-2', name: 'second.txt' }))
    expect(state.showTransfers.value).toBe(false)

    listener(transfer({ id: 'transfer-3', batchId: 'batch-2', batchTotal: 1 }))
    expect(state.showTransfers.value).toBe(true)
  })

  it('bounds detailed records while preserving the batch total', () => {
    const state = useTransfers(() => undefined)
    state.initializeTransfers()

    for (let index = 0; index < 250; index += 1) {
      listener(
        transfer({
          id: `transfer-${index}`,
          batchTotal: 250,
          batchDone: index + 1,
          status: 'done',
          progress: 1
        })
      )
    }

    expect(state.transfers.value).toHaveLength(200)
    expect(state.transferSummaries.value.upload).toMatchObject({ done: 250, total: 250 })
  })

  it('keeps new-account transfers when an old clear request finishes', async () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.initializeTransfers()
    listener(transfer())
    const pending = Promise.withResolvers<void>()
    cancelAll.mockReturnValueOnce(pending.promise)
    state.confirmDeleteAllTransfers()
    const clearing = confirmation!.action()
    state.resetTransfers()
    listener(transfer({ id: 'next', batchId: 'next-batch' }))
    pending.resolve()
    await clearing
    expect(state.visibleTransfers.value.map((item) => item.id)).toEqual(['next'])
  })

  it('keeps listening if cancellation fails', async () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.initializeTransfers()
    listener(transfer())
    cancelAll.mockRejectedValueOnce(new Error('failed'))
    state.confirmDeleteAllTransfers()
    await expect(confirmation!.action()).rejects.toThrow('failed')
    listener(transfer({ status: 'done', progress: 1, batchDone: 1 }))
    expect(state.visibleTransfers.value[0].status).toBe('done')
  })

  it('preserves running and failed records and removes completed entries from the count once', () => {
    const state = useTransfers(() => undefined)
    state.initializeTransfers()
    listener(transfer({ id: 'active' }))
    listener(transfer({ id: 'failed', status: 'error' }))
    for (let n = 1; n <= 250; n++) {
      listener(transfer({ id: String(n), status: 'done', batchDone: n }))
    }
    state.clearCompletedTransferRecords()
    expect(state.visibleTransfers.value.map((item) => item.id)).toEqual(['failed', 'active'])
    listener(transfer({ id: 'active', status: 'done', batchDone: 251 }))
    expect(state.activeTransferSummary.value).toMatchObject({ done: 1, total: 750 })
  })

  it('ignores delayed progress after deleting a transfer batch', async () => {
    const state = useTransfers((request) => {
      confirmation = request
    })
    state.initializeTransfers()
    listener(transfer())

    state.confirmDeleteAllTransfers()
    await confirmation?.action()
    state.showTransfers.value = false
    listener(transfer({ progress: 0.5 }))

    expect(cancelAll).toHaveBeenCalledWith('upload')
    expect(state.transfers.value).toHaveLength(0)
    expect(state.showTransfers.value).toBe(false)
    expect(state.transferSummaries.value.upload.total).toBe(0)
  })
})
