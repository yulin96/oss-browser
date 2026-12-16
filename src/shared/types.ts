export type AppLocale = 'zh-CN' | 'zh-TW' | 'en-US' | 'ja-JP' | 'ko-KR'

export type EndpointMode = 'public' | 'custom' | 'cname' | 'private'

export interface CdnCredentials {
  accessKeyId: string
  accessKeySecret: string
}

export interface AuthConfig {
  alias?: string
  endpoint: string
  endpointMode: EndpointMode
  accessKeyId: string
  accessKeySecret: string
  stsToken?: string
  secure: boolean
  remember: boolean
  presetPath?: string
  cdnCredentials?: CdnCredentials
}

export interface BucketInfo {
  name: string
  region: string
  creationDate?: string
  storageClass?: string
  acl?: string
}

export interface BucketStorageStat {
  storage: number
  objectCount: number
  standardStorage: number
  standardObjectCount: number
  infrequentAccessStorage: number
  infrequentAccessObjectCount: number
  archiveStorage: number
  archiveObjectCount: number
  coldArchiveStorage: number
  coldArchiveObjectCount: number
  deepColdArchiveStorage: number
  deepColdArchiveObjectCount: number
  lastModifiedTime: number
}

export interface SavedProfile {
  id: string
  label: string
  config: AuthConfig
}

export interface SavedProfileSummary {
  id: string
  label: string
  alias?: string
  endpoint: string
  endpointMode: EndpointMode
  accessKeyId: string
  secure: boolean
  remember: boolean
  presetPath?: string
  hasCdnCredentials: boolean
  cdnAccessKeyId?: string
}

export interface ProfileConnection {
  profile: SavedProfileSummary
  buckets: BucketInfo[]
}

export interface AppSettings {
  maxUploadJobs: number
  maxDownloadJobs: number
  multipartParallel: number
  partSizeMb: number
  timeoutSeconds: number
  retryTimes: number
  listPageSize: number
  showImagePreview: boolean
  showImageResolution: boolean
  uploadConflictPolicy: UploadConflictPolicy
}

export type UploadConflictPolicy = 'ask' | 'replace' | 'skip'

export type CacheRefreshType = 'File' | 'Directory' | 'Regex'

export interface CacheRefreshRequest {
  domainName: string
  objectPath: string
  objectType: CacheRefreshType
}

export interface CacheRefreshTask {
  taskId: string
  domainName: string
  objectPath: string
  objectType: CacheRefreshType
  status: string
  process: string
  creationTime: string
  description: string
}

export interface CacheRefreshQuota {
  fileQuota: string
  fileRemain: string
  directoryQuota: string
  directoryRemain: string
  regexQuota: string
  regexRemain: string
}

export interface CdnDomainInfo {
  domainName: string
  credentialSources: Array<'primary' | 'dedicated'>
}

export interface RamUser {
  userName: string
  displayName?: string
  comments?: string
  createDate?: string
}

export interface RamAccessKey {
  accessKeyId: string
  accessKeySecret?: string
  status?: string
  createDate?: string
}

export interface PermissionProbeItem {
  service: 'OSS' | 'CDN' | 'RAM' | 'STS'
  permission: string
  status: 'accessible' | 'denied' | 'error'
  detail?: string
}

export interface ObjectInfo {
  name: string
  displayName: string
  size: number
  lastModified?: string
  etag?: string
  storageClass?: string
  isDirectory: boolean
  restoreInfo?: {
    ongoingRequest?: boolean
    expiryDate?: string
  }
}

export interface ObjectDetails {
  headers: Record<string, string>
  metadata: Record<string, string>
}

export type ObjectHeaderChanges = Record<string, string | null>

export interface ImageDimensions {
  width: number
  height: number
}

export interface ObjectPreviewDescriptor {
  kind: import('./object-preview').ObjectPreviewKind
  name: string
  size: number
  url?: string
  language?: string
}

export interface TextObjectContent {
  content: string
  etag: string
}

export interface UploadConflict {
  name: string
  displayName: string
  previewType?: 'image' | 'video'
  existingPreviewUrl?: string
  incomingPreviewUrl?: string
}

export interface UploadOptions {
  skipNames?: string[]
  preparationId?: string
}

export interface UploadPreparation {
  id: string
  conflicts: UploadConflict[]
}

