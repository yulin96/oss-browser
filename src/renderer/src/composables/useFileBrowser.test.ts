import { effectScope, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APP_SETTINGS } from '../../../shared/app-settings'
import type { ObjectListResult, ObjectScanResult } from '../../../shared/types'
import { useFileBrowser } from './useFileBrowser'

vi.mock('../i18n', () => ({ t: (key: string) => key }))

const firstBucket = { name: 'first-bucket', region: '' }
const secondBucket = { name: 'second-bucket', region: '' }
const list = vi.fn<() => Promise<ObjectListResult>>()
const scan = vi.fn<() => Promise<ObjectScanResult>>()
let scope: ReturnType<typeof effectScope>

beforeEach(() => {
  scope = effectScope()
  list.mockReset().mockResolvedValue({ objects: [], isTruncated: false })
  scan.mockReset()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.stubGlobal('window', {
    ossBrowser: {
      objects: { list, scan },
      buckets: { getStorageStat: vi.fn(async () => null) }
    }
  })
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function browser(): ReturnType<typeof useFileBrowser> {
  return scope.run(() =>
    useFileBrowser({
      settings: { ...DEFAULT_APP_SETTINGS },
      profileId: () => 'test-account',
      closeModal: vi.fn(),
      runBrowserTask: (task) => task()
    })
  )!
}

describe('object navigation properties', () => {
  const parents = ['', '/', 'a/', 'a//', '照片//']
  const children = ['', 'nested', '字 符']
  it.each(parents.flatMap((parent) => children.map((child) => [parent, child] as const)))(
    'going up from parent %j plus segment %j returns the exact parent key',
    async (parent, child) => {
      const fileBrowser = browser()
      await fileBrowser.visit(firstBucket, parent + child + '/')
      await fileBrowser.goUp()
      expect(fileBrowser.addressInput.value).toBe(`oss://${firstBucket.name}/${parent}`)
      expect(list).toHaveBeenLastCalledWith(firstBucket.name, parent, undefined)
    }
  )

  it.each(['', 'nested', 'nested/', '照片//child'])(
    'records initial location %j as the first Back destination',
    async (path) => {
      const fileBrowser = browser()
      fileBrowser.buckets.value = [firstBucket]
      await fileBrowser.openInitialLocation([firstBucket], `oss://${firstBucket.name}/${path}`)
      const initial = fileBrowser.addressInput.value
      await fileBrowser.visit(firstBucket, 'elsewhere/')
      await fileBrowser.goBack()
      expect(fileBrowser.addressInput.value).toBe(initial)
      expect(fileBrowser.navigationIndex.value).toBe(0)
      await fileBrowser.goForward()
      expect(fileBrowser.prefix.value).toBe('elsewhere/')
      expect(fileBrowser.navigationHistory.value).toHaveLength(2)
    }
  )

  it.each([
    { bucket: firstBucket, path: 'child/' },
    { bucket: secondBucket, path: 'source/' }
  ])(
    'discards the previous search after navigating to $bucket.name/$path',
    async ({ bucket, path }) => {
      vi.useFakeTimers()
      const fileBrowser = browser()
      let finishSearch!: (result: ObjectScanResult) => void
      scan.mockReturnValueOnce(new Promise((resolve) => (finishSearch = resolve)))
      await fileBrowser.visit(firstBucket, 'source/')
      fileBrowser.searchText.value = 'needle'
      await nextTick()
      await vi.advanceTimersByTimeAsync(350)
      expect(scan).toHaveBeenCalledExactlyOnceWith(firstBucket.name, 'source/', undefined, 'needle')

      await fileBrowser.visit(bucket, path)
      finishSearch({
        matches: [{ name: 'source/needle', displayName: 'needle', size: 1, isDirectory: false }],
        files: 1,
        directories: 0,
        isTruncated: false
      })
      await nextTick()
      expect(fileBrowser.searchText.value).toBe('')
      expect(fileBrowser.searchingObjects.value).toBe(false)
      expect(fileBrowser.searchScannedCount.value).toBe(0)
      expect(fileBrowser.filteredObjects.value).toEqual([])
    }
  )
})
