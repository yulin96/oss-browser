import { computed, shallowReactive, ref, type ComputedRef, type Ref } from 'vue'

import type { TransferItem } from '../../../shared/types'
import type { ConfirmationRequest } from './useConfirmation'
import { t } from '../i18n'

const MAX_TRANSFER_RECORDS = 200

export interface TransferSummary {
  done: number
  total: number
  progress: number
}

export function useTransfers(
  requestConfirmation: (request: ConfirmationRequest) => void,
  acceptTransfer: () => boolean = () => true
): {
  transfers: ComputedRef<TransferItem[]>
  showTransfers: Ref<boolean>
  activeTransferTab: Ref<TransferItem['direction']>
  transferSummaries: ComputedRef<Record<TransferItem['direction'], TransferSummary>>
  activeTransferSummary: ComputedRef<TransferSummary>
  visibleTransfers: ComputedRef<TransferItem[]>
  hasCompletedTransfers: ComputedRef<boolean>
  hasVisibleTransfers: ComputedRef<boolean>
  canResumeTransfers: ComputedRef<boolean>
  canRetryTransfers: ComputedRef<boolean>
  canPauseTransfers: ComputedRef<boolean>
  initializeTransfers: () => void
  disposeTransfers: () => void
  resetTransfers: () => void
  clearCompletedTransferRecords: () => void
  pauseAllTransfers: () => Promise<void>
  resumeAllTransfers: () => Promise<void>
  retryFailedTransfers: () => Promise<void>
  retryTransfer: (id: string) => Promise<void>
  confirmDeleteAllTransfers: () => void
  cancelTransfer: (id: string) => Promise<void>
  confirmRestartUpload: (transfer: TransferItem) => void
} {
  // Each event replaces the complete row. Materialize newest-first order only on read.
  const records = shallowReactive(new Map<string, TransferItem>())
  const transfers = computed(() => Array.from(records.values()).reverse())
  let accountGeneration = 0
  const batches = shallowReactive(
    new Map<
      string,
      {
        direction: TransferItem['direction']
        rawDone: number
        rawTotal: number
        removedDone: number
      }
    >()
  )
  const showTransfers = ref(false)
  const activeTransferTab = ref<TransferItem['direction']>('upload')
  const ignoredBatchIds = new Set<string>()
  let removeTransferListener: (() => void) | undefined

  const transferSummaries = computed<Record<TransferItem['direction'], TransferSummary>>(() => {
    const summaries = {
      upload: { done: 0, total: 0, progress: 0 },
      download: { done: 0, total: 0, progress: 0 }
    }
    for (const batch of batches.values()) {
      if (!Number.isFinite(batch.rawDone) || !Number.isFinite(batch.rawTotal)) continue
      summaries[batch.direction].done += Math.max(0, batch.rawDone - batch.removedDone)
      summaries[batch.direction].total += Math.max(0, batch.rawTotal - batch.removedDone)
    }
    for (const transfer of transfers.value) {
      const batch = batches.get(transfer.batchId)
      if (batch && Number.isFinite(batch.rawDone) && Number.isFinite(batch.rawTotal)) continue
      summaries[transfer.direction].total += 1
      if (transfer.status === 'done') summaries[transfer.direction].done += 1
    }
    for (const summary of Object.values(summaries)) {
      summary.progress = summary.total ? summary.done / summary.total : 0
    }
    return summaries
  })
  const activeTransferSummary = computed(() => transferSummaries.value[activeTransferTab.value])
  const visibleTransfers = computed(() =>
    transfers.value.filter((transfer) => transfer.direction === activeTransferTab.value)
  )
  const hasCompletedTransfers = computed(() => activeTransferSummary.value.done > 0)
  const hasVisibleTransfers = computed(() => activeTransferSummary.value.total > 0)
  const canResumeTransfers = computed(() =>
    visibleTransfers.value.some((transfer) => transfer.status === 'paused')
  )
  const canRetryTransfers = computed(() =>
    visibleTransfers.value.some((transfer) => transfer.status === 'error')
  )
  const canPauseTransfers = computed(() =>
    visibleTransfers.value.some((transfer) => transfer.status === 'running')
  )

  function initializeTransfers(): void {
    removeTransferListener?.()
    removeTransferListener = window.ossBrowser.onTransfer((item) => {
      if (!acceptTransfer()) return
      if (ignoredBatchIds.has(item.batchId)) return
      const isNewBatch = !batches.has(item.batchId)
      records.set(item.id, item)
      if (item.batchId && Number.isFinite(item.batchDone) && Number.isFinite(item.batchTotal)) {
        const batch = batches.get(item.batchId)
        batches.set(item.batchId, {
          direction: item.direction,
          rawDone: Math.max(batch?.rawDone || 0, item.batchDone),
          rawTotal: item.batchTotal,
          removedDone: batch?.removedDone || 0
        })
      } else {
        console.error('[transfers] Invalid batch progress', {
          id: item.id,
          batchId: item.batchId,
          batchDone: item.batchDone,
          batchTotal: item.batchTotal
        })
      }
      if (records.size > MAX_TRANSFER_RECORDS) {
        for (const row of records.values()) {
          if (row.status === 'done' || row.status === 'cancelled') {
            records.delete(row.id)
            break
          }
        }
      }
      if (isNewBatch) {
        activeTransferTab.value = item.direction
        showTransfers.value = true
      }
    })
  }

  function disposeTransfers(): void {
    removeTransferListener?.()
    removeTransferListener = undefined
  }

  function resetTransfers(): void {
    for (const batchId of batches.keys()) ignoredBatchIds.add(batchId)
    accountGeneration += 1
    records.clear()
    batches.clear()
    showTransfers.value = false
    activeTransferTab.value = 'upload'
  }

  function clearCompletedTransferRecords(): void {
    for (const row of records.values()) {
      if (row.direction === activeTransferTab.value && row.status === 'done') records.delete(row.id)
    }
    for (const [batchId, batch] of batches) {
      if (batch.direction !== activeTransferTab.value) continue
      if (batch.rawDone >= batch.rawTotal) batches.delete(batchId)
      else batches.set(batchId, { ...batch, removedDone: batch.rawDone })
    }
  }

  async function pauseAllTransfers(): Promise<void> {
    await window.ossBrowser.transfers.pauseAll(activeTransferTab.value)
  }

  async function resumeAllTransfers(): Promise<void> {
    await window.ossBrowser.transfers.resumeAll(activeTransferTab.value)
  }

  async function retryFailedTransfers(): Promise<void> {
    await window.ossBrowser.transfers.retryFailed(activeTransferTab.value)
  }

  function retryTransfer(id: string): Promise<void> {
    return window.ossBrowser.transfers.retry(id)
  }

  function confirmDeleteAllTransfers(): void {
    const direction = activeTransferTab.value
    requestConfirmation({
      title: t('清除全部任务'),
      description: t('确定清除全部{name}任务吗？正在传输的任务将被取消，文件不会被删除。', {
        name: t(direction === 'upload' ? '上传' : '下载')
      }),
      confirmLabel: t('清除全部任务'),
      destructive: true,
      action: () => deleteAllTransfers(direction)
    })
  }

  async function deleteAllTransfers(direction: TransferItem['direction']): Promise<void> {
    const generation = accountGeneration
    const ids = new Set<string>()
    for (const [id, batch] of batches) {
      if (batch.direction === direction) ids.add(id)
    }
    await window.ossBrowser.transfers.cancelAll(direction)
    if (generation !== accountGeneration) return
    for (const id of ids) {
      ignoredBatchIds.add(id)
      batches.delete(id)
    }
    for (const row of records.values()) {
      if (ids.has(row.batchId)) records.delete(row.id)
    }
  }

  function cancelTransfer(id: string): Promise<void> {
    return window.ossBrowser.transfers.cancel(id)
  }

  function confirmRestartUpload(transfer: TransferItem): void {
    if (transfer.direction !== 'upload' || transfer.status !== 'error') return
    requestConfirmation({
      title: t('清理断点并重试'),
      description: t('确定清除「{name}」的本地断点并从头上传吗？远端残留分片可在 Bucket 页终止。', {
        name: transfer.name
      }),
      confirmLabel: t('清理并重试'),
      destructive: true,
      action: () => window.ossBrowser.transfers.restartUpload(transfer.id)
    })
  }

  return {
    transfers,
    showTransfers,
    activeTransferTab,
    transferSummaries,
    activeTransferSummary,
    visibleTransfers,
    hasCompletedTransfers,
    hasVisibleTransfers,
    canResumeTransfers,
    canRetryTransfers,
    canPauseTransfers,
    initializeTransfers,
    disposeTransfers,
    resetTransfers,
    clearCompletedTransferRecords,
    pauseAllTransfers,
    resumeAllTransfers,
    retryFailedTransfers,
    retryTransfer,
    confirmDeleteAllTransfers,
    cancelTransfer,
    confirmRestartUpload
  }
}
