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

describe('directory counts', () => {
  const firstPage = {
    objects: [{ name: 'folder/', displayName: 'folder', size: 0, isDirectory: true }],
    isTruncated: true,
    nextMarker: 'page-1'
  }

  it.each([1, 2, 5])(
    'sums the loaded page and the next %i count pages exactly once',
    async (pages) => {
      const fileBrowser = browser()
      list.mockResolvedValueOnce(firstPage)
      for (let page = 1; page <= pages; page += 1) {
        scan.mockResolvedValueOnce({
          matches: [],
          directories: page % 2,
          files: page,
          nextMarker: `page-${page + 1}`,
          isTruncated: page < pages
        })
      }
      await fileBrowser.visit(firstBucket, 'test/')
      await vi.waitFor(() => expect(fileBrowser.totalCountsLoading.value).toBe(false))
      expect(fileBrowser.pageCounts.value).toEqual({
        directories: 1 + Math.ceil(pages / 2),
        files: (pages * (pages + 1)) / 2
      })
      expect(scan.mock.calls).toEqual(
        Array.from({ length: pages }, (_, index) => [
          firstBucket.name,
          'test/',
          `page-${index + 1}`
        ])
      )
    }
  )

  it('reproduces repeated requests when a truncated page returns the same marker', async () => {
    const fileBrowser = browser()
    list.mockResolvedValueOnce(firstPage)
    const repeating: ObjectScanResult = {
      directories: 1,
      files: 0,
      matches: [],
      nextMarker: firstPage.nextMarker,
      isTruncated: true
    }
    scan.mockResolvedValueOnce(repeating).mockResolvedValueOnce(repeating)
    // Bound the fixture so it witnesses the repeated requests without running forever.
    scan.mockRejectedValueOnce(new Error('fixture stopped repeated listing'))
    await fileBrowser.visit(firstBucket, 'test/')
    await vi.waitFor(() => expect(fileBrowser.totalCountsLoading.value).toBe(false))
    expect(scan.mock.calls).toEqual(Array(3).fill([firstBucket.name, 'test/', 'page-1']))
    expect(fileBrowser.pageCounts.value).toEqual({ directories: 3, files: 0 })
    expect(fileBrowser.totalCountsError.value).toBe('fixture stopped repeated listing')
  })

  it.each([
    { bucket: firstBucket, path: 'elsewhere/' },
    { bucket: secondBucket, path: 'test/' }
  ])('ignores a late count page after visiting $bucket.name/$path', async ({ bucket, path }) => {
    const fileBrowser = browser()
    list.mockResolvedValueOnce(firstPage)
    let finishCount!: (result: ObjectScanResult) => void
    scan.mockReturnValueOnce(new Promise((resolve) => (finishCount = resolve)))
    await fileBrowser.visit(firstBucket, 'test/')
    expect(fileBrowser.totalCountsLoading.value).toBe(true)

    await fileBrowser.visit(bucket, path)
    finishCount({ directories: 10, files: 100, matches: [], nextMarker: 'late', isTruncated: true })
    await nextTick()

    expect(fileBrowser.pageCounts.value).toEqual({ directories: 0, files: 0 })
    expect(fileBrowser.totalCountsLoading.value).toBe(false)
    expect(scan).toHaveBeenCalledExactlyOnceWith(firstBucket.name, 'test/', 'page-1')
  })
})
