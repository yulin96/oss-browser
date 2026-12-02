import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson2,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileType2,
  FileVideo,
  Folder,
  Presentation
} from '@lucide/vue'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type Directive
} from 'vue'
import type {
  AuthConfig,
  BucketInfo,
  CacheRefreshQuota,
  CacheRefreshTask,
  CacheRefreshType,
  CdnCredentials,
  CdnDomainInfo,
  FloatingUploadRequest,
  FloatingUploadState,
  FloatingUploadTarget,
  ObjectInfo,
  ObjectHeaderChanges,
  ObjectPreviewDescriptor,
  SavedProfile,
  SavedProfileSummary
} from '../../../shared/types'
import { resolveObjectPreview } from '../../../shared/object-preview'
import type { ObjectAction } from '../components/ObjectActionMenu.vue'
import { useAppSettings } from './useAppSettings'
import { useBucketOperations } from './useBucketOperations'
import { useCloudOperations } from './useCloudOperations'
import { useAppUpdates } from './useAppUpdates'
import { useAsyncTask } from './useAsyncTask'
import { useConfirmation } from './useConfirmation'
import { useFileBrowser } from './useFileBrowser'
import { useTransfers } from './useTransfers'
import { useUploadConflict } from './useUploadConflict'
import { setLocale, t, type AppLocale } from '../i18n'

export type ModalName =
  | 'create-bucket'
  | 'create-folder'
  | 'bucket-acl'
  | 'rename'
  | 'paste-copy'
  | 'move'
  | 'acl'
  | 'headers'
  | 'share'
  | 'preview'
  | 'multipart'
  | 'symlink'
  | 'restore'
  | 'details'
  | 'ram-users'
  | 'ram-user'
  | 'ram-keys'
  | 'favorites'
  | 'profiles'
  | 'cdn-credentials'
  | 'cache'
  | 'settings'
  | 'release-notes'
  | null

export interface CopyBuffer {
  bucket: string
  prefix: string
  items: ObjectInfo[]
}

