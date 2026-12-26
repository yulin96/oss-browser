import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue'
import type {
  AppSettings,
  BucketInfo,
  BucketStorageStat,
  ImageDimensions,
  ObjectInfo,
  ObjectListResult
} from '../../../shared/types'
import { t } from '../i18n'
import { countObjectGroups } from '../../../shared/object-groups'

export interface Favorite {
  bucket: string
  prefix: string
}

export interface HomeLocation {
  bucket?: string
  prefix?: string
}

interface ImageJob {
  item: ObjectInfo
  bucketName: string
  generation: number
}

export type ObjectSortField = 'name' | 'modified' | 'type' | 'size'
export type SortDirection = 'asc' | 'desc'
export type ObjectGroupMode = 'none' | 'day'

const invalidPaginationMessage = '服务器返回无效的分页信息，请刷新后重试'

function readNextObjectMarker(
  page: Pick<ObjectListResult, 'isTruncated' | 'nextMarker'>,
  seen: Set<string>
): string | undefined | null {
  if (!page.isTruncated) return undefined
  const marker = page.nextMarker
  if (!marker || seen.has(marker)) return null
  seen.add(marker)
  return marker
}

export function useFileBrowser(options: {
  settings: AppSettings
  profileId: () => string
  closeModal: () => void
  runBrowserTask: <T>(task: () => Promise<T>) => Promise<T | undefined>
}): {
  buckets: Ref<BucketInfo[]>
  currentBucket: Ref<BucketInfo | null>
  bucketStorageStat: Ref<BucketStorageStat | null>
  bucketStorageStatLoading: Ref<boolean>
  bucketStorageStatError: Ref<string>
  prefix: Ref<string>
  objects: Ref<ObjectInfo[]>
  hasMoreObjects: Ref<boolean>
  selectedNames: Ref<Set<string>>
  searchText: Ref<string>
  searchKeyword: ComputedRef<string>
  searchingObjects: Ref<boolean>
  searchScannedCount: Ref<number>
  searchError: Ref<string>
  totalCountsLoading: Ref<boolean>
  totalCountsError: Ref<string>
  bucketSearchText: Ref<string>
  viewMode: Ref<'list' | 'grid'>
  sortField: Ref<ObjectSortField>
  sortDirection: Ref<SortDirection>
  groupMode: Ref<ObjectGroupMode>
  addressInput: Ref<string>
  navigationHistory: Ref<string[]>
  navigationIndex: Ref<number>
  favorites: Ref<Favorite[]>
  homeLocation: Ref<HomeLocation | null>
  thumbnailUrls: Record<string, string>
  imageDimensions: Record<string, ImageDimensions>
  failedThumbnailNames: Ref<Set<string>>
  loading: Ref<boolean>
  error: Ref<string>
  selectedObjects: ComputedRef<ObjectInfo[]>
  filteredObjects: ComputedRef<ObjectInfo[]>
  filteredBuckets: ComputedRef<BucketInfo[]>
  pageCounts: ComputedRef<{ directories: number; files: number }>
  objectGroupCounts: ComputedRef<Record<string, number> | null>
  reset: () => void
  loadAccountPreferences: () => void
  openInitialLocation: (availableBuckets: BucketInfo[], presetPath: string) => Promise<void>
  refreshBuckets: () => Promise<void>
  loadBucketStorageStat: () => Promise<void>
  openBucket: (bucket: BucketInfo) => Promise<void>
  visit: (bucket: BucketInfo, path: string, record?: boolean) => Promise<void>
  goToAddress: (record?: boolean) => Promise<void>
  goBack: () => Promise<void>
  goForward: () => Promise<void>
  goUp: () => Promise<void>
  goBucketHome: () => void
  goHome: () => Promise<void>
  toggleFavorite: () => void
  isCurrentFavorite: () => boolean
  openFavorite: (favorite: Favorite) => Promise<void>
  removeFavorite: (favorite: Favorite) => void
  setCurrentAsHome: () => void
  isCurrentHome: () => boolean
  loadObjects: (append?: boolean) => Promise<void>
  requestImageAssets: (item: ObjectInfo) => void
  markThumbnailFailed: (name: string) => void
  setViewMode: (mode: 'list' | 'grid') => void
  setSortField: (field: ObjectSortField) => void
  setSortDirection: (direction: SortDirection) => void
  setGroupMode: (mode: ObjectGroupMode) => void
  enterDirectory: (item: ObjectInfo) => Promise<void>
  toggleSelection: (item: ObjectInfo) => void
  toggleAll: () => void
} {
  const buckets = ref<BucketInfo[]>([])
  const currentBucket = ref<BucketInfo | null>(null)
  const bucketStorageStat = ref<BucketStorageStat | null>(null)
  const bucketStorageStatLoading = ref(false)
  const bucketStorageStatError = ref('')
  const prefix = ref('')
  const objects = ref<ObjectInfo[]>([])
  const nextMarker = ref<string>()
  const listMarkers = new Set<string>()
  const hasMoreObjects = ref(false)
  const selectedNames = ref(new Set<string>())
  const searchText = ref('')
  const searchObjects = ref<ObjectInfo[]>([])
  const searchingObjects = ref(false)
  const searchScannedCount = ref(0)
  const searchError = ref('')
  const totalObjectCounts = ref({ directories: 0, files: 0 })
  const groupCounts = ref<Record<string, number> | null>(null)
  const totalCountsLoading = ref(false)
  const totalCountsError = ref('')
  const bucketSearchText = ref('')
  const viewMode = ref<'list' | 'grid'>(
    localStorage.getItem('oss-browser-view-mode') === 'grid' ? 'grid' : 'list'
  )
  const sortField = ref<ObjectSortField>('name')
  const sortDirection = ref<SortDirection>('asc')
  const groupMode = ref<ObjectGroupMode>('none')
  const addressInput = ref('')
  const navigationHistory = ref<string[]>([])
  const navigationIndex = ref(-1)
  const favorites = ref<Favorite[]>([])
  const homeLocation = ref<HomeLocation | null>(null)
  const thumbnailUrls = reactive<Record<string, string>>({})
  const imageDimensions = reactive<Record<string, ImageDimensions>>({})
  const failedThumbnailNames = ref(new Set<string>())
  const failedImageDimensionNames = new Set<string>()
  const loading = ref(false)
  const error = ref('')
  const imageQueue: ImageJob[] = []
  const pendingImageGenerations = new Map<string, number>()
  let activeImageJobs = 0
  let loadGeneration = 0
  let countGeneration = 0
  let searchGeneration = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let imageGeneration = 0
  let bucketGeneration = 0
  let bucketStorageStatGeneration = 0

  const searchKeyword = computed(() => searchText.value.trim().toLowerCase())
  const displayedObjects = computed(() =>
    searchKeyword.value ? searchObjects.value : objects.value
  )
  const selectedObjects = computed(() =>
    displayedObjects.value.filter((item) => selectedNames.value.has(item.name))
  )
  const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const filteredObjects = computed(() => {
    const direction = sortDirection.value === 'asc' ? 1 : -1

    return displayedObjects.value.toSorted((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1

      let result = 0
      if (sortField.value === 'name') {
        result = nameCollator.compare(left.displayName, right.displayName)
      } else if (sortField.value === 'modified') {
        result =
          (left.lastModified ? new Date(left.lastModified).getTime() : 0) -
          (right.lastModified ? new Date(right.lastModified).getTime() : 0)
      } else if (sortField.value === 'type') {
        const leftType = left.displayName.includes('.')
          ? left.displayName.slice(left.displayName.lastIndexOf('.') + 1)
          : ''
        const rightType = right.displayName.includes('.')
          ? right.displayName.slice(right.displayName.lastIndexOf('.') + 1)
          : ''
        result = nameCollator.compare(leftType, rightType)
      } else {
        result = left.size - right.size
      }

      return (result || nameCollator.compare(left.displayName, right.displayName)) * direction
    })
  })
  const filteredBuckets = computed(() => {
    const keyword = bucketSearchText.value.trim().toLowerCase()
    return keyword
      ? buckets.value.filter((bucket) => bucket.name.toLowerCase().includes(keyword))
      : buckets.value
  })
  const pageCounts = computed(() => totalObjectCounts.value)
  const objectGroupCounts = computed(() =>
    totalCountsLoading.value || totalCountsError.value ? null : groupCounts.value
  )

  function homeStorageKey(): string {
    return `oss-browser-home:${options.profileId()}`
  }

  function favoriteStorageKey(): string {
    return `oss-browser-favorites:${options.profileId()}`
  }

  function sortStorageKey(): string {
    return `oss-browser-sort:${options.profileId()}`
  }

  function loadAccountPreferences(): void {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(favoriteStorageKey()) || '[]')
      favorites.value = Array.isArray(stored)
        ? stored.filter(
            (item) => item && typeof item.bucket === 'string' && typeof item.prefix === 'string'
          )
        : []
    } catch {
      favorites.value = []
      localStorage.removeItem(favoriteStorageKey())
    }
    try {
      const raw = localStorage.getItem(homeStorageKey())
      const home = raw ? JSON.parse(raw) : null
      homeLocation.value =
        home &&
        typeof home.bucket === 'string' &&
        (home.prefix === undefined || typeof home.prefix === 'string')
          ? home
          : null
    } catch {
      homeLocation.value = null
      localStorage.removeItem(homeStorageKey())
    }
    try {
      const preference = JSON.parse(localStorage.getItem(sortStorageKey()) || '{}') as {
        field?: ObjectSortField
        direction?: SortDirection
        groupMode?: ObjectGroupMode
      }
      sortField.value =
        preference.field === 'modified' ||
        preference.field === 'type' ||
        preference.field === 'size'
          ? preference.field
          : 'name'
      sortDirection.value = preference.direction === 'desc' ? 'desc' : 'asc'
      groupMode.value = preference.groupMode === 'day' ? 'day' : 'none'
    } catch {
      sortField.value = 'name'
      sortDirection.value = 'asc'
      groupMode.value = 'none'
      localStorage.removeItem(sortStorageKey())
    }
  }

  function reset(): void {
    loadGeneration += 1
    imageGeneration += 1
    bucketGeneration += 1
    bucketStorageStatGeneration += 1
    countGeneration += 1
    searchGeneration += 1
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = undefined
    loading.value = false
    error.value = ''
    buckets.value = []
    currentBucket.value = null
    bucketStorageStat.value = null
    bucketStorageStatLoading.value = false
    bucketStorageStatError.value = ''
    prefix.value = ''
    objects.value = []
    nextMarker.value = undefined
    listMarkers.clear()
    hasMoreObjects.value = false
    selectedNames.value = new Set()
    searchText.value = ''
    searchObjects.value = []
    searchingObjects.value = false
    searchScannedCount.value = 0
    searchError.value = ''
    totalObjectCounts.value = { directories: 0, files: 0 }
    groupCounts.value = null
    totalCountsLoading.value = false
    totalCountsError.value = ''
    bucketSearchText.value = ''
    sortField.value = 'name'
    sortDirection.value = 'asc'
    groupMode.value = 'none'
    addressInput.value = ''
    navigationHistory.value = []
    navigationIndex.value = -1
    favorites.value = []
    homeLocation.value = null
    for (const name of Object.keys(thumbnailUrls)) delete thumbnailUrls[name]
    for (const name of Object.keys(imageDimensions)) delete imageDimensions[name]
    failedThumbnailNames.value = new Set()
    failedImageDimensionNames.clear()
    imageQueue.length = 0
    pendingImageGenerations.clear()
  }

  async function openInitialLocation(
    availableBuckets: BucketInfo[],
    presetPath: string
  ): Promise<void> {
    const configuredMatch = /^oss:\/\/([^/]+)\/?(.*)$/.exec(presetPath || '')
    const home =
      homeLocation.value ||
      (configuredMatch ? { bucket: configuredMatch[1], prefix: configuredMatch[2] } : null)
    if (!home?.bucket) return
    const bucket = availableBuckets.find((item) => item.name === home.bucket)
    if (!bucket) return
    let homePrefix = home.prefix || ''
    if (homePrefix && !homePrefix.endsWith('/')) homePrefix += '/'
    await visit(bucket, homePrefix)
  }

  async function refreshBuckets(): Promise<void> {
    const generation = ++bucketGeneration
    const result = await options.runBrowserTask(() => window.ossBrowser.buckets.list())
    if (result && generation === bucketGeneration) buckets.value = result
  }

  async function loadBucketStorageStat(): Promise<void> {
    if (!currentBucket.value) return
    const generation = ++bucketStorageStatGeneration
    const bucketName = currentBucket.value.name
    bucketStorageStatLoading.value = true
    bucketStorageStatError.value = ''
    try {
      const result = await window.ossBrowser.buckets.getStorageStat(bucketName)
      if (generation !== bucketStorageStatGeneration || currentBucket.value?.name !== bucketName)
        return
      bucketStorageStat.value = result
    } catch (reason) {
      if (generation !== bucketStorageStatGeneration || currentBucket.value?.name !== bucketName)
        return
      console.error('[bucket-stat] Failed to load bucket storage statistics', {
        bucket: bucketName,
        reason
      })
      bucketStorageStat.value = null
      bucketStorageStatError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (generation === bucketStorageStatGeneration) bucketStorageStatLoading.value = false
    }
  }

  async function visit(bucket: BucketInfo, path: string, record = true): Promise<void> {
    const bucketChanged = currentBucket.value?.name !== bucket.name
    if (bucketChanged || prefix.value !== path) searchText.value = ''
    currentBucket.value = bucket
    if (bucketChanged) {
      bucketStorageStat.value = null
      void loadBucketStorageStat()
    }
    prefix.value = path
    addressInput.value = `oss://${bucket.name}/${path}`
    if (record && navigationHistory.value[navigationIndex.value] !== addressInput.value) {
      navigationHistory.value = navigationHistory.value.slice(0, navigationIndex.value + 1)
      navigationHistory.value.push(addressInput.value)
      navigationIndex.value = navigationHistory.value.length - 1
    }
    await loadObjects()
  }

  async function goToAddress(record = true): Promise<void> {
    const match = /^oss:\/\/([^/]+)\/?(.*)$/.exec(addressInput.value.trim())
    if (!match) {
      error.value = t('请输入正确的 OSS 路径，例如 oss://bucket/path/')
      return
    }
    const bucket = buckets.value.find((item) => item.name === match[1])
    if (!bucket) {
      error.value = t('未找到 Bucket：{name}', { name: match[1] })
      return
    }
    const path = match[2] && !match[2].endsWith('/') ? `${match[2]}/` : match[2]
    await visit(bucket, path, record)
  }

  async function goBack(): Promise<void> {
    if (navigationIndex.value <= 0) return
    navigationIndex.value -= 1
    addressInput.value = navigationHistory.value[navigationIndex.value]
    await goToAddress(false)
  }

  async function goForward(): Promise<void> {
    if (navigationIndex.value >= navigationHistory.value.length - 1) return
    navigationIndex.value += 1
    addressInput.value = navigationHistory.value[navigationIndex.value]
    await goToAddress(false)
  }

  function goBucketHome(): void {
    loadGeneration += 1
    countGeneration += 1
    searchGeneration += 1
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = undefined
    bucketStorageStatGeneration += 1
    imageGeneration += 1
    imageQueue.length = 0
    pendingImageGenerations.clear()
    nextMarker.value = undefined
    listMarkers.clear()
    hasMoreObjects.value = false
    error.value = ''
    loading.value = false
    currentBucket.value = null
    bucketStorageStat.value = null
    bucketStorageStatLoading.value = false
    bucketStorageStatError.value = ''
    prefix.value = ''
    objects.value = []
    selectedNames.value = new Set()
    searchText.value = ''
    searchObjects.value = []
    searchingObjects.value = false
    searchScannedCount.value = 0
    searchError.value = ''
    totalObjectCounts.value = { directories: 0, files: 0 }
    groupCounts.value = null
    totalCountsLoading.value = false
    totalCountsError.value = ''
    addressInput.value = ''
  }

  async function goUp(): Promise<void> {
    if (!currentBucket.value) return
    if (!prefix.value) return goBucketHome()
    const parentEnd = prefix.value.replace(/\/$/, '').lastIndexOf('/') + 1
    await visit(currentBucket.value, prefix.value.slice(0, parentEnd))
  }

  async function goHome(): Promise<void> {
    const home = homeLocation.value
    const bucket = home?.bucket
      ? buckets.value.find((item) => item.name === home.bucket)
      : undefined
    if (bucket) return visit(bucket, home?.prefix || '')
    goBucketHome()
  }

  function toggleFavorite(): void {
    if (!currentBucket.value) return
    const index = favorites.value.findIndex(
      (item) => item.bucket === currentBucket.value!.name && item.prefix === prefix.value
    )
    if (index === -1)
      favorites.value.push({ bucket: currentBucket.value.name, prefix: prefix.value })
    else favorites.value.splice(index, 1)
    localStorage.setItem(favoriteStorageKey(), JSON.stringify(favorites.value))
  }

  function isCurrentFavorite(): boolean {
    return Boolean(
      currentBucket.value &&
      favorites.value.some(
        (item) => item.bucket === currentBucket.value!.name && item.prefix === prefix.value
      )
    )
  }

  async function openFavorite(favorite: Favorite): Promise<void> {
    const bucket = buckets.value.find((item) => item.name === favorite.bucket)
    if (!bucket) return
    options.closeModal()
    await visit(bucket, favorite.prefix)
  }

  function removeFavorite(favorite: Favorite): void {
    favorites.value = favorites.value.filter(
      (item) => item.bucket !== favorite.bucket || item.prefix !== favorite.prefix
    )
    localStorage.setItem(favoriteStorageKey(), JSON.stringify(favorites.value))
  }

  function setCurrentAsHome(): void {
    if (!currentBucket.value) return
    if (isCurrentHome()) {
      homeLocation.value = null
      localStorage.removeItem(homeStorageKey())
      return
    }
    homeLocation.value = { bucket: currentBucket.value.name, prefix: prefix.value }
    localStorage.setItem(homeStorageKey(), JSON.stringify(homeLocation.value))
  }

  function isCurrentHome(): boolean {
    return Boolean(
      currentBucket.value &&
      homeLocation.value?.bucket === currentBucket.value.name &&
      (homeLocation.value.prefix || '') === prefix.value
    )
  }

  function isCurrentLocation(bucketName: string, requestedPrefix: string): boolean {
    return currentBucket.value?.name === bucketName && prefix.value === requestedPrefix
  }

  async function continueCountingObjects(
    bucketName: string,
    requestedPrefix: string,
    marker: string,
    generation: number
  ): Promise<void> {
    const seen = new Set([marker])
    try {
      let nextMarker: string | undefined = marker
      while (nextMarker) {
        const result = await window.ossBrowser.objects.scan(bucketName, requestedPrefix, nextMarker)
        if (generation !== countGeneration || !isCurrentLocation(bucketName, requestedPrefix))
          return
        const following = readNextObjectMarker(result, seen)
        if (following === null) throw new Error(t(invalidPaginationMessage))
        totalObjectCounts.value = {
          directories: totalObjectCounts.value.directories + result.directories,
          files: totalObjectCounts.value.files + result.files
        }
        if (groupCounts.value && result.groupCounts) {
          for (const [key, count] of Object.entries(result.groupCounts)) {
            groupCounts.value[key] = (groupCounts.value[key] || 0) + count
          }
        } else {
          groupCounts.value = null
        }
        nextMarker = following
      }
    } catch (reason) {
      if (generation !== countGeneration || !isCurrentLocation(bucketName, requestedPrefix)) return
      totalCountsError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (generation === countGeneration && isCurrentLocation(bucketName, requestedPrefix))
        totalCountsLoading.value = false
    }
  }

  function startCountingObjects(
    bucketName: string,
    requestedPrefix: string,
    firstPage: ObjectInfo[],
    marker: string | undefined
  ): void {
    const generation = ++countGeneration
    const counts = countObjectGroups(firstPage)
    const directories = counts.directories || 0
    groupCounts.value = counts
    totalObjectCounts.value = { directories, files: firstPage.length - directories }
    totalCountsError.value = ''
    totalCountsLoading.value = Boolean(marker)
    if (marker) void continueCountingObjects(bucketName, requestedPrefix, marker, generation)
  }

  async function searchAllObjects(
    bucketName: string,
    requestedPrefix: string,
    keyword: string,
    generation: number
  ): Promise<void> {
    searchingObjects.value = true
    const seen = new Set<string>()
    try {
      let marker: string | undefined
      do {
        const result = await window.ossBrowser.objects.scan(
          bucketName,
          requestedPrefix,
          marker,
          keyword
        )
        if (generation !== searchGeneration || !isCurrentLocation(bucketName, requestedPrefix))
          return
        const following = readNextObjectMarker(result, seen)
        if (following === null) throw new Error(t(invalidPaginationMessage))
        if (result.matches.length) searchObjects.value.push(...result.matches)
        searchScannedCount.value += result.directories + result.files
        marker = following
      } while (marker)
    } catch (reason) {
      if (generation !== searchGeneration || !isCurrentLocation(bucketName, requestedPrefix)) return
      searchError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (generation === searchGeneration && isCurrentLocation(bucketName, requestedPrefix))
        searchingObjects.value = false
    }
  }

  function resetObjectSearchState(): number {
    const generation = ++searchGeneration
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = undefined
    searchObjects.value = []
    searchScannedCount.value = 0
    searchError.value = ''
    searchingObjects.value = false
    selectedNames.value = new Set()
    return generation
  }

  function queueObjectSearch(delay = 350): void {
    const generation = resetObjectSearchState()
    const keyword = searchKeyword.value
    const bucketName = currentBucket.value?.name
    const requestedPrefix = prefix.value
    if (!keyword || !bucketName) return
    searchingObjects.value = true
    searchTimer = setTimeout(() => {
      searchTimer = undefined
      void searchAllObjects(bucketName, requestedPrefix, keyword, generation)
    }, delay)
  }

  watch(searchKeyword, () => queueObjectSearch())

  async function loadObjects(append = false): Promise<void> {
    if (!currentBucket.value || (append && (loading.value || !nextMarker.value))) return
    const generation = ++loadGeneration
    const bucketName = currentBucket.value.name
    const requestedPrefix = prefix.value
    const marker = append ? nextMarker.value : undefined
    if (!append) {
      countGeneration += 1
      totalObjectCounts.value = { directories: 0, files: 0 }
      groupCounts.value = null
      totalCountsLoading.value = false
      totalCountsError.value = ''
      resetObjectSearchState()
      imageGeneration += 1
      objects.value = []
      nextMarker.value = undefined
      listMarkers.clear()
      hasMoreObjects.value = false
      selectedNames.value = new Set()
      Object.keys(thumbnailUrls).forEach((key) => delete thumbnailUrls[key])
      Object.keys(imageDimensions).forEach((key) => delete imageDimensions[key])
      failedThumbnailNames.value = new Set()
      failedImageDimensionNames.clear()
      imageQueue.length = 0
      pendingImageGenerations.clear()
    }
    loading.value = true
    error.value = ''
    let result
    try {
      result = await window.ossBrowser.objects.list(bucketName, requestedPrefix, marker)
    } catch (reason) {
      if (generation === loadGeneration) {
        error.value = reason instanceof Error ? reason.message : String(reason)
      }
      return
    } finally {
      if (generation === loadGeneration) loading.value = false
    }
    if (
      generation !== loadGeneration ||
      currentBucket.value?.name !== bucketName ||
      prefix.value !== requestedPrefix
    )
      return
    const following = readNextObjectMarker(result, listMarkers)
    if (following === null) {
      nextMarker.value = undefined
      hasMoreObjects.value = false
      error.value = t(invalidPaginationMessage)
      return
    }
    if (append) objects.value.push(...result.objects)
    else objects.value = result.objects
    nextMarker.value = following
    hasMoreObjects.value = Boolean(following)
    if (!append) {
      startCountingObjects(bucketName, requestedPrefix, result.objects, following)
      if (searchKeyword.value) queueObjectSearch(0)
    }
  }

  function getPendingImageAssets(item: ObjectInfo): { preview: boolean; dimensions: boolean } {
    const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(item.name)
    const isVideo = /\.(mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(item.name)
    return {
      preview:
        options.settings.showImagePreview &&
        (isImage || isVideo) &&
        !thumbnailUrls[item.name] &&
        !failedThumbnailNames.value.has(item.name),
      dimensions:
        options.settings.showImageResolution &&
        isImage &&
        !imageDimensions[item.name] &&
        !failedImageDimensionNames.has(item.name)
    }
  }

  function isCurrentImageJob(job: ImageJob): boolean {
    return job.generation === imageGeneration && currentBucket.value?.name === job.bucketName
  }

  function requestImageAssets(item: ObjectInfo): void {
    if (
      item.isDirectory ||
      !/\.(png|jpe?g|gif|webp|bmp|mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(item.name) ||
      !currentBucket.value ||
      pendingImageGenerations.get(item.name) === imageGeneration
    )
      return
    const pending = getPendingImageAssets(item)
    if (!pending.preview && !pending.dimensions) return

    const generation = imageGeneration
    pendingImageGenerations.set(item.name, generation)
    imageQueue.push({ item, bucketName: currentBucket.value.name, generation })
    runImageQueue()
  }

  function runImageQueue(): void {
    while (activeImageJobs < 8 && imageQueue.length) {
      const job = imageQueue.shift()!
      activeImageJobs += 1
      const tasks: Array<Promise<void>> = []
      const pending = getPendingImageAssets(job.item)
      if (pending.preview) {
        const process = /\.(mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(job.item.name)
          ? 'video/snapshot,t_0,f_jpg,w_320,h_0,m_fast,ar_auto'
          : 'image/resize,m_lfit,w_320,h_200/quality,q_80'
        tasks.push(
          window.ossBrowser.objects
            .signedUrl(job.bucketName, job.item.name, 3600, process)
            .then((url) => {
              if (!isCurrentImageJob(job)) return
              thumbnailUrls[job.item.name] = url
              failedThumbnailNames.value.delete(job.item.name)
            })
            .catch((reason) => {
              if (!isCurrentImageJob(job)) return
              console.error('[thumbnails] Failed to generate thumbnail URL', {
                bucket: job.bucketName,
                object: job.item.name,
                reason
              })
              failedThumbnailNames.value.add(job.item.name)
            })
        )
      }
      if (pending.dimensions) {
        tasks.push(
          window.ossBrowser.objects
            .imageDimensions(job.bucketName, job.item.name)
            .then((dimensions) => {
              if (!isCurrentImageJob(job)) return
              imageDimensions[job.item.name] = dimensions
              failedImageDimensionNames.delete(job.item.name)
            })
            .catch((reason) => {
              if (!isCurrentImageJob(job)) return
              console.warn('[image-info] Failed to get image dimensions', {
                bucket: job.bucketName,
                object: job.item.name,
                reason
              })
              failedImageDimensionNames.add(job.item.name)
            })
        )
      }
      void Promise.all(tasks).finally(() => {
        if (pendingImageGenerations.get(job.item.name) === job.generation)
          pendingImageGenerations.delete(job.item.name)
        activeImageJobs -= 1
        if (isCurrentImageJob(job)) requestImageAssets(job.item)
        runImageQueue()
      })
    }
  }

  function toggleSelection(item: ObjectInfo): void {
    const next = new Set(selectedNames.value)
    if (next.has(item.name)) next.delete(item.name)
    else next.add(item.name)
    selectedNames.value = next
  }

  return {
    buckets,
    currentBucket,
    bucketStorageStat,
    bucketStorageStatLoading,
    bucketStorageStatError,
    prefix,
    objects,
    hasMoreObjects,
    selectedNames,
    searchText,
    searchKeyword,
    searchingObjects,
    searchScannedCount,
    searchError,
    totalCountsLoading,
    totalCountsError,
    bucketSearchText,
    viewMode,
    sortField,
    sortDirection,
    groupMode,
    addressInput,
    navigationHistory,
    navigationIndex,
    favorites,
    homeLocation,
    thumbnailUrls,
    imageDimensions,
    failedThumbnailNames,
    loading,
    error,
    selectedObjects,
    filteredObjects,
    filteredBuckets,
    pageCounts,
    objectGroupCounts,
    reset,
    loadAccountPreferences,
    openInitialLocation,
    refreshBuckets,
    loadBucketStorageStat,
    openBucket: (bucket) => visit(bucket, ''),
    visit,
    goToAddress,
    goBack,
    goForward,
    goUp,
    goBucketHome,
    goHome,
    toggleFavorite,
    isCurrentFavorite,
    openFavorite,
    removeFavorite,
    setCurrentAsHome,
    isCurrentHome,
    loadObjects,
    requestImageAssets,
    markThumbnailFailed: (name) => failedThumbnailNames.value.add(name),
    setViewMode: (mode) => {
      viewMode.value = mode
      localStorage.setItem('oss-browser-view-mode', mode)
    },
    setSortField: (field) => {
      sortField.value = field
      localStorage.setItem(
        sortStorageKey(),
        JSON.stringify({ field, direction: sortDirection.value, groupMode: groupMode.value })
      )
    },
    setSortDirection: (direction) => {
      sortDirection.value = direction
      localStorage.setItem(
        sortStorageKey(),
        JSON.stringify({ field: sortField.value, direction, groupMode: groupMode.value })
      )
    },
    setGroupMode: (mode) => {
      groupMode.value = mode
      localStorage.setItem(
        sortStorageKey(),
        JSON.stringify({
          field: sortField.value,
          direction: sortDirection.value,
          groupMode: mode
        })
      )
    },
    enterDirectory: (item) => visit(currentBucket.value!, item.name),
    toggleSelection,
    toggleAll: () => {
      selectedNames.value =
        selectedNames.value.size === filteredObjects.value.length
          ? new Set()
          : new Set(filteredObjects.value.map((item) => item.name))
    }
  }
}
