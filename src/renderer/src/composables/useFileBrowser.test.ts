import { effectScope, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APP_SETTINGS } from '../../../shared/app-settings'
import type { ObjectScanResult, OssBrowserApi } from '../../../shared/types'
import { useFileBrowser } from './useFileBrowser'

vi.mock('../i18n', () => ({ t: (key: string) => key }))

const firstBucket = { name: 'first-bucket', region: '' }
const secondBucket = { name: 'second-bucket', region: '' }
const list = vi.fn<OssBrowserApi['objects']['list']>()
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

  const paginationError = '服务器返回无效的分页信息，请刷新后重试'
  const invalidPages = [
    { name: 'missing', markers: ['page-1'], invalid: undefined },
    { name: 'repeated', markers: ['page-1'], invalid: 'page-1' },
    { name: 'cyclic', markers: ['page-1', 'page-2'], invalid: 'page-1' }
  ]

  it('stops the first listing if it is truncated without a continuation marker', async () => {
    const fileBrowser = browser()
    list.mockResolvedValueOnce({ ...firstPage, nextMarker: undefined })

    await fileBrowser.visit(firstBucket, 'test/')

    expect(fileBrowser.error.value).toBe(paginationError)
    expect(fileBrowser.objects.value).toEqual([])
    expect(fileBrowser.hasMoreObjects.value).toBe(false)
    expect(fileBrowser.totalCountsLoading.value).toBe(false)
    expect(scan).not.toHaveBeenCalled()
  })

  it.each(invalidPages)(
    'stops counting before consuming a page with a $name marker',
    async ({ markers, invalid }) => {
      const fileBrowser = browser()
      list.mockResolvedValueOnce(firstPage)
      for (const nextMarker of markers.slice(1)) {
        scan.mockResolvedValueOnce({
          directories: 1,
          files: 1,
          matches: [],
          isTruncated: true,
          nextMarker
        })
      }
      scan
        .mockResolvedValueOnce({
          directories: 100,
          files: 100,
          matches: [],
          isTruncated: true,
          nextMarker: invalid
        })
        .mockRejectedValue(new Error('unexpected request after the invalid page'))
      await fileBrowser.visit(firstBucket, 'test/')
      await vi.waitFor(() => expect(fileBrowser.totalCountsLoading.value).toBe(false))

      expect(scan.mock.calls).toEqual(markers.map((marker) => [firstBucket.name, 'test/', marker]))
      expect(fileBrowser.pageCounts.value).toEqual({
        directories: markers.length,
        files: markers.length - 1
      })
      expect(fileBrowser.totalCountsError.value).toBe(paginationError)
    }
  )

  it.each(invalidPages)(
    'keeps previous search results after a $name marker',
    async ({ markers, invalid }) => {
      vi.useFakeTimers()
      const fileBrowser = browser()
      await fileBrowser.visit(firstBucket, 'test/')
      const found = { name: 'test/match', displayName: 'match', size: 1, isDirectory: false }
      for (const [index, nextMarker] of markers.entries()) {
        scan.mockResolvedValueOnce({
          directories: 0,
          files: 1,
          matches: [{ ...found, name: found.name + index }],
          isTruncated: true,
          nextMarker
        })
      }
      scan
        .mockResolvedValueOnce({
          directories: 0,
          files: 1,
          matches: [found],
          isTruncated: true,
          nextMarker: invalid
        })
        .mockRejectedValue(new Error('unexpected request after the invalid page'))
      fileBrowser.searchText.value = 'match'
      await nextTick()
      await vi.advanceTimersByTimeAsync(350)

      expect(scan.mock.calls).toEqual(
        [undefined, ...markers].map((marker) => [firstBucket.name, 'test/', marker, 'match'])
      )
      expect(fileBrowser.filteredObjects.value.map(({ name }) => name)).toEqual(
        markers.map((_, index) => found.name + index)
      )
      expect(fileBrowser.searchScannedCount.value).toBe(markers.length)
      expect(fileBrowser.searchingObjects.value).toBe(false)
      expect(fileBrowser.searchError.value).toBe(paginationError)
    }
  )

  it.each(invalidPages)(
    'preserves loaded objects and selection when a $name marker stops load more',
    async ({ markers, invalid }) => {
      const fileBrowser = browser()
      list.mockResolvedValueOnce(firstPage)
      scan.mockResolvedValueOnce({ directories: 0, files: 0, matches: [], isTruncated: false })
      for (const nextMarker of markers.slice(1)) {
        list.mockResolvedValueOnce({ objects: [], isTruncated: true, nextMarker })
      }
      list.mockResolvedValueOnce({
        objects: [{ name: 'bad.txt', displayName: 'bad.txt', size: 1, isDirectory: false }],
        isTruncated: true,
        nextMarker: invalid
      })

      await fileBrowser.visit(firstBucket, 'test/')
      fileBrowser.toggleSelection(firstPage.objects[0])
      for (let page = 0; page < markers.length; page += 1) await fileBrowser.loadObjects(true)
      expect(fileBrowser.hasMoreObjects.value).toBe(false)
      expect(fileBrowser.error.value).toBe(paginationError)
      expect(fileBrowser.objects.value).toEqual(firstPage.objects)
      expect([...fileBrowser.selectedNames.value]).toEqual(['folder/'])
      await fileBrowser.loadObjects(true)
      expect(list.mock.calls.map((call) => call[2])).toEqual([undefined, ...markers])

      list.mockResolvedValueOnce(firstPage)
      scan.mockResolvedValueOnce({ directories: 0, files: 0, matches: [], isTruncated: false })
      await fileBrowser.loadObjects()
      expect(fileBrowser.hasMoreObjects.value).toBe(true)
      expect(fileBrowser.error.value).toBe('')
    }
  )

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