// The inferred return type is the renderer's typed controller contract.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function useAppController() {
  interface SessionState {
    profileId: string
  }

  const objectIconRules = [
    { pattern: /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic)$/i, icon: FileImage, kind: 'image' },
    { pattern: /\.(mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i, icon: FileVideo, kind: 'video' },
    { pattern: /\.(mp3|wav|flac|aac|ogg|m4a|wma|aiff)$/i, icon: FileAudio, kind: 'audio' },
    { pattern: /\.(ttf|otf|woff2?|eot)$/i, icon: FileType2, kind: 'font' },
    {
      pattern:
        /\.(html?|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|vue|svelte|c|h|cc|cpp|cxx|hh|hpp|hxx|cs|java|go|rs|py|php|rb|swift|kts?)$/i,
      icon: FileCode2,
      kind: 'code'
    },
    { pattern: /\.(json|json5|ya?ml|xml|toml)$/i, icon: FileJson2, kind: 'data' },
    { pattern: /\.(md|mdx|txt|rtf|log|ini|conf)$/i, icon: FileText, kind: 'text' },
    { pattern: /\.(csv|tsv|xls|xlsx|numbers)$/i, icon: FileSpreadsheet, kind: 'sheet' },
    { pattern: /\.(ppt|pptx|key)$/i, icon: Presentation, kind: 'presentation' },
    { pattern: /\.(zip|rar|7z|tar|gz|bz2|xz|dmg|iso)$/i, icon: FileArchive, kind: 'archive' },
    { pattern: /\.(sh|bash|zsh|fish|bat|cmd|ps1)$/i, icon: FileTerminal, kind: 'terminal' },
    { pattern: /\.pdf$/i, icon: FileText, kind: 'pdf' }
  ]

  const imageProcessOptions = [
    { id: 'auto-orient', label: '自动方向', process: 'auto-orient,1' },
    { id: 'resize-50', label: '缩放 50%', process: 'resize,p_50' },
    { id: 'crop-300', label: '自定义裁剪 300 * 300', process: 'crop,w_300,h_300' },
    { id: 'rotate-90', label: '旋转 90°', process: 'rotate,90' },
    { id: 'quality-80', label: '质量 80%', process: 'quality,q_80' },
    { id: 'format-webp', label: '转 WebP', process: 'format,webp' }
  ]

  const videoProcessOptions = [{ id: 'snapshot', label: '截取首帧', process: 'snapshot,t_0,f_jpg' }]

  function getObjectVisual(item: ObjectInfo): { icon: typeof File; kind: string } {
    if (item.isDirectory) return { icon: Folder, kind: 'folder' }
    const match = objectIconRules.find((rule) => rule.pattern.test(item.name))
    return match || { icon: File, kind: 'file' }
  }

  const loggedIn = ref(false)
  const initializing = ref(true)
  let accountGeneration = 0
  const directError = ref('')
  const toastMessage = ref('')
  const modal = ref<ModalName>(null)
  const showProfilesModal = ref(false)
  const selectedLoginProfileId = ref<string | null>(null)
  const showUploadActions = ref(false)
  const contextMenu = reactive({ visible: false, x: 0, y: 0 })
  const emptyContextMenu = reactive({ visible: false, x: 0, y: 0 })
  const bucketMenu = reactive({ visible: false, x: 0, y: 0 })
  const dragActive = ref(false)
  const floatingUploadState = ref<FloatingUploadState>({
    locale: 'zh-CN',
    visible: false,
    expanded: false,
    dockSide: 'right',
    status: 'idle',
    progress: 0,
    completed: 0,
    total: 0
  })
  const previewUrl = ref('')
  const previewText = ref('')
  const objectPreview = shallowRef<ObjectPreviewDescriptor | null>(null)
  const previewLoading = ref(false)
  const previewError = ref('')
  const previewCanRetry = ref(true)
  const previewSaving = ref(false)
  const previewSaved = ref(false)
  const previewSaveError = ref('')
  const shareNeedsExpiry = ref(true)
  const sharePreparing = ref(false)
  const shareGenerating = ref(false)
  const shareTarget = shallowRef<{ bucket: string; names: string[] }>()
  const shareCount = computed(() => shareTarget.value?.names.length || 0)
  const shareCopied = ref(false)
  const savedProfiles = ref<SavedProfileSummary[]>([])
  const copyBuffer = shallowRef<CopyBuffer | null>(null)
  const domainOptions = ref<string[]>([])
  const selectedDomain = ref('')
  const cdnDomains = ref<CdnDomainInfo[]>([])
  const selectedCdnDomain = ref('')
  const cachePanel = ref<'refresh' | 'history'>('refresh')
  const cacheRefreshTasks = ref<CacheRefreshTask[]>([])
  const cacheTasksLoading = ref(false)
  const cacheRefreshQuota = ref<CacheRefreshQuota | null>(null)
  const cacheQuotaLoading = ref(false)
  const cacheQuotaError = ref('')
  const cdnCredentialTargetId = ref<string | null>(null)

  const {
    confirmation,
    confirmationOpen,
    requestConfirmation,
    closeConfirmation,
    confirmPendingAction,
    finishConfirmationClose,
    resetConfirmation
  } = useConfirmation()
  const {
    uploadConflictOpen,
    currentUploadConflict,
    uploadConflictIndex,
    uploadConflictTotal,
    rememberUploadConflictChoice,
    resolveUploadConflicts,
    replaceUploadConflict,
    replaceAllUploadConflicts,
    skipUploadConflict,
    skipAllUploadConflicts,
    cancelUploadConflicts
  } = useUploadConflict()
  const {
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
  } = useTransfers(requestConfirmation, () => loggedIn.value && !authTask.pending.value)

  const auth = reactive<AuthConfig>({
    alias: '',
    endpoint: 'oss-cn-hangzhou.aliyuncs.com',
    endpointMode: 'public',
    accessKeyId: '',
    accessKeySecret: '',
    stsToken: '',
    secure: true,
    remember: true,
    presetPath: ''
  })
  const cdnCredentialForm = reactive<CdnCredentials>({
    accessKeyId: '',
    accessKeySecret: ''
  })
  const authTask = useAsyncTask(clearAsyncErrors)
  const browserTask = useAsyncTask(clearAsyncErrors)
  const operationTask = useAsyncTask(clearAsyncErrors)
  const createFolderTask = useAsyncTask()
  const cloudTask = useAsyncTask(clearAsyncErrors)
  const settingsTask = useAsyncTask(clearAsyncErrors)
  const anyPending = computed(
    () =>
      authTask.pending.value ||
      browserTask.pending.value ||
      operationTask.pending.value ||
      cloudTask.pending.value ||
      settingsTask.pending.value ||
      fileBrowser.loading.value
  )
  const errorMessage = computed({
    get: () =>
      directError.value ||
      fileBrowser.error.value ||
      authTask.error.value ||
      browserTask.error.value ||
      operationTask.error.value ||
      cloudTask.error.value ||
      settingsTask.error.value,
    set: (value: string) => {
      directError.value = value
      if (!value) {
        fileBrowser.error.value = ''
        authTask.clearError()
        browserTask.clearError()
        operationTask.clearError()
        cloudTask.clearError()
        settingsTask.clearError()
      }
    }
  })
  const run = operationTask.run

  function clearAsyncErrors(): void {
    directError.value = ''
    fileBrowser.error.value = ''
    authTask.clearError()
    browserTask.clearError()
    operationTask.clearError()
    cloudTask.clearError()
    settingsTask.clearError()
  }
  const OSS_REGIONS = [
    { id: 'oss-cn-hangzhou', label: '华东 1 (杭州)' },
    { id: 'oss-cn-shanghai', label: '华东 2 (上海)' },
    { id: 'oss-cn-nanjing', label: '华东 5 (南京)' },
    { id: 'oss-cn-fuzhou', label: '华东 6 (福州)' },
    { id: 'oss-cn-qingdao', label: '华北 1 (青岛)' },
    { id: 'oss-cn-beijing', label: '华北 2 (北京)' },
    { id: 'oss-cn-zhangjiakou', label: '华北 3 (张家口)' },
    { id: 'oss-cn-huhehaote', label: '华北 5 (呼和浩特)' },
    { id: 'oss-cn-wulanchabu', label: '华北 6 (乌兰察布)' },
    { id: 'oss-cn-shenzhen', label: '华南 1 (深圳)' },
    { id: 'oss-cn-heyuan', label: '华南 2 (河源)' },
    { id: 'oss-cn-guangzhou', label: '华南 3 (广州)' },
    { id: 'oss-cn-chengdu', label: '西南 1 (成都)' },
    { id: 'oss-cn-hongkong', label: '中国 (香港)' },
    { id: 'oss-us-west-1', label: '美国西部 1 (硅谷)' },
    { id: 'oss-us-east-1', label: '美国东部 1 (弗吉尼亚)' },
    { id: 'oss-ap-northeast-1', label: '日本 (东京)' },
    { id: 'oss-ap-northeast-2', label: '韩国 (首尔)' },
    { id: 'oss-ap-southeast-1', label: '亚太东南 1 (新加坡)' },
    { id: 'oss-ap-southeast-2', label: '亚太东南 2 (悉尼)' },
    { id: 'oss-ap-southeast-3', label: '亚太东南 3 (吉隆坡)' },
    { id: 'oss-ap-southeast-5', label: '亚太东南 5 (雅加达)' },
    { id: 'oss-ap-southeast-6', label: '菲律宾 (马尼拉)' },
    { id: 'oss-ap-southeast-7', label: '泰国 (曼谷)' },
    { id: 'oss-ap-south-1', label: '印度 (孟买)' },
    { id: 'oss-eu-central-1', label: '德国 (法兰克福)' },
    { id: 'oss-eu-west-1', label: '英国 (伦敦)' }
  ]
  const bucketForm = reactive({
    name: '',
    region: 'oss-cn-hangzhou',
    acl: 'private'
  })
  const objectForm = reactive({
    name: '',
    target: '',
    acl: 'private',
    cacheControl: '',
    contentType: '',
    contentDisposition: '',
    expires: 3600,
    days: 1
  })
  const ramForm = reactive({
    ramUserName: '',
    ramDisplayName: '',
    ramComments: ''
  })
  const cacheForm = reactive({
    domainName: '',
    objectType: 'File' as CacheRefreshType,
    objectPath: ''
  })
  const selectedMediaProcesses = ref<string[]>([])
  const headerTarget = shallowRef<{ bucket: string; names: string[] } | null>(null)
  const headersSingleObject = computed(() => headerTarget.value?.names.length === 1)
  const mediaProcessOptions = computed(() =>
    previewType.value === 'image'
      ? imageProcessOptions
      : previewType.value === 'video'
        ? videoProcessOptions
        : []
  )
  const { settings, themeMode, initializeSettings, disposeSettings, openSettings } = useAppSettings(
    {
      auth,
      loggedIn,
      savedProfiles,
      profileId,
      run: settingsTask.run,
      taskError: settingsTask.error,
      openModal: () => {
        modal.value = modal.value === 'settings' ? null : 'settings'
      }
    }
  )

  const fileBrowser = useFileBrowser({
    settings,
    profileId,
    closeModal: () => {
      modal.value = null
    },
    runBrowserTask: browserTask.run
  })
  const {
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
    selectedObjects,
    filteredObjects,
    filteredBuckets,
    pageCounts,
    loadAccountPreferences,
    openInitialLocation,
    refreshBuckets,
    loadBucketStorageStat,
    openBucket,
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
    setSortField,
    setSortDirection,
    setGroupMode,
    loadObjects,
    requestImageAssets,
    markThumbnailFailed,
    setViewMode,
    enterDirectory,
    toggleSelection,
    toggleAll
  } = fileBrowser

  const {
    multipartUploads,
    multipartBucket,
    bucketActionTarget,
    resetBucketOperations,
    openBucketAcl,
    createBucket,
    deleteBucket,
    applyBucketAcl,
    openMultipart,
    abortMultipart,
    abortOldMultipart,
    oldMultipartCount,
    multipartBusy,
    multipartResult
  } = useBucketOperations({
    form: bucketForm,
    run,
    runBrowserTask: browserTask.run,
    requestConfirmation,
    getCurrentBucket: () => currentBucket.value,
    clearCurrentBucket: goBucketHome,
    refreshBuckets,
    setModal: (name) => {
      modal.value = name
    },
    closeBucketMenu: () => {
      bucketMenu.visible = false
    },
    invalidateAddressAccess: invalidateBucketAddressAccess,
    getError: () => errorMessage.value
  })

  const {
    ramUsers,
    ramAccessKeys,
    activeRamUser,
    createdAccessKey,
    objectDetails,
    permissionResults,
    permissionChecking,
    resetCloudOperations,
    showDetails,
    openRamUsers,
    editRamUser,
    saveRamUser,
    removeRamUser,
    openRamKeys,
    createRamAccessKey,
    removeRamAccessKey,
    checkPermissions
  } = useCloudOperations({
    runCloudTask: cloudTask.run,
    requestConfirmation,
    getBucket: () => currentBucket.value,
    getSelectedObjects: () => selectedObjects.value,
    ramForm,
    setModal: (name) => {
      modal.value = name
    },
    getError: () => errorMessage.value,
    setError: (message) => {
      errorMessage.value = message
    }
  })

  const thumbnailObserverRoots = new Map<
    Element,
    { observer: IntersectionObserver; elements: Set<Element> }
  >()
  const thumbnailRootByElement = new WeakMap<Element, Element>()
  const thumbnailItemByElement = new WeakMap<Element, ObjectInfo>()

  const vThumbnail: Directive<HTMLElement, ObjectInfo> = {
    mounted(element, binding) {
      const item = binding.value
      if (
        item.isDirectory ||
        !/\.(png|jpe?g|gif|webp|bmp|mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(item.name)
      )
        return
      const root = element.closest('.file-table, .object-grid-scroll')
      if (!root) return
      let state = thumbnailObserverRoots.get(root)
      if (!state) {
        const observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (
                !entry.isIntersecting ||
                (!settings.showImagePreview && !settings.showImageResolution)
              )
                continue
              observer.unobserve(entry.target)
              const visibleItem = thumbnailItemByElement.get(entry.target)
              if (visibleItem) requestImageAssets(visibleItem)
            }
          },
          { root, rootMargin: '400px 0px' }
        )
        state = { observer, elements: new Set() }
        thumbnailObserverRoots.set(root, state)
      }
      state.elements.add(element)
      thumbnailRootByElement.set(element, root)
      thumbnailItemByElement.set(element, item)
      state.observer.observe(element)
    },
    unmounted(element) {
      const root = thumbnailRootByElement.get(element)
      if (!root) return
      const state = thumbnailObserverRoots.get(root)
      if (!state) return
      state.observer.unobserve(element)
      state.elements.delete(element)
      if (state.elements.size === 0) {
        state.observer.disconnect()
        thumbnailObserverRoots.delete(root)
      }
      thumbnailRootByElement.delete(element)
      thumbnailItemByElement.delete(element)
    }
  }

  watch(
    () => [settings.showImagePreview, settings.showImageResolution],
    ([showPreview, showResolution]) => {
      if (!showPreview && !showResolution) return
      for (const state of thumbnailObserverRoots.values()) {
        for (const element of state.elements) {
          state.observer.unobserve(element)
          state.observer.observe(element)
        }
      }
    }
  )

  const showFileLoading = ref(false)
  let fileLoadingTimer: ReturnType<typeof setTimeout> | undefined

  watch(
    () => fileBrowser.loading.value,
    (loading) => {
      if (fileLoadingTimer) clearTimeout(fileLoadingTimer)
      fileLoadingTimer = undefined
      if (!loading || objects.value.length) {
        showFileLoading.value = false
        return
      }
      fileLoadingTimer = setTimeout(() => {
        showFileLoading.value = fileBrowser.loading.value && objects.value.length === 0
        fileLoadingTimer = undefined
      }, 500)
    }
  )

  const {
    appVersion,
    currentReleaseNotes,
    updateState,
    updateDescription,
    updateButtonLabel,
    initializeUpdates,
    disposeUpdates,
    handleUpdateAction
  } = useAppUpdates(requestConfirmation)

  const canPaste = computed(() => Boolean(copyBuffer.value && currentBucket.value))
  const isSamePasteLocation = computed(
    () =>
      copyBuffer.value?.bucket === currentBucket.value?.name &&
      copyBuffer.value?.prefix === prefix.value
  )
  const pasteSourceName = computed(() => copyBuffer.value?.items[0]?.displayName || '')
  const pasteTargetExists = computed(() =>
    objects.value.some((item) => item.displayName === objectForm.target)
  )
  const previewType = computed(() => resolveObjectPreview(shareTarget.value?.names[0] || '').kind)

  watch(modal, (next, previous) => {
    if (previous === 'preview' && next !== 'preview') releaseObjectPreview()
    if (previous === 'share' && next !== 'share') shareTarget.value = undefined
  })

  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let shareCopyTimer: ReturnType<typeof setTimeout> | undefined
  let previewSavedTimer: ReturnType<typeof setTimeout> | undefined
  let previewGeneration = 0
  let dragDepth = 0
  const addressAccessCache = new Map<string, Promise<boolean>>()
  let domainOptionsBucket = ''
  let domainOptionsPromise: Promise<void> | undefined
  let removeFloatingUploadStateListener: (() => void) | undefined
  let removeFloatingUploadRequestListener: (() => void) | undefined
  let previewTextTarget: { bucket: string; item: ObjectInfo; etag: string } | undefined

  onMounted(async () => {
    document.addEventListener('pointerdown', closeFloatingMenus)
    document.addEventListener('focusin', closeFloatingMenus)
    document.addEventListener('keydown', handleGlobalKeydown)
    document.addEventListener('dragleave', handleDocumentDragLeave)
    window.addEventListener('dragend', resetDragState)
    window.addEventListener('drop', resetDragState)
    window.addEventListener('blur', closeActions)
    window.addEventListener('blur', resetDragState)
    removeFloatingUploadStateListener = window.ossBrowser.floatingUpload.onState((state) => {
      floatingUploadState.value = state
    })
    removeFloatingUploadRequestListener = window.ossBrowser.floatingUpload.onRequest((request) => {
      void handleFloatingUploadRequest(request)
    })
    initializeTransfers()
    try {
      const [floating, updates, settings, profiles] = await Promise.allSettled([
        window.ossBrowser.floatingUpload.getState(),
        initializeUpdates(),
        initializeSettings(),
        window.ossBrowser.profiles.list()
      ])
      if (floating.status === 'fulfilled') floatingUploadState.value = floating.value
      if (profiles.status === 'fulfilled') {
        savedProfiles.value = profiles.value
        await restoreSession()
      }
      const failed = [floating, updates, settings, profiles].find(
        (result) => result.status === 'rejected'
      )
      if (failed?.status === 'rejected') throw failed.reason
    } catch (reason) {
      errorMessage.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      initializing.value = false
    }
  })

  onBeforeUnmount(() => {
    releaseObjectPreview()
    disposeTransfers()
    disposeUpdates()
    disposeSettings()
    removeFloatingUploadStateListener?.()
    removeFloatingUploadRequestListener?.()
    document.removeEventListener('pointerdown', closeFloatingMenus)
    document.removeEventListener('focusin', closeFloatingMenus)
    document.removeEventListener('keydown', handleGlobalKeydown)
    document.removeEventListener('dragleave', handleDocumentDragLeave)
    window.removeEventListener('dragend', resetDragState)
    window.removeEventListener('drop', resetDragState)
    window.removeEventListener('blur', closeActions)
    window.removeEventListener('blur', resetDragState)
    if (toastTimer) clearTimeout(toastTimer)
    if (shareCopyTimer) clearTimeout(shareCopyTimer)
    if (previewSavedTimer) clearTimeout(previewSavedTimer)
    if (fileLoadingTimer) clearTimeout(fileLoadingTimer)
  })

  function showToast(message: string): void {
    toastMessage.value = message
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toastMessage.value = ''
    }, 3000)
  }

  function showCdnCredentialReminder(): void {
    requestConfirmation({
      title: t('当前账号没有可用的 CDN 加速域名'),
      description: t(
        '可在“设置 → 账号管理”中为当前账号配置单独的 CDN AccessKey，用于 CDN 域名查询和缓存刷新。'
      ),
      confirmLabel: t('管理账号'),
      action: () => {
        modal.value = 'settings'
        showProfilesModal.value = true
      }
    })
  }

  function handleDragEnter(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return
    dragDepth += 1
    dragActive.value = true
  }

  function handleDragLeave(): void {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dragActive.value = false
  }

  function handleDocumentDragLeave(event: DragEvent): void {
    if (!event.relatedTarget) resetDragState()
  }

  function resetDragState(): void {
    dragDepth = 0
    dragActive.value = false
  }

  function resetAccountRuntimeState(): void {
    accountGeneration += 1
    authTask.reset()
    browserTask.reset()
    operationTask.reset()
    createFolderTask.reset()
    cloudTask.reset()
    settingsTask.reset()
    headerTarget.value = null
    releaseObjectPreview()
    fileBrowser.reset()
    errorMessage.value = ''
    toastMessage.value = ''
    resetTransfers()
    showUploadActions.value = false
    contextMenu.visible = false
    emptyContextMenu.visible = false
    bucketMenu.visible = false
    resetDragState()
    previewUrl.value = ''
    previewText.value = ''
    shareNeedsExpiry.value = true
    sharePreparing.value = false
    shareGenerating.value = false
    shareTarget.value = undefined
    shareCopied.value = false
    resetBucketOperations()
    copyBuffer.value = null
    domainOptions.value = []
    domainOptionsBucket = ''
    domainOptionsPromise = undefined
    addressAccessCache.clear()
    selectedDomain.value = ''
    cdnDomains.value = []
    selectedCdnDomain.value = ''
    cachePanel.value = 'refresh'
    cacheRefreshTasks.value = []
    cacheTasksLoading.value = false
    cacheRefreshQuota.value = null
    cacheQuotaLoading.value = false
    cacheQuotaError.value = ''
    resetConfirmation()
    cancelUploadConflicts()
    resetCloudOperations()
    modal.value = null
    Object.assign(bucketForm, { name: '', region: 'oss-cn-hangzhou', acl: 'private' })
    Object.assign(objectForm, {
      name: '',
      target: '',
      acl: 'private',
      cacheControl: '',
      contentType: '',
      contentDisposition: '',
      expires: 3600,
      days: 1
    })
    Object.assign(ramForm, {
      ramUserName: '',
      ramDisplayName: '',
      ramComments: ''
    })
    Object.assign(cacheForm, { domainName: '', objectType: 'File', objectPath: '' })
    Object.assign(cdnCredentialForm, { accessKeyId: '', accessKeySecret: '' })
    cdnCredentialTargetId.value = null
    selectedMediaProcesses.value = []
  }

  function closeFloatingMenus(event: PointerEvent | FocusEvent): void {
    const target = event.target as HTMLElement
    if (
      showTransfers.value &&
      !target.closest('.transfer-panel') &&
      !target.closest('.transfer-panel-trigger')
    ) {
      showTransfers.value = false
    }
    if (!target.closest('.more-actions') && !target.closest('.context-menu')) {
      showUploadActions.value = false
      contextMenu.visible = false
      emptyContextMenu.visible = false
      bucketMenu.visible = false
    }
  }

  function handleGlobalKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') closeActions()
  }

  function openContextMenu(event: MouseEvent, item: ObjectInfo): void {
    event.preventDefault()
    if (!selectedNames.value.has(item.name)) selectedNames.value = new Set([item.name])
    if (!item.isDirectory && selectedNames.value.size === 1) void prefetchAddressData(item)
    showUploadActions.value = false
    contextMenu.x = event.clientX
    contextMenu.y = event.clientY
    contextMenu.visible = true
    emptyContextMenu.visible = false
  }

  function openEmptyContextMenu(event: MouseEvent): void {
    const target = event.target as HTMLElement
    if (target.closest('.object-card, .table-row, .toolbar, .quick-nav, .context-menu')) return
    event.preventDefault()
    showUploadActions.value = false

    contextMenu.visible = false
    selectedNames.value = new Set()
    emptyContextMenu.x = Math.min(event.clientX, window.innerWidth - 200)
    emptyContextMenu.y = Math.min(event.clientY, window.innerHeight - 190)
    emptyContextMenu.visible = true
  }

  function handleBlankClick(event: MouseEvent): void {
    const target = event.target as HTMLElement
    if (
      target.closest(
        '.object-card, .table-row, .object-card-check, input[type="checkbox"], .context-menu, .toolbar, .quick-nav'
      )
    ) {
      return
    }
    selectedNames.value = new Set()
  }

  function closeActions(): void {
    showUploadActions.value = false
    contextMenu.visible = false
    emptyContextMenu.visible = false
    bucketMenu.visible = false
  }

  function toggleUploadActions(): void {
    showUploadActions.value = !showUploadActions.value
  }

  function selectUpload(kind: 'files' | 'folder'): void {
    showUploadActions.value = false
    void upload(kind)
  }

  function currentFloatingUploadTarget(): FloatingUploadTarget | undefined {
    if (!currentBucket.value) return undefined
    return {
      accountId: profileId(),
      bucket: currentBucket.value.name,
      prefix: prefix.value
    }
  }

  async function toggleFloatingUpload(): Promise<void> {
    const state = await run(() =>
      window.ossBrowser.floatingUpload.toggle(currentFloatingUploadTarget())
    )
    if (state) floatingUploadState.value = state
  }

  function showFloatingUploadMenu(): void {
    void window.ossBrowser.floatingUpload.showMenu(currentFloatingUploadTarget())
  }

  async function handleFloatingUploadRequest(request: FloatingUploadRequest): Promise<void> {
    const resolution = await resolveUploadConflicts(request.conflicts)
    if (!resolution) {
      await run(() => window.ossBrowser.floatingUpload.resolveRequest(null))
      return
    }
    if (resolution.rememberedPolicy) settings.uploadConflictPolicy = resolution.rememberedPolicy
    await run(() => window.ossBrowser.floatingUpload.resolveRequest(resolution.skipNames))
  }

  function openBucketMenu(event: MouseEvent, bucket: BucketInfo): void {
    event.preventDefault()
    event.stopPropagation()
    bucketActionTarget.value = bucket
    bucketMenu.x = Math.min(event.clientX, window.innerWidth - 200)
    bucketMenu.y = Math.min(event.clientY, window.innerHeight - 150)
    bucketMenu.visible = true
  }

  async function login(): Promise<void> {
    if (auth.endpointMode === 'public') auth.endpoint = 'oss-cn-hangzhou.aliyuncs.com'
    const config = authSnapshot()
    resetAccountRuntimeState()
    const generation = accountGeneration
    const result = await authTask.run(() => window.ossBrowser.auth.connect(config))
    if (!result || generation !== accountGeneration) return
    Object.assign(auth, config, { accessKeySecret: '', stsToken: '' })
    buckets.value = result
    loggedIn.value = true
    loadAccountPreferences()
    localStorage.removeItem('oss-browser-session')
    if (config.remember) {
      const profile: SavedProfile = {
        id: profileId(),
        label: config.alias?.trim() || config.accessKeyId,
        config
      }
      const saved = await settingsTask.run(async () => {
        await window.ossBrowser.profiles.save(profile)
        return true
      })
      if (generation !== accountGeneration) return
      if (saved) {
        saveSession()
        const profiles = await settingsTask.run(() => window.ossBrowser.profiles.list())
        if (generation !== accountGeneration) return
        if (profiles) savedProfiles.value = profiles
      } else {
        auth.remember = false
      }
    }
    await openInitialLocation(result, config.presetPath || '')
  }

  function clearLoginForm(): void {
    Object.assign(auth, {
      alias: '',
      endpoint: 'oss-cn-hangzhou.aliyuncs.com',
      endpointMode: 'public',
      accessKeyId: '',
      accessKeySecret: '',
      stsToken: '',
      presetPath: '',
      cdnCredentials: undefined
    })
    Object.assign(cdnCredentialForm, { accessKeyId: '', accessKeySecret: '' })
    selectedLoginProfileId.value = null
    errorMessage.value = ''
  }

  async function restoreSession(): Promise<void> {
    const raw = localStorage.getItem('oss-browser-session')
    if (!raw) return
    resetAccountRuntimeState()
    const generation = accountGeneration
    try {
      const session = JSON.parse(raw) as SessionState
      const profile = savedProfiles.value.find((item) => item.id === session.profileId)
      if (!profile) {
        localStorage.removeItem('oss-browser-session')
        return
      }
      const connection = await window.ossBrowser.profiles.connect(profile.id)
      if (generation !== accountGeneration) return
      applyProfileSummary(connection.profile)
      buckets.value = connection.buckets
      loggedIn.value = true
      loadAccountPreferences()
      await openInitialLocation(connection.buckets, auth.presetPath || '')
    } catch {
      if (generation === accountGeneration) localStorage.removeItem('oss-browser-session')
    }
  }

  function saveSession(): void {
    if (!auth.remember) return
    localStorage.setItem(
      'oss-browser-session',
      JSON.stringify({
        profileId: profileId()
      } satisfies SessionState)
    )
  }

  function profileId(): string {
    return `${auth.endpoint}|${auth.accessKeyId}`
  }

  function authSnapshot(config: AuthConfig = auth): AuthConfig {
    return {
      ...config,
      cdnCredentials: config.cdnCredentials
        ? {
            accessKeyId: config.cdnCredentials.accessKeyId,
            accessKeySecret: config.cdnCredentials.accessKeySecret
          }
        : undefined
    }
  }

  function applyProfileSummary(profile: SavedProfileSummary): void {
    Object.assign(auth, {
      alias: profile.alias || '',
      endpoint: profile.endpoint,
      endpointMode: profile.endpointMode,
      accessKeyId: profile.accessKeyId,
      accessKeySecret: '',
      stsToken: '',
      secure: profile.secure,
      remember: profile.remember,
      presetPath: profile.presetPath || '',
      cdnCredentials: undefined
    })
  }

  function selectProfileForLogin(profile: SavedProfileSummary): void {
    applyProfileSummary(profile)
    selectedLoginProfileId.value = profile.id
    errorMessage.value = ''
  }

  function clearSelectedLoginProfile(): void {
    selectedLoginProfileId.value = null
  }

  async function loginFromForm(): Promise<void> {
    const profile = savedProfiles.value.find((item) => item.id === selectedLoginProfileId.value)
    if (profile) {
      await useProfile(profile)
      return
    }
    selectedLoginProfileId.value = null
    await login()
  }

  async function logout(): Promise<void> {
    loggedIn.value = false
    resetAccountRuntimeState()
    clearLoginForm()
    localStorage.removeItem('oss-browser-session')
    await authTask.run(() => window.ossBrowser.auth.disconnect())
  }

  function confirmLogout(): void {
    requestConfirmation({
      title: t('退出登录'),
      description: t('确定退出当前账号吗？'),
      confirmLabel: t('退出登录'),
      destructive: true,
      action: logout
    })
  }

  let isOpeningItem = false

  async function openItem(item: ObjectInfo): Promise<void> {
    if (isOpeningItem) return
    isOpeningItem = true

    try {
      if (item.isDirectory) {
        await enterDirectory(item)
      } else {
        selectedNames.value = new Set([item.name])
        await openPreview()
      }
    } finally {
      isOpeningItem = false
    }
  }

  function openModal(name: ModalName): void {
    if (name === 'create-folder') {
      if (createFolderTask.pending.value) return
      createFolderTask.clearError()
    }
    if (
      name === 'share' &&
      (!currentBucket.value || !selectedObjects.value.some((item) => !item.isDirectory))
    )
      return
    bucketForm.name = ''
    objectForm.name = ''
    objectForm.target =
      name === 'move'
        ? `oss://${currentBucket.value?.name || ''}/${prefix.value}`
        : selectedObjects.value[0]?.displayName || ''
    bucketForm.acl = 'private'
    objectForm.acl = 'private'
    if (name === 'cache') prepareCacheRefresh()
    modal.value = name
    if (name === 'share') void prepareAddressModal()
  }

  async function openHeaders(): Promise<void> {
    if (!currentBucket.value || !selectedObjects.value.length) return
    const generation = accountGeneration
    const target = {
      bucket: currentBucket.value.name,
      names: selectedObjects.value.map((item) => item.name)
    }
    headerTarget.value = target
    Object.assign(objectForm, { cacheControl: '', contentType: '', contentDisposition: '' })
    if (target.names.length === 1) {
      const details = await run(() =>
        window.ossBrowser.objects.details(target.bucket, target.names[0])
      )
      if (!details || generation !== accountGeneration || headerTarget.value !== target) return
      const headers = Object.fromEntries(
        Object.entries(details.headers).map(([key, value]) => [key.toLowerCase(), value])
      )
      objectForm.cacheControl = headers['cache-control'] || ''
      objectForm.contentType = headers['content-type'] || ''
      objectForm.contentDisposition = headers['content-disposition'] || ''
    }
    modal.value = 'headers'
  }

  function handleObjectAction(action: ObjectAction): void {
    closeActions()
    if (action === 'download') return void downloadSelected()
    if (action === 'copy') return copySelected()
    if (action === 'move') return openModal('move')
    if (action === 'rename') return openModal('rename')
    if (action === 'acl') return openModal('acl')
    if (action === 'headers') return void openHeaders()
    if (action === 'share') return openModal('share')
    if (action === 'symlink') return openModal('symlink')
    if (action === 'restore') return openModal('restore')
    if (action === 'details') return void showDetails()
    if (action === 'cache') return void openCacheRefresh(selectedObjects.value[0])
    if (action === 'delete') return removeSelected()
  }

  async function prepareAddressModal(): Promise<void> {
    const target = {
      bucket: currentBucket.value!.name,
      names: selectedObjects.value.filter((item) => !item.isDirectory).map((item) => item.name)
    }
    shareTarget.value = target
    previewUrl.value = ''
    shareCopied.value = false
    clearTimeout(shareCopyTimer)
    shareGenerating.value = false
    shareNeedsExpiry.value = true
    selectedMediaProcesses.value = []
    sharePreparing.value = true
    errorMessage.value = ''
    try {
      await loadDomainOptions()
      if (modal.value !== 'share' || shareTarget.value !== target || target.names.length > 1) return
      const needsExpiry = await getAddressNeedsExpiry(target.bucket, target.names[0])
      if (modal.value !== 'share' || shareTarget.value !== target) return
      shareNeedsExpiry.value = needsExpiry
      if (!needsExpiry) await createShareLink()
    } catch (reason) {
      if (modal.value === 'share' && shareTarget.value === target)
        errorMessage.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (shareTarget.value === target) sharePreparing.value = false
    }
  }

  function addressAccessKey(bucket: string, name: string): string {
    return `${bucket}\0${name}`
  }

  function getAddressNeedsExpiry(bucket: string, name: string): Promise<boolean> {
    const key = addressAccessKey(bucket, name)
    const cached = addressAccessCache.get(key)
    if (cached) return cached

    const request = window.ossBrowser.objects
      .isPublic(bucket, name)
      .then((isPublic) => !isPublic)
      .catch((error) => {
        addressAccessCache.delete(key)
        throw error
      })
    addressAccessCache.set(key, request)
    return request
  }

  function invalidateBucketAddressAccess(bucket: string): void {
    const prefix = `${bucket}\0`
    for (const key of addressAccessCache.keys()) {
      if (key.startsWith(prefix)) addressAccessCache.delete(key)
    }
  }

  async function prefetchAddressData(item: ObjectInfo): Promise<void> {
    if (!currentBucket.value) return
    const bucket = currentBucket.value.name
    try {
      await Promise.all([loadDomainOptions(), getAddressNeedsExpiry(bucket, item.name)])
    } catch (error) {
      console.error('[share] Failed to prefetch address data', {
        bucket,
        object: item.name,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }

  function loadDomainOptions(): Promise<void> {
    if (!currentBucket.value) return Promise.resolve()
    const bucket = currentBucket.value
    const generation = accountGeneration
    if (domainOptionsBucket === bucket.name && domainOptions.value.length) return Promise.resolve()
    if (domainOptionsBucket === bucket.name && domainOptionsPromise) return domainOptionsPromise

    domainOptionsBucket = bucket.name
    domainOptions.value = []
    selectedDomain.value = ''
    const request = (async () => {
      const [defaultDomain, domains] = await Promise.all([
        window.ossBrowser.objects.defaultDomain(bucket.name),
        window.ossBrowser.objects.domains(bucket.name).catch(() => [])
      ])
      if (generation !== accountGeneration || domainOptionsBucket !== bucket.name) return
      domainOptions.value = [defaultDomain, ...(domains || [])].filter(
        (item, index, values) => values.indexOf(item) === index
      )
      const remembered = localStorage.getItem(`oss-browser-domain:${profileId()}:${bucket.name}`)
      selectedDomain.value =
        remembered && domainOptions.value.includes(remembered) ? remembered : defaultDomain
    })()
    const promise = request.finally(() => {
      if (domainOptionsPromise === promise) domainOptionsPromise = undefined
    })
    domainOptionsPromise = promise
    return promise
  }

  function prepareCacheRefresh(item?: ObjectInfo): void {
    const domain = selectedCdnDomain.value
    const base = domain ? `https://${domain}` : ''
    if (item) {
      cacheForm.objectType = item.isDirectory ? 'Directory' : 'File'
      cacheForm.objectPath = `${base}/${item.name}`
    } else {
      cacheForm.objectType = 'Directory'
      cacheForm.objectPath = currentBucket.value ? `${base}/${prefix.value}` : ''
    }
  }

  async function openCacheRefresh(item?: ObjectInfo): Promise<void> {
    if (item) selectedNames.value = new Set([item.name])
    const domains = await cloudTask.run(() => window.ossBrowser.cache.domains())
    if (!domains) {
      if (/AccessDenied|Forbidden|NoPermission|Unauthorized/i.test(cloudTask.error.value)) {
        cloudTask.clearError()
        showCdnCredentialReminder()
      }
      return
    }
    cdnDomains.value = domains
    if (!cdnDomains.value.length) {
      showCdnCredentialReminder()
      return
    }
    const addressDomain =
      item && currentBucket.value
        ? localStorage.getItem(`oss-browser-domain:${profileId()}:${currentBucket.value.name}`)
        : null
    const matchedAddressDomain = addressDomain
      ? cdnDomains.value.find(
          (domain) => domain.domainName.toLowerCase() === addressDomain.toLowerCase()
        )
      : undefined
    const remembered = item ? null : localStorage.getItem(`oss-browser-cdn-domain:${profileId()}`)
    selectedCdnDomain.value =
      matchedAddressDomain?.domainName ||
      (remembered && cdnDomains.value.some((item) => item.domainName === remembered)
        ? remembered
        : cdnDomains.value[0].domainName)
    cacheForm.domainName = selectedCdnDomain.value
    prepareCacheRefresh(item)
    cachePanel.value = 'refresh'
    cacheRefreshTasks.value = []
    cacheRefreshQuota.value = null
    cacheQuotaError.value = ''
    modal.value = 'cache'
    void loadCacheRefreshQuota()
  }

  function updateCacheDomain(): void {
    try {
      const objectPath = cacheForm.objectPath
        .split(/\r?\n/)
        .map((path) => path.trim())
        .filter(Boolean)
        .map((path) => {
          const url = new URL(path)
          if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError()
          url.hostname = selectedCdnDomain.value
          return url.toString()
        })
        .join('\n')
      cacheForm.objectPath = objectPath
    } catch {
      selectedCdnDomain.value = cacheForm.domainName
      errorMessage.value = t('请输入完整有效的刷新 URL')
      return
    }
    cacheForm.domainName = selectedCdnDomain.value
    localStorage.setItem(`oss-browser-cdn-domain:${profileId()}`, selectedCdnDomain.value)
  }

  async function loadCacheRefreshTasks(taskId?: string): Promise<void> {
    if (!selectedCdnDomain.value || cacheTasksLoading.value) return
    const domainName = selectedCdnDomain.value
    cacheTasksLoading.value = true
    try {
      const tasks = await cloudTask.run(() => window.ossBrowser.cache.tasks(domainName, taskId))
      if (selectedCdnDomain.value !== domainName) return
      if (tasks && (!taskId || tasks.length)) cacheRefreshTasks.value = tasks
    } finally {
      cacheTasksLoading.value = false
    }
  }

  async function loadCacheRefreshQuota(): Promise<void> {
    if (!selectedCdnDomain.value || cacheQuotaLoading.value) return
    const domainName = selectedCdnDomain.value
    cacheQuotaLoading.value = true
    cacheQuotaError.value = ''
    try {
      const quota = await window.ossBrowser.cache.quota(domainName)
      if (selectedCdnDomain.value === domainName) cacheRefreshQuota.value = quota
    } catch (reason) {
      if (selectedCdnDomain.value !== domainName) return
      cacheRefreshQuota.value = null
      cacheQuotaError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      cacheQuotaLoading.value = false
    }
  }

  async function showCachePanel(panel: 'refresh' | 'history'): Promise<void> {
    cachePanel.value = panel
    if (panel === 'history') await loadCacheRefreshTasks()
  }

  async function handleCacheDomainChange(): Promise<void> {
    updateCacheDomain()
    cacheRefreshQuota.value = null
    await Promise.all([
      loadCacheRefreshQuota(),
      cachePanel.value === 'history' ? loadCacheRefreshTasks() : Promise.resolve()
    ])
  }

  async function submitCacheRefresh(): Promise<void> {
    const request = { ...cacheForm, domainName: selectedCdnDomain.value }
    const taskId = await cloudTask.run(() => window.ossBrowser.cache.refresh(request))
    if (!taskId) return
    showToast(t('缓存刷新任务已提交：{id}', { id: taskId }))
    if (selectedCdnDomain.value !== request.domainName) return
    cachePanel.value = 'history'
    cacheRefreshTasks.value = [
      {
        taskId,
        domainName: request.domainName,
        objectPath: request.objectPath,
        objectType: request.objectType,
        status: 'Pending',
        process: '',
        creationTime: new Date().toISOString(),
        description: ''
      }
    ]
    await Promise.all([loadCacheRefreshTasks(taskId), loadCacheRefreshQuota()])
  }

  function confirmCacheRefresh(): void {
    requestConfirmation({
      title: t('确认刷新 CDN 缓存'),
      description: t('刷新会清除 CDN 节点缓存并产生回源流量，请确认地址和类型无误。'),
      confirmLabel: t('确认刷新'),
      destructive: true,
      action: submitCacheRefresh
    })
  }

  async function createFolder(): Promise<void> {
    const bucket = currentBucket.value
    const parent = prefix.value
    const name = objectForm.name.trim()
    if (!bucket || !name || createFolderTask.pending.value) return
    const path = `${parent}${name.endsWith('/') ? name : `${name}/`}`
    const done = await createFolderTask.run(async () => {
      await window.ossBrowser.objects.createFolder(bucket.name, path)
      return true
    })
    if (
      !done ||
      modal.value !== 'create-folder' ||
      currentBucket.value?.name !== bucket.name ||
      prefix.value !== parent
    )
      return
    modal.value = null
    await fileBrowser.visit(bucket, path)
  }

  function removeSelected(): void {
    if (!currentBucket.value || !selectedObjects.value.length) return
    const bucket = currentBucket.value.name
    const names = selectedObjects.value.map((item) => item.name)
    const generation = accountGeneration
    requestConfirmation({
      title: t('删除所选项目'),
      description: t(
        selectedObjects.value.some((item) => item.isDirectory)
          ? '确定删除选中的 {count} 项吗？所选文件夹及其中全部内容也会删除。'
          : '确定删除选中的 {count} 项吗？',
        { count: selectedObjects.value.length }
      ),
      confirmLabel: t('删除'),
      destructive: true,
      action: async () => {
        if (generation !== accountGeneration) return
        const removed = await run(async () => {
          await window.ossBrowser.objects.remove(bucket, names)
          return true
        })
        if (removed && currentBucket.value?.name === bucket) await loadObjects()
      }
    })
  }

  async function renameSelected(): Promise<void> {
    if (!currentBucket.value || selectedObjects.value.length !== 1) return
    const source = selectedObjects.value[0]
    const target = `${prefix.value}${objectForm.target}${source.isDirectory ? '/' : ''}`
    const done = await run(() =>
      window.ossBrowser.objects.move(currentBucket.value!.name, source.name, target)
    )
    if (done === undefined && errorMessage.value) return
    modal.value = null
    await loadObjects()
  }

  async function transferSelected(move: boolean): Promise<void> {
    if (!currentBucket.value || !selectedObjects.value.length) return
    const done = await run(() =>
      window.ossBrowser.objects.transfer(
        currentBucket.value!.name,
        JSON.parse(JSON.stringify(selectedObjects.value)),
        objectForm.target,
        move
      )
    )
    if (done === undefined && errorMessage.value) return
    modal.value = null
    await loadObjects()
  }

  function copySelected(): void {
    if (!currentBucket.value || !selectedObjects.value.length) return
    copyBuffer.value = {
      bucket: currentBucket.value.name,
      prefix: prefix.value,
      items: selectedObjects.value.map((item) => ({
        ...item,
        restoreInfo: item.restoreInfo ? { ...item.restoreInfo } : undefined
      }))
    }
    closeActions()
  }

  async function pasteToCurrentDirectory(): Promise<void> {
    if (!currentBucket.value || !copyBuffer.value || !canPaste.value) return
    if (isSamePasteLocation.value) {
      if (copyBuffer.value.items.length !== 1) {
        errorMessage.value = t('原目录粘贴时请一次复制一个文件或文件夹')
        return
      }
      objectForm.target = pasteSourceName.value
      modal.value = 'paste-copy'
      closeActions()
      return
    }
    const source = copyBuffer.value
    const done = await run(() =>
      window.ossBrowser.objects.transfer(
        source.bucket,
        source.items,
        `oss://${currentBucket.value!.name}/${prefix.value}`,
        false
      )
    )
    if (done === undefined && errorMessage.value) return
    copyBuffer.value = null
    await loadObjects()
  }

  async function pasteWithNewName(): Promise<void> {
    if (!currentBucket.value || !copyBuffer.value || copyBuffer.value.items.length !== 1) return
    const source = copyBuffer.value.items[0]
    const target = `${prefix.value}${objectForm.target}${source.isDirectory ? '/' : ''}`
    const done = await run(() =>
      window.ossBrowser.objects.copy(currentBucket.value!.name, source.name, target)
    )
    if (done === undefined && errorMessage.value) return
    modal.value = null
    copyBuffer.value = null
    await loadObjects()
  }

  async function createSymlink(): Promise<void> {
    if (!currentBucket.value || selectedObjects.value.length !== 1) return
    const done = await run(() =>
      window.ossBrowser.objects.createSymlink(
        currentBucket.value!.name,
        `${prefix.value}${objectForm.name}`,
        selectedObjects.value[0].name
      )
    )
    if (done === undefined && errorMessage.value) return
    modal.value = null
    await loadObjects()
  }

  async function restoreSelected(): Promise<void> {
    if (!currentBucket.value || !selectedObjects.value.length) return
    const done = await run(() =>
      window.ossBrowser.objects.restore(
        currentBucket.value!.name,
        selectedObjects.value.map((item) => item.name),
        Number(objectForm.days)
      )
    )
    if (done === undefined && errorMessage.value) return
    modal.value = null
    await loadObjects()
  }

  async function uploadPaths(paths: string[]): Promise<void> {
    if (!currentBucket.value || !paths.length) return
    const generation = accountGeneration
    const bucketName = currentBucket.value.name
    const targetPrefix = prefix.value
    let skipNames: string[] = []
    let preparationId: string | undefined

    if (settings.uploadConflictPolicy !== 'replace') {
      const preparation = await run(() =>
        window.ossBrowser.files.findUploadConflicts(bucketName, targetPrefix, paths)
      )
      if (preparation === undefined || generation !== accountGeneration) return
      preparationId = preparation.id
      const conflicts = preparation.conflicts
      if (settings.uploadConflictPolicy === 'skip') {
        skipNames = conflicts.map((conflict) => conflict.name)
      } else if (conflicts.length) {
        const resolution = await resolveUploadConflicts(conflicts)
        if (generation !== accountGeneration) return
        if (!resolution) {
          await window.ossBrowser.files.discardUploadPreparation(preparationId)
          return
        }
        skipNames = resolution.skipNames
        if (resolution.rememberedPolicy) {
          settings.uploadConflictPolicy = resolution.rememberedPolicy
        }
      }
    }

    const done = await run(() =>
      window.ossBrowser.files.upload(bucketName, targetPrefix, paths, {
        skipNames,
        preparationId
      })
    )
    if (done && generation === accountGeneration) await loadObjects()
  }

  async function upload(kind: 'files' | 'folder'): Promise<void> {
    if (!currentBucket.value) return
    const generation = accountGeneration
    const paths = await window.ossBrowser.files.pickUpload(kind)
    if (generation !== accountGeneration) return
    await uploadPaths(paths)
  }

  async function handleDrop(event: DragEvent): Promise<void> {
    resetDragState()
    if (!currentBucket.value || !event.dataTransfer?.files.length) return
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.ossBrowser.files.getPathForFile(file))
      .filter(Boolean)
    if (!paths.length) return
    await uploadPaths(paths)
  }

  async function downloadSelected(): Promise<void> {
    if (!currentBucket.value || !selectedObjects.value.length) return
    const generation = accountGeneration
    const bucket = currentBucket.value.name
    const items = JSON.parse(JSON.stringify(selectedObjects.value)) as ObjectInfo[]
    const destination = await window.ossBrowser.files.pickDownloadFolder()
    if (!destination || generation !== accountGeneration) return
    const done = await run(() => window.ossBrowser.files.download(bucket, items, destination))
    if (!done) return
  }

  async function applyAcl(): Promise<void> {
    if (!currentBucket.value || selectedObjects.value.length !== 1) return
    const bucketName = currentBucket.value.name
    const objectName = selectedObjects.value[0].name
    const done = await run(() =>
      window.ossBrowser.objects.setAcl(bucketName, objectName, objectForm.acl)
    )
    if (done === undefined && errorMessage.value) return
    addressAccessCache.delete(addressAccessKey(bucketName, objectName))
    modal.value = null
  }

  async function applyHeaders(): Promise<void> {
    const target = headerTarget.value
    if (!target) return
    const generation = accountGeneration
    const headers: ObjectHeaderChanges = {}
    for (const [name, value] of [
      ['Cache-Control', objectForm.cacheControl],
      ['Content-Type', objectForm.contentType],
      ['Content-Disposition', objectForm.contentDisposition]
    ]) {
      if (value) headers[name] = value
      else if (target.names.length === 1) headers[name] = null
    }
    const done = await run(() =>
      Promise.all(
        target.names.map((name) =>
          window.ossBrowser.objects.setHeaders(target.bucket, name, headers)
        )
      ).then(() => undefined)
    )
    if (generation !== accountGeneration || (done === undefined && errorMessage.value)) return
    modal.value = null
  }

  async function createShareLink(): Promise<void> {
    const target = shareTarget.value
    const domain = selectedDomain.value
    if (!target || !domain || shareGenerating.value || modal.value !== 'share') return
    const expires = Number(objectForm.expires)
    const signed = shareNeedsExpiry.value
    if (signed && (!Number.isSafeInteger(expires) || expires < 1)) {
      errorMessage.value = t('请输入有效的链接有效期')
      return
    }
    const process = target.names.length === 1 ? buildMediaProcess() : ''
    const defaultDomain = domainOptions.value[0]
    const profile = profileId()
    shareGenerating.value = true
    shareCopied.value = false
    errorMessage.value = ''
    try {
      let urls: string[]
      if (!signed) {
        const objectPath = target.names[0].split('/').map(encodeURIComponent).join('/')
        const url = `${auth.secure ? 'https' : 'http'}://${domain}/${objectPath}`
        urls = [process ? `${url}?x-oss-process=${process}` : url]
      } else if (target.names.length === 1) {
        urls = [
          await window.ossBrowser.objects.signedUrl(
            target.bucket,
            target.names[0],
            expires,
            process || undefined
          )
        ]
      } else {
        urls = await window.ossBrowser.objects.signedUrls(target.bucket, target.names, expires)
      }
      if (modal.value !== 'share' || shareTarget.value !== target) return
      if (signed && domain !== defaultDomain) {
        urls = urls.map((url) => {
          const address = new URL(url)
          address.host = domain
          return address.href
        })
      }
      previewUrl.value = urls.join('\n')
      localStorage.setItem(`oss-browser-domain:${profile}:${target.bucket}`, domain)
    } catch (reason) {
      if (modal.value === 'share' && shareTarget.value === target) {
        previewUrl.value = ''
        errorMessage.value = reason instanceof Error ? reason.message : String(reason)
      }
    } finally {
      if (shareTarget.value === target) shareGenerating.value = false
    }
  }

  function updateAddressDomain(): void {
    if (selectedDomain.value && shareTarget.value) {
      localStorage.setItem(
        `oss-browser-domain:${profileId()}:${shareTarget.value.bucket}`,
        selectedDomain.value
      )
    }
    if (previewUrl.value) void createShareLink()
  }

  function buildMediaProcess(): string {
    const operations = mediaProcessOptions.value
      .filter((option) => selectedMediaProcesses.value.includes(option.id))
      .map((option) => option.process)
    if (!operations.length) return ''
    return `${previewType.value === 'video' ? 'video' : 'image'}/${operations.join('/')}`
  }

  async function toggleMediaProcess(id: string): Promise<void> {
    if (shareGenerating.value) return
    selectedMediaProcesses.value = selectedMediaProcesses.value.includes(id)
      ? selectedMediaProcesses.value.filter((item) => item !== id)
      : [...selectedMediaProcesses.value, id]
    if (previewUrl.value || !shareNeedsExpiry.value) await createShareLink()
  }

  async function copyShareUrl(): Promise<void> {
    const target = shareTarget.value
    if (!target || !previewUrl.value || shareGenerating.value) return
    const copied = await run(async () => {
      await window.ossBrowser.system.writeClipboard(previewUrl.value)
      return true
    })
    if (!copied || modal.value !== 'share' || shareTarget.value !== target) return
    shareCopied.value = true
    if (shareCopyTimer) clearTimeout(shareCopyTimer)
    shareCopyTimer = setTimeout(() => {
      shareCopied.value = false
    }, 1600)
  }

  async function openPreview(): Promise<void> {
    if (!currentBucket.value || selectedObjects.value.length !== 1) return
    const item = selectedObjects.value[0]
    releaseObjectPreview()
    const definition = resolveObjectPreview(item.name)
    const generation = ++previewGeneration
    const descriptor: ObjectPreviewDescriptor = {
      ...definition,
      name: item.displayName,
      size: item.size
    }
    objectPreview.value = descriptor
    previewText.value = ''
    previewTextTarget = undefined
    previewError.value = ''
    previewCanRetry.value = true
    previewSaving.value = false
    previewSaved.value = false
    previewSaveError.value = ''
    previewLoading.value = true
    modal.value = 'preview'

    try {
      if (['markdown', 'json', 'yaml', 'csv', 'tsv', 'code', 'text'].includes(definition.kind)) {
        if (item.size > 5 * 1024 * 1024) {
          previewCanRetry.value = false
          throw new Error(t('文本预览最大支持 5 MB，请下载后查看。'))
        }
        const bucket = currentBucket.value.name
        const textObject = await window.ossBrowser.objects.readText(bucket, item.name)
        if (generation !== previewGeneration) return
        previewText.value = textObject.content
        previewTextTarget = { bucket, item, etag: textObject.etag }
      } else if (definition.kind === 'font' || definition.kind === 'pdf') {
        if (definition.kind === 'font' && item.size > 50 * 1024 * 1024) {
          previewCanRetry.value = false
          throw new Error(t('字体预览最大支持 50 MB，请下载后查看。'))
        }
        const url = await window.ossBrowser.objects.preparePreview(
          currentBucket.value.name,
          item.name
        )
        if (generation !== previewGeneration) {
          void window.ossBrowser.objects.discardPreview(url)
          return
        }
        objectPreview.value = { ...descriptor, url }
      } else {
        const url = await window.ossBrowser.objects.signedUrl(
          currentBucket.value.name,
          item.name,
          3600,
          definition.kind === 'document' ? 'imm/previewdoc,copy_1' : undefined
        )
        if (generation !== previewGeneration) return
        objectPreview.value = { ...descriptor, url }
      }
    } catch (reason) {
      if (generation === previewGeneration)
        previewError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (generation === previewGeneration) previewLoading.value = false
    }
  }

  async function savePreviewText(content = previewText.value): Promise<void> {
    const target = previewTextTarget
    const preview = objectPreview.value
    if (!target || !preview || previewSaving.value) return
    if (preview.kind === 'code' && content === previewText.value) return
    const generation = previewGeneration
    previewSaving.value = true
    previewSaved.value = false
    previewSaveError.value = ''
    if (previewSavedTimer) clearTimeout(previewSavedTimer)
    try {
      const nextEtag = await window.ossBrowser.objects.saveText(
        target.bucket,
        target.item.name,
        content,
        target.etag
      )
      if (generation !== previewGeneration) return
      target.etag = nextEtag
      const size = new TextEncoder().encode(content).byteLength
      target.item.size = size
      objectPreview.value = { ...preview, size }
      if (preview.kind === 'text') {
        if (previewText.value === content) {
          modal.value = null
          await loadObjects()
        }
        return
      }
      previewText.value = content
      previewSaved.value = true
      previewSavedTimer = setTimeout(() => {
        previewSaved.value = false
      }, 1800)
    } catch (reason) {
      if (generation === previewGeneration)
        previewSaveError.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (generation === previewGeneration) previewSaving.value = false
    }
  }

  function formatSize(size: number): string {
    if (size < 1024) return `${size} B`
    if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`
    if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
    return `${(size / 1024 ** 3).toFixed(1)} GB`
  }

  function getFileExtension(name: string): string {
    const index = name.lastIndexOf('.')

    if (index === -1 || index === name.length - 1) return '-'
    const ext = name.slice(index + 1).toLowerCase()
    return ext.length <= 10 && /^[a-z0-9]+$/i.test(ext) ? ext : '-'
  }

  function isFavoriteDirectory(item: ObjectInfo): boolean {
    return (
      item.isDirectory &&
      Boolean(currentBucket.value) &&
      favorites.value.some(
        (favorite) => favorite.bucket === currentBucket.value!.name && favorite.prefix === item.name
      )
    )
  }

  function isHomeDirectory(item: ObjectInfo): boolean {
    const home = homeLocation.value
    if (!item.isDirectory || !home) return false
    return home.bucket === currentBucket.value?.name && (home.prefix || '') === item.name
  }

  function openProjectPage(): Promise<void> {
    return window.ossBrowser.system.openExternal('https://github.com/yulin96/oss-browser')
  }

  function openPreviewExternally(): Promise<void> {
    return objectPreview.value?.url
      ? window.ossBrowser.system.openExternal(objectPreview.value.url)
      : Promise.resolve()
  }

  function releaseObjectPreview(): void {
    previewGeneration += 1
    const url = objectPreview.value?.url
    if (url?.startsWith('oss-browser-media://object/')) {
      void window.ossBrowser.objects.discardPreview(url)
    }
    objectPreview.value = null
    previewTextTarget = undefined
    previewLoading.value = false
    previewError.value = ''
    previewSaving.value = false
    previewSaved.value = false
    previewSaveError.value = ''
    if (previewSavedTimer) clearTimeout(previewSavedTimer)
  }

  function clearSavedProfile(): void {
    requestConfirmation({
      title: t('清空已保存账号'),
      description: t('确定清空全部已保存账号吗？此操作无法撤销。'),
      confirmLabel: t('清空全部'),
      destructive: true,
      action: performClearSavedProfile
    })
  }

  async function performClearSavedProfile(): Promise<void> {
    await window.ossBrowser.profiles.clear()
    auth.remember = false
    savedProfiles.value = []
    localStorage.removeItem('oss-browser-session')
  }

  function openCdnCredentials(profile?: SavedProfileSummary): void {
    cdnCredentialTargetId.value = profile?.id || null
    Object.assign(cdnCredentialForm, {
      accessKeyId: profile?.cdnAccessKeyId || auth.cdnCredentials?.accessKeyId || '',
      accessKeySecret: profile ? '' : auth.cdnCredentials?.accessKeySecret || ''
    })
    showProfilesModal.value = false
    modal.value = 'cdn-credentials'
  }

  function clearCdnCredentialForm(): void {
    Object.assign(cdnCredentialForm, { accessKeyId: '', accessKeySecret: '' })
  }

  async function saveCdnCredentials(): Promise<void> {
    const accessKeyId = cdnCredentialForm.accessKeyId.trim()
    const accessKeySecret = cdnCredentialForm.accessKeySecret
    if (Boolean(accessKeyId) !== Boolean(accessKeySecret)) {
      errorMessage.value = t('请同时填写 CDN AccessKey ID 和 AccessKey Secret')
      return
    }
    const credentials = accessKeyId ? { accessKeyId, accessKeySecret } : undefined
    const targetId = cdnCredentialTargetId.value
    if (!targetId) {
      auth.cdnCredentials = credentials
      modal.value = null
      return
    }
    if (!savedProfiles.value.some((item) => item.id === targetId)) {
      errorMessage.value = t('未找到要更新的已保存账号')
      return
    }
    const nextProfiles = await settingsTask.run(async () => {
      await window.ossBrowser.profiles.setCdnCredentials(targetId, credentials)
      const profiles = await window.ossBrowser.profiles.list()
      if (loggedIn.value && targetId === profileId()) {
        await window.ossBrowser.auth.setCdnCredentials(credentials)
      }
      return profiles
    })
    if (!nextProfiles) return
    savedProfiles.value = nextProfiles
    if (loggedIn.value && targetId === profileId()) auth.cdnCredentials = credentials
    modal.value = null
  }

  async function useProfile(profile: SavedProfileSummary): Promise<void> {
    resetAccountRuntimeState()
    const generation = accountGeneration
    const connection = await authTask.run(() => window.ossBrowser.profiles.connect(profile.id))
    if (generation !== accountGeneration) return
    if (!connection) {
      if (loggedIn.value) {
        const message = errorMessage.value
        loggedIn.value = false
        errorMessage.value = message
        localStorage.removeItem('oss-browser-session')
      }
      return
    }
    applyProfileSummary(connection.profile)
    buckets.value = connection.buckets
    loggedIn.value = true
    loadAccountPreferences()
    saveSession()
    showProfilesModal.value = false
    modal.value = null
    await openInitialLocation(connection.buckets, auth.presetPath || '')
  }

  function changeLocale(event: Event): void {
    setLocale((event.target as HTMLSelectElement).value as AppLocale)
  }

  function removeProfile(profile: SavedProfileSummary): void {
    requestConfirmation({
      title: t('删除已保存账号'),
      description: t('确定删除已保存账号「{name}」吗？', { name: profile.label }),
      confirmLabel: t('删除'),
      destructive: true,
      action: () => performRemoveProfile(profile)
    })
  }

  async function performRemoveProfile(profile: SavedProfileSummary): Promise<void> {
    await window.ossBrowser.profiles.remove(profile.id)
    if (profile.id === profileId()) {
      auth.remember = false
      localStorage.removeItem('oss-browser-session')
    }
    savedProfiles.value = await window.ossBrowser.profiles.list()
  }

  return {
    objectIconRules,
    imageProcessOptions,
    videoProcessOptions,
    getObjectVisual,
    loggedIn,
    initializing,
    directError,
    toastMessage,
    modal,
    showProfilesModal,
    selectedLoginProfileId,
    transfers,
    showTransfers,
    activeTransferTab,
    showUploadActions,
    contextMenu,
    emptyContextMenu,
    bucketMenu,
    dragActive,
    floatingUploadState,
    previewUrl,
    previewText,
    objectPreview,
    previewLoading,
    previewError,
    previewCanRetry,
    previewSaving,
    previewSaved,
    previewSaveError,
    shareNeedsExpiry,
    sharePreparing,
    shareGenerating,
    shareCount,
    shareCopied,
    ramUsers,
    ramAccessKeys,
    activeRamUser,
    createdAccessKey,
    multipartUploads,
    multipartBucket,
    bucketActionTarget,
    objectDetails,
    savedProfiles,
    copyBuffer,
    domainOptions,
    selectedDomain,
    cdnDomains,
    selectedCdnDomain,
    cachePanel,
    cacheRefreshTasks,
    cacheTasksLoading,
    cacheRefreshQuota,
    cacheQuotaLoading,
    cacheQuotaError,
    cdnCredentialForm,
    cdnCredentialTargetId,
    permissionResults,
    permissionChecking,
    confirmation,
    confirmationOpen,
    requestConfirmation,
    closeConfirmation,
    confirmPendingAction,
    finishConfirmationClose,
    uploadConflictOpen,
    currentUploadConflict,
    uploadConflictIndex,
    uploadConflictTotal,
    rememberUploadConflictChoice,
    replaceUploadConflict,
    replaceAllUploadConflicts,
    skipUploadConflict,
    skipAllUploadConflicts,
    cancelUploadConflicts,
    auth,
    authTask,
    browserTask,
    operationTask,
    createFolderTask,
    cloudTask,
    settingsTask,
    anyPending,
    transferSummaries,
    activeTransferSummary,
    visibleTransfers,
    hasCompletedTransfers,
    hasVisibleTransfers,
    canResumeTransfers,
    canRetryTransfers,
    canPauseTransfers,
    errorMessage,
    run,
    clearAsyncErrors,
    OSS_REGIONS,
    bucketForm,
    objectForm,
    headersSingleObject,
    ramForm,
    cacheForm,
    selectedMediaProcesses,
    mediaProcessOptions,
    settings,
    themeMode,
    initializeSettings,
    disposeSettings,
    openSettings,
    fileBrowser,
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
    selectedObjects,
    filteredObjects,
    filteredBuckets,
    pageCounts,
    loadAccountPreferences,
    openInitialLocation,
    refreshBuckets,
    loadBucketStorageStat,
    openBucket,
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
    setSortField,
    setSortDirection,
    setGroupMode,
    loadObjects,
    requestImageAssets,
    markThumbnailFailed,
    setViewMode,
    enterDirectory,
    toggleSelection,
    toggleAll,
    thumbnailObserverRoots,
    thumbnailRootByElement,
    thumbnailItemByElement,
    vThumbnail,
    showFileLoading,
    fileLoadingTimer,
    appVersion,
    currentReleaseNotes,
    updateState,
    updateDescription,
    updateButtonLabel,
    initializeUpdates,
    disposeUpdates,
    handleUpdateAction,
    canPaste,
    isSamePasteLocation,
    pasteSourceName,
    pasteTargetExists,

    previewType,
    toastTimer,
    shareCopyTimer,
    dragDepth,
    addressAccessCache,
    domainOptionsBucket,
    domainOptionsPromise,
    clearCompletedTransferRecords,
    pauseAllTransfers,
    resumeAllTransfers,
    retryFailedTransfers,
    retryTransfer,
    confirmDeleteAllTransfers,
    handleDragEnter,
    handleDragLeave,
    handleDocumentDragLeave,
    resetDragState,
    resetAccountRuntimeState,
    closeFloatingMenus,
    handleGlobalKeydown,
    openContextMenu,
    openEmptyContextMenu,
    handleBlankClick,
    closeActions,
    toggleUploadActions,
    selectUpload,
    toggleFloatingUpload,
    showFloatingUploadMenu,
    openBucketMenu,
    openBucketAcl,
    login,
    loginFromForm,
    selectProfileForLogin,
    clearSelectedLoginProfile,
    restoreSession,
    profileId,
    logout,
    confirmLogout,
    isOpeningItem,
    openItem,
    openModal,
    handleObjectAction,
    prepareAddressModal,
    addressAccessKey,
    getAddressNeedsExpiry,
    invalidateBucketAddressAccess,
    prefetchAddressData,
    loadDomainOptions,
    prepareCacheRefresh,
    openCacheRefresh,
    updateCacheDomain,
    handleCacheDomainChange,
    showCachePanel,
    loadCacheRefreshTasks,
    loadCacheRefreshQuota,
    submitCacheRefresh,
    confirmCacheRefresh,
    createBucket,
    deleteBucket,
    createFolder,
    applyBucketAcl,
    removeSelected,
    renameSelected,
    transferSelected,
    copySelected,
    pasteToCurrentDirectory,
    pasteWithNewName,
    createSymlink,
    restoreSelected,
    showDetails,
    openRamUsers,
    editRamUser,
    saveRamUser,
    removeRamUser,
    openRamKeys,
    createRamAccessKey,
    removeRamAccessKey,
    upload,
    handleDrop,
    downloadSelected,
    applyAcl,
    applyHeaders,
    createShareLink,
    updateAddressDomain,
    buildMediaProcess,
    toggleMediaProcess,
    copyShareUrl,
    openPreview,
    savePreviewText,
    openMultipart,
    abortMultipart,
    abortOldMultipart,
    oldMultipartCount,
    multipartBusy,
    multipartResult,
    formatSize,
    getFileExtension,
    isFavoriteDirectory,
    isHomeDirectory,
    cancelTransfer,
    confirmRestartUpload,
    openProjectPage,
    openPreviewExternally,
    clearSavedProfile,
    clearLoginForm,
    openCdnCredentials,
    clearCdnCredentialForm,
    saveCdnCredentials,
    performClearSavedProfile,
    useProfile,
    changeLocale,
    removeProfile,
    performRemoveProfile,
    checkPermissions
  }
}

export type AppController = ReturnType<typeof useAppController>