export interface ObjectListResult {
  objects: ObjectInfo[]
  nextMarker?: string
  isTruncated: boolean
}

export interface ObjectScanResult {
  matches: ObjectInfo[]
  directories: number
  files: number
  groupCounts?: Record<string, number>
  nextMarker?: string
  isTruncated: boolean
}

export interface TransferItem {
  id: string
  batchId: string
  batchTotal: number
  batchDone: number
  direction: 'upload' | 'download'
  name: string
  progress: number
  status: 'running' | 'paused' | 'done' | 'error' | 'cancelled'
  error?: string
}

export interface FloatingUploadTarget {
  accountId: string
  bucket: string
  prefix: string
}

export type FloatingUploadStatus =
  'idle' | 'checking' | 'waiting' | 'uploading' | 'success' | 'error'

export interface FloatingUploadState {
  locale: AppLocale
  visible: boolean
  expanded: boolean
  dockSide: 'left' | 'right'
  target?: FloatingUploadTarget
  status: FloatingUploadStatus
  progress: number
  completed: number
  total: number
  message?: string
}

export interface FloatingUploadRequest {
  target: FloatingUploadTarget
  paths: string[]
  conflicts: UploadConflict[]
}

export interface FloatingWindowPosition {
  x: number
  y: number
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'
  | 'unsupported'

export interface UpdateState {
  manual?: boolean
  status: UpdateStatus
  version?: string
  percent?: number
  message?: string
  releaseNotes?: string
  errorStage?: 'check' | 'download' | 'open-download'
}

export interface MultipartUploadInfo {
  name: string
  uploadId: string
  initiated?: string
}

export interface MultipartAbortResult {
  aborted: number
  skipped: number
  failed: (MultipartUploadInfo & { error: string })[]
}

export type AppPlatform = 'darwin' | 'win32' | 'linux'

export interface OssBrowserApi {
  auth: {
    connect: (config: AuthConfig) => Promise<BucketInfo[]>
    disconnect: () => Promise<void>
    setSecure: (secure: boolean) => Promise<void>
    setCdnCredentials: (credentials?: CdnCredentials) => Promise<void>
    probePermissions: () => Promise<PermissionProbeItem[]>
  }
  profiles: {
    list: () => Promise<SavedProfileSummary[]>
    connect: (id: string) => Promise<ProfileConnection>
    save: (profile: SavedProfile) => Promise<void>
    setSecure: (id: string, secure: boolean) => Promise<void>
    setCdnCredentials: (id: string, credentials?: CdnCredentials) => Promise<void>
    remove: (id: string) => Promise<void>
    clear: () => Promise<void>
  }
  settings: {
    update: (settings: AppSettings) => Promise<void>
  }
  ram: {
    listUsers: () => Promise<RamUser[]>
    saveUser: (
      userName: string,
      displayName: string,
      comments: string,
      originalName?: string
    ) => Promise<void>
    removeUser: (userName: string) => Promise<void>
    listAccessKeys: (userName: string) => Promise<RamAccessKey[]>
    createAccessKey: (userName: string) => Promise<RamAccessKey>
    removeAccessKey: (userName: string, accessKeyId: string) => Promise<void>
  }
  buckets: {
    list: () => Promise<BucketInfo[]>
    getStorageStat: (name: string) => Promise<BucketStorageStat>
    getAcl: (name: string) => Promise<string>
    create: (name: string, region: string, acl: string) => Promise<void>
    remove: (name: string) => Promise<void>
    setAcl: (name: string, acl: string) => Promise<void>
    listMultipart: (name: string) => Promise<MultipartUploadInfo[]>
    abortMultipart: (bucket: string, name: string, uploadId: string) => Promise<void>
    abortMultipartBatch: (
      bucket: string,
      uploads: MultipartUploadInfo[]
    ) => Promise<MultipartAbortResult>
  }
  objects: {
    list: (bucket: string, prefix: string, marker?: string) => Promise<ObjectListResult>
    scan: (
      bucket: string,
      prefix: string,
      marker?: string,
      keyword?: string
    ) => Promise<ObjectScanResult>
    createFolder: (bucket: string, path: string) => Promise<void>
    remove: (bucket: string, names: string[]) => Promise<void>
    copy: (bucket: string, source: string, target: string) => Promise<void>
    move: (bucket: string, source: string, target: string) => Promise<void>
    transfer: (
      bucket: string,
      items: ObjectInfo[],
      targetPath: string,
      move: boolean
    ) => Promise<void>
    isPublic: (bucket: string, name: string) => Promise<boolean>
    setAcl: (bucket: string, name: string, acl: string) => Promise<void>
    setHeaders: (bucket: string, name: string, headers: ObjectHeaderChanges) => Promise<void>
    signedUrl: (bucket: string, name: string, expires: number, process?: string) => Promise<string>
    signedUrls: (bucket: string, names: string[], expires: number) => Promise<string[]>
    defaultDomain: (bucket: string) => Promise<string>
    preparePreview: (bucket: string, name: string) => Promise<string>
    discardPreview: (url: string) => Promise<void>
    imageDimensions: (bucket: string, name: string) => Promise<ImageDimensions>
    readText: (bucket: string, name: string) => Promise<TextObjectContent>
    saveText: (bucket: string, name: string, content: string, etag: string) => Promise<string>
    createSymlink: (bucket: string, name: string, target: string) => Promise<void>
    restore: (bucket: string, names: string[], days: number) => Promise<void>
    details: (bucket: string, name: string) => Promise<ObjectDetails>
    domains: (bucket: string) => Promise<string[]>
  }
  cache: {
    domains: () => Promise<CdnDomainInfo[]>
    refresh: (request: CacheRefreshRequest) => Promise<string>
    tasks: (domainName: string, taskId?: string) => Promise<CacheRefreshTask[]>
    quota: (domainName: string) => Promise<CacheRefreshQuota>
  }
  files: {
    onDrop: (listener: (paths: string[] | null, active: boolean) => void) => () => void
    pickUpload: (kind: 'files' | 'folder') => Promise<string[]>
    pickDownloadFolder: () => Promise<string | null>
    findUploadConflicts: (
      bucket: string,
      prefix: string,
      paths: string[]
    ) => Promise<UploadPreparation>
    discardUploadPreparation: (id: string) => Promise<void>
    upload: (
      bucket: string,
      prefix: string,
      paths: string[],
      options?: UploadOptions
    ) => Promise<boolean>
    download: (bucket: string, items: ObjectInfo[], destination: string) => Promise<boolean>
  }
  transfers: {
    restartUpload: (id: string) => Promise<void>
    retry: (id: string) => Promise<void>
    retryFailed: (direction: TransferItem['direction']) => Promise<void>
    cancel: (id: string) => Promise<void>
    pauseAll: (direction: TransferItem['direction']) => Promise<void>
    resumeAll: (direction: TransferItem['direction']) => Promise<void>
    cancelAll: (direction: TransferItem['direction']) => Promise<void>
  }
  floatingUpload: {
    getState: () => Promise<FloatingUploadState>
    toggle: (suggestedTarget?: FloatingUploadTarget) => Promise<FloatingUploadState>
    setTarget: (target: FloatingUploadTarget) => Promise<FloatingUploadState>
    close: () => Promise<void>
    showMenu: (suggestedTarget?: FloatingUploadTarget) => Promise<void>
    setExpanded: (expanded: boolean, duration: number) => Promise<void>
    getPosition: () => Promise<FloatingWindowPosition>
    moveTo: (position: FloatingWindowPosition) => Promise<void>
    finishMove: () => Promise<void>
    upload: (paths: string[]) => Promise<void>
    resolveRequest: (skipNames: string[] | null) => Promise<void>
    onState: (listener: (state: FloatingUploadState) => void) => () => void
    onRequest: (listener: (request: FloatingUploadRequest) => void) => () => void
  }
  system: {
    platform: AppPlatform
    setLocale: (locale: AppLocale) => Promise<void>
    getVersion: () => Promise<string>
    getReleaseNotes: () => Promise<string>
    openExternal: (url: string) => Promise<void>
    revealFile: (path: string) => Promise<void>
    writeClipboard: (text: string) => Promise<void>
  }
  window: {
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    onMaximizeChange: (listener: (maximized: boolean) => void) => () => void
  }
  updates: {
    getState: () => Promise<UpdateState>
    check: () => Promise<UpdateState>
    download: () => Promise<void>
    install: () => Promise<void>
  }
  onTransfer: (listener: (item: TransferItem) => void) => () => void
  onUpdate: (listener: (state: UpdateState) => void) => () => void
}
