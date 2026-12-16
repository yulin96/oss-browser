import CdnModule, {
  DescribeRefreshQuotaRequest,
  DescribeRefreshTaskByIdRequest,
  DescribeRefreshTasksRequest,
  DescribeUserDomainsRequest,
  RefreshObjectCachesRequest
} from '@alicloud/cdn20180510'
import { $OpenApiUtil } from '@alicloud/openapi-core'
import RamClient, {
  CreateAccessKeyRequest,
  CreateUserRequest,
  DeleteAccessKeyRequest,
  DeleteUserRequest,
  DetachPolicyFromUserRequest,
  ListAccessKeysRequest,
  ListPoliciesForUserRequest,
  ListUsersRequest,
  UpdateUserRequest
} from '@alicloud/ram20150501'
import StsClient from '@alicloud/sts20150401'
import OSS from 'ali-oss'
import { dataDirectory } from './bridge'
import mime from 'mime'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, type Dirent, type Stats } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { DEFAULT_APP_SETTINGS, validateAppSettings } from '../shared/app-settings'
import { countObjectGroups } from '../shared/object-groups'
import { writeJsonFileAtomic } from './atomic-json-file'
import type {
  AppSettings,
  AuthConfig,
  BucketInfo,
  BucketStorageStat,
  CacheRefreshRequest,
  CacheRefreshQuota,
  CacheRefreshTask,
  CdnDomainInfo,
  ImageDimensions,
  MultipartUploadInfo,
  MultipartAbortResult,
  ObjectDetails,
  ObjectHeaderChanges,
  ObjectInfo,
  ObjectListResult,
  ObjectScanResult,
  PermissionProbeItem,
  RamAccessKey,
  RamUser,
  TransferItem,
  UploadConflict,
  UploadOptions,
  UploadPreparation
} from '../shared/types'

function requireNewMarker(seen: Set<string>, marker?: string): string {
  if (!marker || seen.has(marker)) throw new Error('服务器返回无效的分页信息，请刷新后重试')
  seen.add(marker)
  return marker
}

type TransferReporter = (item: TransferItem) => void
type OssClient = InstanceType<typeof OSS>
type TransferDirection = TransferItem['direction']
interface UploadEntry {
  localPath: string
  relativePath: string
  isDirectory: boolean
  name: string
}
interface UploadTarget {
  key: string
  localPath: string
}
interface PreparedUpload {
  generation: number
  bucket: string
  prefix: string
  paths: string[]
  entries: UploadEntry[]
  conflictNames: Set<string>
  previewTokens: string[]
}
interface DownloadRange {
  start: number
  end: number
}
interface DownloadCheckpoint {
  version: 2
  identity: string
  directory: string
  total: number
  etag: string
  partSize: number
  completed: DownloadRange[]
}
interface UploadCheckpoint {
  file: string
  name: string
  fileSize: number
  partSize: number
  uploadId: string
  doneParts: { number: number; etag: string }[]
  localFile: { mtimeMs: number; ctimeMs: number }
}
interface DownloadDiscovery {
  objects: Array<{ name: string; relativePath: string }>
  directories: string[]
}
type TransferBatch = {
  id: string
  direction: TransferDirection
  total: number
  done: number
  failed: Set<string>
  cancelled: boolean
  hidden: boolean
}
type ActiveTransfer = Omit<TransferItem, 'batchId' | 'batchTotal' | 'batchDone'> & {
  generation: number
  batch: TransferBatch
  cancelRequested: boolean
  pauseRequested: boolean
  cancelOperation: () => void
  lastProgressReportAt: number
  clearUploadCheckpoint?: () => Promise<void>
  clearUploadCheckpointRequested?: boolean
  uploadTarget?: UploadTarget
}

export class OssService {
  private auth: AuthConfig | null = null
  private settings: AppSettings = { ...DEFAULT_APP_SETTINGS }
  private readonly activeTransfers = new Map<string, ActiveTransfer>()
  private readonly transferBatches = new Map<string, TransferBatch>()
  private readonly retryTransfers = new Map<
    string,
    { direction: TransferDirection; run: () => Promise<void>; transfer: ActiveTransfer }
  >()
  private readonly localMediaPreviews = new Map<string, { localPath: string; expiresAt: number }>()
  private readonly remoteObjectPreviews = new Map<
    string,
    { url: string; headUrl: string; expiresAt: number }
  >()
  private readonly preparedUploads = new Map<string, PreparedUpload>()
  private readonly pausedDirections = new Set<TransferDirection>()
  private readonly pauseWaiters: Record<TransferDirection, Array<() => void>> = {
    upload: [],
    download: []
  }
  private transferGeneration = 0
  private readonly transferSlots: Record<TransferDirection, number> = { upload: 0, download: 0 }
  private readonly slotWaiters: Record<TransferDirection, Array<() => void>> = {
    upload: [],
    download: []
  }
  private readonly bucketRegions = new Map<string, string>()
  private readonly activeDownloadPaths = new Set<string>()
  private readonly uploadTargets = new Map<string, UploadTarget>()
  private readonly pendingTextSaves = new Map<string, Promise<string>>()

  previewOrigin = ''

  constructor(
    private readonly reportTransfer: TransferReporter,
    private readonly confirmDownloadOverwrite?: (paths: string[]) => Promise<boolean>
  ) {}

  async connect(config: AuthConfig): Promise<BucketInfo[]> {
    this.resetActiveTransfers()
    const generation = this.transferGeneration
    this.preparedUploads.clear()
    this.localMediaPreviews.clear()
    this.remoteObjectPreviews.clear()
    this.auth = config
    try {
      if (config.presetPath) {
        const { bucket, prefix } = this.parseOssPath(config.presetPath)
        if (config.endpointMode === 'public') {
          try {
            const buckets = await this.listBuckets()
            this.assertCurrentSession(generation)
            const matchedBucket = buckets.find((item) => item.name === bucket)
            if (matchedBucket?.region) this.bucketRegions.set(bucket, matchedBucket.region)
          } catch {
            this.assertCurrentSession(generation)
            await this.discoverPublicBucketRegion(bucket)
          }
        }
        await this.bucketClient(bucket).list({ prefix, 'max-keys': 1 })
        this.assertCurrentSession(generation)
        return [{ name: bucket, region: this.bucketRegions.get(bucket) || '' }]
      }
      const buckets = await this.listBuckets()
      this.assertCurrentSession(generation)
      return buckets
    } catch (error) {
      if (generation !== this.transferGeneration) throw error
      this.auth = null
      this.bucketRegions.clear()
      throw error
    }
  }

  disconnect(): void {
    this.resetActiveTransfers()
    this.auth = null
    this.bucketRegions.clear()
    this.preparedUploads.clear()
    this.localMediaPreviews.clear()
    this.remoteObjectPreviews.clear()
  }

  setSecure(secure: boolean): void {
    if (!this.auth) throw new Error('请先登录')
    this.auth.secure = secure
  }

  setCdnCredentials(credentials?: AuthConfig['cdnCredentials']): void {
    if (!this.auth) throw new Error('请先登录')
    this.auth.cdnCredentials = credentials
  }

  updateSettings(settings: AppSettings): void {
    this.settings = validateAppSettings(settings)
    this.wakeTransferSlots('upload')
    this.wakeTransferSlots('download')
  }

  getUploadConflictPolicy(): AppSettings['uploadConflictPolicy'] {
    return this.settings.uploadConflictPolicy
  }

  async probePermissions(): Promise<PermissionProbeItem[]> {
    if (!this.auth) throw new Error('请先登录')
    const probe = async (
      service: PermissionProbeItem['service'],
      permission: string,
      task: () => Promise<string | undefined>
    ): Promise<PermissionProbeItem> => {
      try {
        return { service, permission, status: 'accessible', detail: await task() }
      } catch (error) {
        const value = error as { code?: string; name?: string; message?: string }
        const message = value.code || value.name || value.message || String(error)
        const denied = /AccessDenied|Forbidden|NoPermission|Unauthorized/i.test(message)
        return { service, permission, status: denied ? 'denied' : 'error', detail: message }
      }
    }

    return Promise.all([
      probe('OSS', 'oss:ListBuckets', async () => {
        const result = await this.client().listBuckets()
        return `${result.buckets?.length || 0}`
      }),
      probe('CDN', 'cdn:DescribeUserDomains', async () => {
        return this.probeCdnDomains()
      }),
      probe('RAM', 'ram:ListUsers', async () => {
        const result = await this.ramClient().listUsers(new ListUsersRequest({ maxItems: 1 }))
        return `${result.body?.users?.user?.length || 0}`
      }),
      probe('STS', 'sts:GetCallerIdentity', async () => {
        const result = await this.stsClient().getCallerIdentity()
        return result.body?.identityType || result.body?.arn
      })
    ])
  }

  async listRamUsers(): Promise<RamUser[]> {
    const generation = this.transferGeneration
    const client = this.ramClient()
    const users: RamUser[] = []
    const seen = new Set<string>()
    let marker: string | undefined
    do {
      const { body } = await client.listUsers(new ListUsersRequest({ marker, maxItems: 1000 }))
      this.assertCurrentSession(generation)
      for (const user of body?.users?.user || []) {
        users.push({
          userName: user.userName || '',
          displayName: user.displayName,
          comments: user.comments,
          createDate: user.createDate
        })
      }
      marker = body?.isTruncated ? requireNewMarker(seen, body.marker) : undefined
    } while (marker)
    return users
  }

  async saveRamUser(
    userName: string,
    displayName: string,
    comments: string,
    originalName?: string
  ): Promise<void> {
    const client = this.ramClient()
    if (originalName) {
      await client.updateUser(
        new UpdateUserRequest({
          userName: originalName,
          newUserName: userName,
          newDisplayName: displayName,
          newComments: comments
        })
      )
    } else {
      await client.createUser(new CreateUserRequest({ userName, displayName, comments }))
    }
  }

  async listRamAccessKeys(userName: string): Promise<RamAccessKey[]> {
    const response = await this.ramClient().listAccessKeys(new ListAccessKeysRequest({ userName }))
    return (response.body?.accessKeys?.accessKey || []).map((key) => ({
      accessKeyId: key.accessKeyId || '',
      status: key.status,
      createDate: key.createDate
    }))
  }

  async createRamAccessKey(userName: string): Promise<RamAccessKey> {
    const response = await this.ramClient().createAccessKey(
      new CreateAccessKeyRequest({ userName })
    )
    const key = response.body?.accessKey
    if (!key?.accessKeyId || !key.accessKeySecret) throw new Error('RAM 未返回完整的 AccessKey')
    return {
      accessKeyId: key.accessKeyId,
      accessKeySecret: key.accessKeySecret,
      status: key.status,
      createDate: key.createDate
    }
  }

  async removeRamAccessKey(userName: string, accessKeyId: string): Promise<void> {
    await this.ramClient().deleteAccessKey(
      new DeleteAccessKeyRequest({ userName, userAccessKeyId: accessKeyId })
    )
  }

  async removeRamUser(userName: string): Promise<void> {
    const generation = this.transferGeneration
    const client = this.ramClient()
    const policies = await client.listPoliciesForUser(new ListPoliciesForUserRequest({ userName }))
    this.assertCurrentSession(generation)
    for (const policy of policies.body?.policies?.policy || []) {
      if (policy.policyName && policy.policyType) {
        this.assertCurrentSession(generation)
        await client.detachPolicyFromUser(
          new DetachPolicyFromUserRequest({
            userName,
            policyName: policy.policyName,
            policyType: policy.policyType
          })
        )
      }
    }
    this.assertCurrentSession(generation)
    for (const key of await this.listRamAccessKeys(userName)) {
      this.assertCurrentSession(generation)
      await this.removeRamAccessKey(userName, key.accessKeyId)
    }
    this.assertCurrentSession(generation)
    await client.deleteUser(new DeleteUserRequest({ userName }))
  }

  async listBuckets(): Promise<BucketInfo[]> {
    const generation = this.transferGeneration
    const client = this.client()
    const buckets: BucketInfo[] = []
    const seen = new Set<string>()
    let marker: string | undefined
    do {
      const result = await client.listBuckets(marker ? { marker } : {})
      this.assertCurrentSession(generation)
      for (const { name, region, creationDate, storageClass } of result.buckets || []) {
        buckets.push({ name, region, creationDate, storageClass })
      }
      marker = result.isTruncated ? requireNewMarker(seen, result.nextMarker) : undefined
    } while (marker)
    this.bucketRegions.clear()
    for (const bucket of buckets) {
      if (bucket.region) this.bucketRegions.set(bucket.name, bucket.region)
    }
    return buckets
  }

  async getBucketStorageStat(name: string): Promise<BucketStorageStat> {
    const client = this.bucketClient(name) as unknown as {
      getBucketStat: (
        bucket: string,
        options: Record<string, never>
      ) => Promise<{ stat: Record<string, string | number | undefined> }>
    }
    const { stat: bucketStat } = await client.getBucketStat(name, {})
    const numberValue = (...keys: string[]): number => {
      const value = keys.map((key) => bucketStat[key]).find((item) => item !== undefined)
      return Number(value || 0)
    }

    return {
      storage: numberValue('Storage'),
      objectCount: numberValue('ObjectCount'),
      standardStorage: numberValue('StandardStorage'),
      standardObjectCount: numberValue('StandardObjectCount'),
      infrequentAccessStorage: numberValue(
        'InfrequentAccessRealStorage',
        'InfrequentAccessStorage'
      ),
      infrequentAccessObjectCount: numberValue('InfrequentAccessObjectCount'),
      archiveStorage: numberValue('ArchiveRealStorage', 'ArchiveStorage'),
      archiveObjectCount: numberValue('ArchiveObjectCount'),
      coldArchiveStorage: numberValue('ColdArchiveRealStorage', 'ColdArchiveStorage'),
      coldArchiveObjectCount: numberValue('ColdArchiveObjectCount'),
      deepColdArchiveStorage: numberValue('DeepColdArchiveRealStorage', 'DeepColdArchiveStorage'),
      deepColdArchiveObjectCount: numberValue('DeepColdArchiveObjectCount'),
      lastModifiedTime: numberValue('LastModifiedTime')
    }
  }

  async createBucket(name: string, region: string, acl: string): Promise<void> {
    const client = this.client(undefined, region) as unknown as {
      putBucket: (name: string, options: Record<string, string>) => Promise<unknown>
    }
    await client.putBucket(name, { acl })
  }

  async getBucketAcl(name: string): Promise<string> {
    const result = await this.bucketClient(name).getBucketACL(name)
    return result.acl
  }

  async removeBucket(name: string): Promise<void> {
    await this.bucketClient(name).deleteBucket(name)
  }

  async setBucketAcl(name: string, acl: string): Promise<void> {
    await this.bucketClient(name).putBucketACL(name, acl)
  }

  async listObjects(bucket: string, prefix: string, marker?: string): Promise<ObjectListResult> {
    return this.listObjectPage(bucket, prefix, marker, this.settings.listPageSize)
  }

  async scanObjects(
    bucket: string,
    prefix: string,
    marker?: string,
    keyword?: string
  ): Promise<ObjectScanResult> {
    const page = await this.listObjectPage(bucket, prefix, marker, 1000)
    const normalizedKeyword = keyword?.trim().toLocaleLowerCase()
    const groupCounts = normalizedKeyword ? undefined : countObjectGroups(page.objects)
    const directories = groupCounts
      ? groupCounts.directories || 0
      : page.objects.reduce((count, item) => count + Number(item.isDirectory), 0)
    return {
      matches: normalizedKeyword
        ? page.objects.filter((item) =>
            item.displayName.toLocaleLowerCase().includes(normalizedKeyword)
          )
        : [],
      directories,
      files: page.objects.length - directories,
      groupCounts,
      nextMarker: page.nextMarker,
      isTruncated: page.isTruncated
    }
  }

  private async listObjectPage(
    bucket: string,
    prefix: string,
    marker: string | undefined,
    maxKeys: number
  ): Promise<ObjectListResult> {
    const result = await this.bucketClient(bucket).list({
      prefix,
      delimiter: '/',
      marker,
      'max-keys': maxKeys
    })
    const directories: ObjectInfo[] = (result.prefixes || []).map((name) => ({
      name,
      displayName: name.slice(prefix.length).replace(/\/$/, ''),
      size: 0,
      isDirectory: true
    }))
    const files: ObjectInfo[] = (result.objects || [])
      .filter((object) => object.name !== prefix)
      .map((object) => ({
        name: object.name,
        displayName: object.name.slice(prefix.length),
        size: object.size,
        lastModified: object.lastModified,
        etag: object.etag,
        storageClass: object.storageClass,
        isDirectory: object.name.endsWith('/'),
        restoreInfo: object.restoreInfo
      }))

    return {
      objects: [...directories, ...files],
      nextMarker: result.nextMarker,
      isTruncated: Boolean(result.isTruncated)
    }
  }

  async createFolder(bucket: string, path: string): Promise<void> {
    await this.bucketClient(bucket).put(path.endsWith('/') ? path : `${path}/`, Buffer.alloc(0))
  }

  async removeObjects(bucket: string, names: string[]): Promise<void> {
    const client = this.bucketClient(bucket)
    const expanded: string[] = []
    for (const name of names) {
      if (name.endsWith('/')) {
        for (const key of await this.listAllObjectNames(client, name)) expanded.push(key)
      } else expanded.push(name)
    }
    await this.deleteObjectNames(client, expanded)
  }

  async copyObject(bucket: string, source: string, target: string): Promise<void> {
    const client = this.bucketClient(bucket)
    await this.copyObjectSnapshot(client, source, target)
  }

  async moveObject(bucket: string, source: string, target: string): Promise<void> {
    const client = this.bucketClient(bucket)
    const sourceNames = await this.copyObjectSnapshot(client, source, target)
    await this.deleteObjectNames(client, sourceNames)
  }

  private async copyObjectSnapshot(
    client: OssClient,
    source: string,
    target: string
  ): Promise<string[]> {
    if (source === target) throw new Error('源路径和目标路径不能相同')
    if (source.endsWith('/') && target.startsWith(source)) {
      throw new Error('目标目录不能位于源目录内部')
    }
    try {
      if (!source.endsWith('/')) {
        await client.copy(target, source, {
          headers: { 'x-oss-forbid-overwrite': 'true' }
        })
        return [source]
      }
      const names = await this.listAllObjectNames(client, source)
      for (const name of names)
        await client.copy(`${target}${name.slice(source.length)}`, name, {
          headers: { 'x-oss-forbid-overwrite': 'true' }
        })
      return names
    } catch (error) {
      if ((error as { code?: string }).code === 'FileAlreadyExists')
        throw new Error('目标对象已存在，不能覆盖')
      throw error
    }
  }

  async transferObjects(
    sourceBucket: string,
    items: ObjectInfo[],
    targetPath: string,
    move: boolean
  ): Promise<void> {
    const { bucket: targetBucket, prefix: rawTargetPrefix } = this.parseOssPath(targetPath)
    const targetPrefix =
      rawTargetPrefix && !rawTargetPrefix.endsWith('/') ? `${rawTargetPrefix}/` : rawTargetPrefix
    const sourceClient = this.bucketClient(sourceBucket)
    const targetClient = this.bucketClient(targetBucket)
    const copiedSourceNames: string[] = []

    try {
      for (const item of items) {
        const baseName = item.displayName.replace(/\/$/, '')
        const targetRoot = item.isDirectory
          ? `${targetPrefix}${baseName}/`
          : `${targetPrefix}${baseName}`
        if (item.isDirectory && sourceBucket === targetBucket && targetRoot.startsWith(item.name)) {
          throw new Error('目标目录不能位于源目录内部')
        }
        const sourceNames = item.isDirectory
          ? await this.listAllObjectNames(sourceClient, item.name)
          : [item.name]
        for (const sourceName of sourceNames) {
          const suffix = item.isDirectory ? sourceName.slice(item.name.length) : ''
          const targetName = item.isDirectory
            ? `${targetPrefix}${baseName}/${suffix}`
            : `${targetPrefix}${baseName}`
          if (sourceBucket === targetBucket && sourceName === targetName) {
            throw new Error('源路径和目标路径不能相同')
          }
          await targetClient.copy(targetName, sourceName, sourceBucket, {
            headers: { 'x-oss-forbid-overwrite': 'true' }
          })
        }
        if (move) for (const name of sourceNames) copiedSourceNames.push(name)
      }
    } catch (error) {
      if ((error as { code?: string }).code === 'FileAlreadyExists') {
        throw new Error('目标对象已存在，不能覆盖')
      }
      throw error
    }

    if (move) await this.deleteObjectNames(sourceClient, copiedSourceNames)
  }

  async createSymlink(bucket: string, name: string, target: string): Promise<void> {
    await this.bucketClient(bucket).putSymlink(name, target)
  }

  async restoreObjects(bucket: string, names: string[], days: number): Promise<void> {
    const client = this.bucketClient(bucket)
    for (const name of names) {
      if (!name.endsWith('/')) await client.restore(name, { Days: days, type: 'Archive' })
    }
  }

  async getObjectDetails(bucket: string, name: string): Promise<ObjectDetails> {
    const result = await this.bucketClient(bucket).head(name)
    return {
      headers: Object.fromEntries(
        Object.entries(result.res.headers || {}).map(([key, value]) => [key, String(value)])
      ),
      metadata: Object.fromEntries(
        Object.entries(result.meta || {}).map(([key, value]) => [key, String(value)])
      )
    }
  }

  async listCnameDomains(bucket: string): Promise<string[]> {
    const client = this.bucketClient(bucket) as unknown as {
      request: (params: Record<string, unknown>) => Promise<{ data: unknown }>
      parseXML: (
        data: unknown
      ) => Promise<{ Cname?: Array<{ Domain?: string }> | { Domain?: string } }>
    }
    const result = await client.request({
      method: 'GET',
      bucket,
      subres: 'cname',
      successStatuses: [200]
    })
    const parsed = await client.parseXML(result.data)
    const records = parsed.Cname
      ? Array.isArray(parsed.Cname)
        ? parsed.Cname
        : [parsed.Cname]
      : []
    return records.map((record) => record.Domain || '').filter(Boolean)
  }

  async refreshCdnCache(request: CacheRefreshRequest): Promise<string> {
    const generation = this.transferGeneration
    const domain = request.domainName.trim().toLowerCase()
    if (!domain) throw new Error('请选择 CDN 加速域名')
    const paths = request.objectPath
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (!paths.length) throw new Error('请输入要刷新的完整 URL')
    for (const path of paths) {
      let url: URL
      try {
        url = new URL(path)
      } catch {
        throw new Error(`刷新地址不是有效的完整 URL：“${path}”`)
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(`刷新地址仅支持 HTTP 或 HTTPS URL：“${path}”`)
      }
      const hostname = url.hostname.toLowerCase()
      if (hostname !== domain) {
        throw new Error(`刷新地址域名“${hostname}”与所选 CDN 域名“${request.domainName}”不一致`)
      }
    }
    const domainInfo = (await this.listCdnDomains()).find(
      (item) => item.domainName.toLowerCase() === domain
    )
    if (!domainInfo) throw new Error(`当前凭证无法管理 CDN 域名“${request.domainName}”`)

    const refresh = (
      source: 'primary' | 'dedicated'
    ): ReturnType<CdnModule['refreshObjectCaches']> =>
      this.cdnClient(source).refreshObjectCaches(
        new RefreshObjectCachesRequest({
          objectPath: request.objectPath,
          objectType: request.objectType
        })
      )
    const response = await this.runCdnDomainAction(generation, domainInfo, refresh)
    const taskId = response.body?.refreshTaskId
    if (!taskId) throw new Error('CDN 刷新请求未返回任务 ID')
    return taskId
  }

  async listCdnRefreshTasks(domainName: string, taskId?: string): Promise<CacheRefreshTask[]> {
    const generation = this.transferGeneration
    const domain = domainName.trim().toLowerCase()
    if (!domain) throw new Error('请选择 CDN 加速域名')
    const domainInfo = (await this.listCdnDomains()).find(
      (item) => item.domainName.toLowerCase() === domain
    )
    if (!domainInfo) throw new Error(`当前凭证无法管理 CDN 域名“${domainName}”`)

    return this.runCdnDomainAction(generation, domainInfo, async (source) => {
      const client = this.cdnClient(source)
      if (taskId) {
        const response = await client.describeRefreshTaskById(
          new DescribeRefreshTaskByIdRequest({ taskId })
        )
        return (response.body?.tasks || []).map((task) =>
          this.toCacheRefreshTask(domainInfo.domainName, task)
        )
      }

      const tasks: CacheRefreshTask[] = []
      for (const objectType of ['file', 'directory', 'regex']) {
        const response = await client.describeRefreshTasks(
          new DescribeRefreshTasksRequest({
            domainName: domainInfo.domainName,
            objectType,
            pageNumber: 1,
            pageSize: 100
          })
        )
        tasks.push(
          ...(response.body?.tasks?.CDNTask || []).map((task) =>
            this.toCacheRefreshTask(domainInfo.domainName, task)
          )
        )
      }
      const unique = new Map<string, CacheRefreshTask>()
      for (const task of tasks) {
        unique.set(`${task.taskId}\n${task.objectType}\n${task.objectPath}`, task)
      }
      return [...unique.values()].sort((a, b) => b.creationTime.localeCompare(a.creationTime))
    })
  }

  async getCdnRefreshQuota(domainName: string): Promise<CacheRefreshQuota> {
    const generation = this.transferGeneration
    const domain = domainName.trim().toLowerCase()
    if (!domain) throw new Error('请选择 CDN 加速域名')
    const domainInfo = (await this.listCdnDomains()).find(
      (item) => item.domainName.toLowerCase() === domain
    )
    if (!domainInfo) throw new Error(`当前凭证无法管理 CDN 域名“${domainName}”`)

    const response = await this.runCdnDomainAction(generation, domainInfo, (source) =>
      this.cdnClient(source).describeRefreshQuota(new DescribeRefreshQuotaRequest({}))
    )
    const quota = response.body
    return {
      fileQuota: quota?.urlQuota || '',
      fileRemain: quota?.urlRemain || '',
      directoryQuota: quota?.dirQuota || '',
      directoryRemain: quota?.dirRemain || '',
      regexQuota: quota?.regexQuota || '',
      regexRemain: quota?.regexRemain || ''
    }
  }

  async listCdnDomains(): Promise<CdnDomainInfo[]> {
    const sources: Array<'primary' | 'dedicated'> = ['primary']
    if (this.auth?.cdnCredentials) sources.push('dedicated')
    const results = await Promise.allSettled(
      sources.map(async (source) => ({ source, domains: await this.listCdnDomainsFor(source) }))
    )
    const primaryResult = results[0]
    const dedicatedResult = results[1]
    if (dedicatedResult?.status === 'rejected') throw dedicatedResult.reason
    if (
      primaryResult.status === 'rejected' &&
      (!dedicatedResult || !this.isPermissionDenied(primaryResult.reason))
    ) {
      throw primaryResult.reason
    }
    const successful = results.filter(
      (
        result
      ): result is PromiseFulfilledResult<{
        source: 'primary' | 'dedicated'
        domains: string[]
      }> => result.status === 'fulfilled'
    )
    if (!successful.length) {
      const messages = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => this.errorMessage(result.reason))
      throw new Error(messages.join('；') || '无法读取 CDN 加速域名')
    }
    const domains = new Map<string, CdnDomainInfo>()
    for (const result of successful) {
      for (const domainName of result.value.domains) {
        const key = domainName.toLowerCase()
        const existing = domains.get(key)
        if (existing) existing.credentialSources.push(result.value.source)
        else {
          domains.set(key, {
            domainName,
            credentialSources: [result.value.source]
          })
        }
      }
    }
    return [...domains.values()].sort((a, b) => a.domainName.localeCompare(b.domainName))
  }

  private async runCdnDomainAction<T>(
    generation: number,
    domainInfo: CdnDomainInfo,
    action: (source: 'primary' | 'dedicated') => Promise<T>
  ): Promise<T> {
    const preferredSource = domainInfo.credentialSources.includes('dedicated')
      ? 'dedicated'
      : 'primary'
    this.assertCurrentSession(generation)
    try {
      return await action(preferredSource)
    } catch (error) {
      const canRetryPrimary =
        preferredSource === 'dedicated' &&
        domainInfo.credentialSources.includes('primary') &&
        this.isPermissionDenied(error)
      if (!canRetryPrimary) throw error
      this.assertCurrentSession(generation)
      return action('primary')
    }
  }

  private toCacheRefreshTask(
    domainName: string,
    task: {
      taskId?: string
      objectPath?: string
      objectType?: string
      status?: string
      process?: string
      creationTime?: string
      description?: string
    }
  ): CacheRefreshTask {
    const objectType = task.objectType?.toLowerCase()
    return {
      taskId: task.taskId || '',
      domainName,
      objectPath: task.objectPath || '',
      objectType:
        objectType === 'directory' ? 'Directory' : objectType === 'regex' ? 'Regex' : 'File',
      status: task.status || 'Pending',
      process: task.process || '',
      creationTime: task.creationTime || '',
      description: task.description || ''
    }
  }

  private async probeCdnDomains(): Promise<string | undefined> {
    const sources: Array<'primary' | 'dedicated'> = ['primary']
    if (this.auth?.cdnCredentials) sources.push('dedicated')
    const results = await Promise.allSettled(
      sources.map(async (source) => {
        const response = await this.cdnClient(source).describeUserDomains(
          new DescribeUserDomainsRequest({ pageNumber: 1, pageSize: 1 })
        )
        return response.body?.totalCount || 0
      })
    )
    const primaryResult = results[0]
    const dedicatedResult = results[1]
    if (dedicatedResult?.status === 'rejected') throw dedicatedResult.reason
    if (
      primaryResult.status === 'rejected' &&
      (!dedicatedResult || !this.isPermissionDenied(primaryResult.reason))
    ) {
      throw primaryResult.reason
    }
    return undefined
  }

  private async listCdnDomainsFor(source: 'primary' | 'dedicated'): Promise<string[]> {
    const domains: string[] = []
    let pageNumber = 1
    let totalCount = 0
    let fetchedCount = 0
    do {
      const response = await this.cdnClient(source).describeUserDomains(
        new DescribeUserDomainsRequest({ pageNumber, pageSize: 50 })
      )
      const body = response.body
      const pageData = body?.domains?.pageData || []
      fetchedCount += pageData.length
      domains.push(
        ...pageData
          .filter((item) => item.domainStatus === 'online')
          .map((item) => item.domainName || '')
          .filter(Boolean)
      )
      totalCount = body?.totalCount || 0
      pageNumber += 1
    } while (fetchedCount < totalCount)
    return domains
  }

  private cdnClient(source: 'primary' | 'dedicated' = 'primary'): CdnModule {
    if (!this.auth) throw new Error('请先登录')
    const credentials = source === 'dedicated' ? this.auth.cdnCredentials : this.auth
    if (!credentials) throw new Error('未配置 CDN 凭证')
    const CdnClient = (CdnModule as unknown as { default: typeof CdnModule }).default
    return new CdnClient(
      new $OpenApiUtil.Config({
        accessKeyId: credentials.accessKeyId,
        accessKeySecret: credentials.accessKeySecret,
        securityToken: source === 'primary' ? this.auth.stsToken : undefined,
        endpoint: 'cdn.aliyuncs.com'
      })
    )
  }

  private errorMessage(error: unknown): string {
    const value = error as { code?: string; name?: string; message?: string }
    return value.code || value.name || value.message || String(error)
  }

  private isPermissionDenied(error: unknown): boolean {
    return /AccessDenied|Forbidden|NoPermission|Unauthorized/i.test(this.errorMessage(error))
  }

  async setObjectAcl(bucket: string, name: string, acl: string): Promise<void> {
    await this.bucketClient(bucket).putACL(name, acl)
  }

  async isObjectPublic(bucket: string, name: string): Promise<boolean> {
    const url = new URL(this.signedUrl(bucket, name, 60))
    url.search = ''
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000)
      })
      return response.ok
    } catch {
      return false
    }
  }

  async setObjectHeaders(
    bucket: string,
    name: string,
    headers: ObjectHeaderChanges
  ): Promise<void> {
    const client = this.bucketClient(bucket)
    const current = await client.head(name)
    const responseHeaders = Object.fromEntries(
      Object.entries(current.res.headers || {}).map(([key, value]) => [key.toLowerCase(), value])
    )
    const preservedHeaders = this.preservedObjectHeaders(responseHeaders)
    for (const [key, value] of Object.entries(headers)) {
      if (value === null) delete preservedHeaders[key.toLowerCase()]
      else preservedHeaders[key.toLowerCase()] = value
    }
    const etag = responseHeaders.etag
    if (!etag) throw new Error('OSS 未返回对象 ETag，无法安全更新 HTTP 头')
    await client.copy(name, name, {
      meta: current.meta || {},
      headers: { ...preservedHeaders, 'If-Match': String(etag) }
    })
  }

  signedUrl(bucket: string, name: string, expires: number, process?: string): string {
    return this.bucketClient(bucket).signatureUrl(name, { expires, process })
  }

  signedUrls(bucket: string, names: string[], expires: number): string[] {
    if (
      !Array.isArray(names) ||
      !names.length ||
      !names.every((name) => typeof name === 'string' && name)
    ) {
      throw new Error('请选择要生成链接的文件')
    }
    if (!Number.isSafeInteger(expires) || expires < 1) throw new Error('请输入有效的链接有效期')
    const client = this.bucketClient(bucket)
    return names.map((name) => client.signatureUrl(name, { expires }))
  }

  defaultObjectDomain(bucket: string): string {
    return new URL(this.signedUrl(bucket, '', 60)).host
  }

  prepareObjectPreview(bucket: string, name: string): string {
    const token = randomUUID()
    const client = this.bucketClient(bucket)
    this.remoteObjectPreviews.set(token, {
      url: client.signatureUrl(name, { expires: 900 }),
      headUrl: client.signatureUrl(name, { expires: 900, method: 'HEAD' }),
      expiresAt: Date.now() + 15 * 60 * 1000
    })
    return `${this.previewOrigin}/object/${token}`
  }

  resolveObjectPreview(token: string, method = 'GET'): string | undefined {
    const preview = this.remoteObjectPreviews.get(token)
    if (!preview) return undefined
    if (preview.expiresAt <= Date.now()) {
      this.remoteObjectPreviews.delete(token)
      return undefined
    }
    return method === 'HEAD' ? preview.headUrl : preview.url
  }

  discardObjectPreview(token: string): void {
    this.remoteObjectPreviews.delete(token)
  }

  async getImageDimensions(bucket: string, name: string): Promise<ImageDimensions> {
    const result = await this.bucketClient(bucket).get(name, { process: 'image/info' })
    const info = JSON.parse(result.content.toString('utf8')) as {
      ImageWidth?: { value?: string }
      ImageHeight?: { value?: string }
    }
    const width = Number(info.ImageWidth?.value)
    const height = Number(info.ImageHeight?.value)
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new Error('OSS 未返回有效的图片分辨率')
    }
    return { width, height }
  }

  async readText(bucket: string, name: string): Promise<{ content: string; etag: string }> {
    const result = await this.bucketClient(bucket).get(name)
    const etag = result.res.headers.etag
    if (!etag) throw new Error('OSS 未返回对象 ETag，无法安全编辑文本')
    return { content: result.content.toString('utf8'), etag: String(etag) }
  }

  async saveText(bucket: string, name: string, content: string, etag: string): Promise<string> {
    const client = this.bucketClient(bucket)
    const generation = this.transferGeneration
    const key = JSON.stringify([this.auth?.endpoint, bucket, name])
    const save = async (): Promise<string> => {
      this.assertCurrentSession(generation)
      const current = await client.head(name)
      this.assertCurrentSession(generation)
      if (String(current.res.headers.etag || '') !== etag) {
        throw new Error('对象已被其他位置修改，请重新打开后再保存')
      }
      const result = await client.put(name, Buffer.from(content, 'utf8'), {
        meta: current.meta || {},
        headers: this.preservedObjectHeaders(current.res.headers || {})
      })
      const nextEtag = result.res.headers.etag
      if (!nextEtag) throw new Error('文本已保存，但 OSS 未返回新的对象 ETag')
      return String(nextEtag)
    }
    const previous = this.pendingTextSaves.get(key) ?? Promise.resolve()
    const task = previous.then(save, save)
    this.pendingTextSaves.set(key, task)
    try {
      return await task
    } finally {
      if (this.pendingTextSaves.get(key) === task) this.pendingTextSaves.delete(key)
    }
  }

  async listMultipart(bucket: string): Promise<MultipartUploadInfo[]> {
    const client = this.bucketClient(bucket)
    const uploads: MultipartUploadInfo[] = []
    const generation = this.transferGeneration
    const seen = new Set<string>()
    let keyMarker: string | undefined
    let uploadIdMarker: string | undefined
    do {
      const result = await client.listUploads({
        'max-uploads': 1000,
        'key-marker': keyMarker,
        'upload-id-marker': uploadIdMarker
      })
      this.assertCurrentSession(generation)
      uploads.push(
        ...(result.uploads || []).map((upload) => ({
          name: upload.name,
          uploadId: upload.uploadId,
          initiated: upload.initiated
        }))
      )
      if (!result.isTruncated) break
      keyMarker = result.nextKeyMarker
      uploadIdMarker = result.nextUploadIdMarker
      requireNewMarker(
        seen,
        keyMarker || uploadIdMarker ? JSON.stringify([keyMarker, uploadIdMarker]) : undefined
      )
    } while (keyMarker || uploadIdMarker)
    return uploads
  }

  async abortMultipartBatch(
    bucket: string,
    uploads: MultipartUploadInfo[]
  ): Promise<MultipartAbortResult> {
    const cutoff = Date.now() - 60 * 60 * 1000
    const client = this.bucketClient(bucket)
    const requested = new Set(
      uploads.map((upload) => JSON.stringify([upload.name, upload.uploadId]))
    )
    const current = await this.listMultipart(bucket)
    const eligible = current.filter(
      (upload) =>
        requested.has(JSON.stringify([upload.name, upload.uploadId])) &&
        Number.isFinite(Date.parse(upload.initiated || '')) &&
        Date.parse(upload.initiated!) < cutoff
    )
    const result: MultipartAbortResult = {
      aborted: 0,
      skipped: requested.size - eligible.length,
      failed: []
    }
    await this.runPool(eligible, 3, async (upload) => {
      try {
        await client.abortMultipartUpload(upload.name, upload.uploadId)
        result.aborted += 1
      } catch (error) {
        if (this.isMissingUpload(error)) result.skipped += 1
        else result.failed.push({ ...upload, error: this.transferErrorMessage(error) })
      }
    })
    return result
  }

  async abortMultipart(bucket: string, name: string, uploadId: string): Promise<void> {
    await this.bucketClient(bucket).abortMultipartUpload(name, uploadId)
  }

  async findUploadConflicts(
    bucket: string,
    prefix: string,
    paths: string[]
  ): Promise<UploadPreparation> {
    const generation = this.transferGeneration
    const entries = await this.prepareUploadEntries(prefix, paths)
    this.assertCurrentSession(generation)
    const files = entries.filter((entry) => !entry.isDirectory)
    const client = this.bucketClient(bucket)
    const conflictNames = new Set<string>()
    const directFiles: UploadEntry[] = []
    const directoryTargets = new Map<string, Set<string>>()
    for (const file of files) {
      const separatorIndex = file.relativePath.indexOf(sep)
      if (separatorIndex === -1) {
        directFiles.push(file)
        continue
      }
      const rootName = file.relativePath.slice(0, separatorIndex)
      const rootPrefix = `${prefix}${rootName}/`
      const group = directoryTargets.get(rootPrefix) || new Set<string>()
      group.add(file.name)
      directoryTargets.set(rootPrefix, group)
    }

    const conflictConcurrency = Math.min(10, Math.max(2, this.settings.maxUploadJobs * 2))
    const checks: Array<() => Promise<void>> = directFiles.map((file) => async () => {
      const result = await client.list({ prefix: file.name, 'max-keys': 1 })
      if ((result.objects || []).some((object) => object.name === file.name)) {
        conflictNames.add(file.name)
      }
    })
    for (const [rootPrefix, pendingNames] of directoryTargets) {
      checks.push(async () => {
        for await (const names of this.listObjectNamePages(client, rootPrefix)) {
          for (const name of names) {
            if (pendingNames.delete(name)) conflictNames.add(name)
          }
          if (!pendingNames.size) break
        }
      })
    }
    await this.runPool(checks, conflictConcurrency, async (check) => {
      this.assertCurrentSession(generation)
      await check()
    })
    this.assertCurrentSession(generation)
    const previewTokens: string[] = []
    const conflicts = files.flatMap((file) => {
      if (!conflictNames.has(file.name)) return []
      const conflict: UploadConflict = { name: file.name, displayName: file.relativePath }
      const image = /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)
      if (image || /\.(mp4|mov|mkv|webm|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(file.name)) {
        const previewToken = randomUUID()
        previewTokens.push(previewToken)
        this.localMediaPreviews.set(previewToken, {
          localPath: file.localPath,
          expiresAt: Date.now() + 60 * 60 * 1000
        })
        conflict.previewType = image ? 'image' : 'video'
        conflict.existingPreviewUrl = client.signatureUrl(
          file.name,
          image
            ? { expires: 300, process: 'image/resize,m_lfit,w_480,h_320/quality,q_80' }
            : { expires: 3600 }
        )
        conflict.incomingPreviewUrl = `${this.previewOrigin}/upload/${previewToken}`
      }
      return [conflict]
    })
    const id = randomUUID()
    this.preparedUploads.set(id, {
      generation,
      bucket,
      prefix,
      paths: [...paths],
      entries,
      conflictNames,
      previewTokens
    })
    return { id, conflicts }
  }

  discardUploadPreparation(id: string): void {
    for (const token of this.preparedUploads.get(id)?.previewTokens || []) {
      this.localMediaPreviews.delete(token)
    }
    this.preparedUploads.delete(id)
  }

  resolveLocalMediaPreview(token: string): string | undefined {
    const preview = this.localMediaPreviews.get(token)
    if (!preview) return undefined
    if (preview.expiresAt <= Date.now()) {
      this.localMediaPreviews.delete(token)
      return undefined
    }
    return preview.localPath
  }

  async upload(
    bucket: string,
    prefix: string,
    paths: string[],
    options: UploadOptions = {},
    onBatchCreated?: (batchId: string) => void
  ): Promise<boolean> {
    const generation = this.transferGeneration
    const skippedNames = new Set(options.skipNames || [])
    const prepared = options.preparationId
      ? this.preparedUploads.get(options.preparationId)
      : undefined
    if (options.preparationId) this.discardUploadPreparation(options.preparationId)
    if (options.preparationId && (!prepared || prepared.generation !== generation)) {
      throw new Error('上传准备结果已失效，请重新选择上传内容')
    }
    if (
      prepared &&
      (prepared.bucket !== bucket ||
        prepared.prefix !== prefix ||
        prepared.paths.length !== paths.length ||
        prepared.paths.some((path, index) => path !== paths[index]))
    ) {
      throw new Error('上传准备结果与当前任务不匹配')
    }
    const entries = prepared?.entries || (await this.prepareUploadEntries(prefix, paths))
    if (generation !== this.transferGeneration) return false
    const files = entries.filter((file) => !skippedNames.has(file.name))
    if (!files.length) return true
    const targets = new Map(
      files.map((file) => [
        file.name,
        {
          key: JSON.stringify([this.auth?.endpoint, this.auth?.accessKeyId, bucket, file.name]),
          localPath: file.localPath
        }
      ])
    )
    for (const [name, target] of targets) {
      const existing = this.uploadTargets.get(target.key)
      if (existing) {
        throw new Error(
          existing.localPath === target.localPath
            ? `该文件已有上传任务：${name}`
            : `目标已有其他上传任务，请等待其结束后重新检查同名文件：${name}`
        )
      }
    }
    for (const target of targets.values()) this.uploadTargets.set(target.key, target)
    const batch = this.newTransferBatch('upload', files.length)

    const uploadEntry = async ({ localPath, isDirectory, name }: UploadEntry): Promise<void> => {
      if (batch.cancelled || generation !== this.transferGeneration) return
      const transfer = this.newTransfer('upload', name, batch)
      transfer.uploadTarget = targets.get(name)
      const client = this.bucketClient(bucket, 0)
      const headers =
        prepared && !prepared.conflictNames.has(name)
          ? { 'x-oss-forbid-overwrite': 'true' }
          : undefined
      if (isDirectory) {
        targets.delete(name)
        await this.runControlledTransfer(transfer, client, async () => {
          await this.retryUpload(transfer, () => client.put(name, Buffer.alloc(0), { headers }))
        })
        return
      }
      const checkpointPath = this.checkpointPath(bucket, name, localPath)
      transfer.clearUploadCheckpoint = () => rm(checkpointPath, { force: true })
      targets.delete(name)
      await this.runControlledTransfer(transfer, client, async () => {
        const fileStat = await stat(localPath)
        this.assertCurrentSession(generation)
        const fileSize = fileStat.size
        const reportBytes = (bytes: number): void => {
          if (
            transfer.status !== 'running' ||
            transfer.cancelRequested ||
            transfer.pauseRequested ||
            transfer.batch.cancelled
          )
            return
          this.updateTransfer(transfer, fileSize ? Math.min(bytes / fileSize, 0.99) : 0, 'running')
        }
        let missingSessionRestarted = false
        await this.retryUpload(transfer, async () => {
          const current = await stat(localPath)
          if (
            current.size !== fileSize ||
            current.mtimeMs !== fileStat.mtimeMs ||
            current.ctimeMs !== fileStat.ctimeMs
          ) {
            throw new Error('本地文件在上传期间发生变化，请清理断点后重试')
          }
          if (fileSize <= this.settings.partSizeMb * 1024 * 1024) {
            const stream = this.uploadProgressStream(createReadStream(localPath), reportBytes)
            transfer.cancelOperation = () => {
              const error = new Error('cancel')
              error.name = 'CancelError'
              stream.destroy(error)
            }
            try {
              await client.putStream(name, stream, {
                contentLength: fileSize,
                mime: mime.getType(localPath) || undefined,
                headers
              })
              return
            } catch (error) {
              if (
                headers &&
                error &&
                typeof error === 'object' &&
                'code' in error &&
                error.code === 'FileAlreadyExists'
              ) {
                throw new Error(
                  '目标对象已存在，未覆盖；此前上传的响应可能丢失，请核实远端文件后重试'
                )
              }
              throw error
            } finally {
              stream.destroy()
            }
          }
          let checkpoint = await this.readUploadCheckpoint(
            checkpointPath,
            name,
            localPath,
            fileStat
          )
          for (let attempt = 0; ; attempt += 1) {
            this.assertCurrentSession(generation)
            const multipartClient = this.bucketClient(bucket, 0)
            transfer.cancelOperation = () => multipartClient.cancel()
            let acceptingProgress = true
            let checkpointWrite = Promise.resolve()
            let uploadId = checkpoint?.uploadId
            const ranges = new Map<number, { bytes: number }>()
            let uploadedBytes = 0
            const saved = checkpoint
            if (saved?.uploadId) {
              for (const part of saved.doneParts) {
                const start = (part.number - 1) * saved.partSize
                const bytes = Math.min(saved.partSize, saved.fileSize - start)
                ranges.set(start, { bytes })
                uploadedBytes += bytes
              }
            }
            reportBytes(uploadedBytes)
            // ali-oss 6.23 reports only completed parts; observe its per-attempt streams instead.
            const streamClient = multipartClient as OssClient & {
              _createStream: (file: string, start: number, end: number) => Readable
            }
            const createStream = streamClient._createStream
            streamClient._createStream = (file, start, end) => {
              uploadedBytes -= ranges.get(start)?.bytes || 0
              const range = { bytes: 0 }
              ranges.set(start, range)
              reportBytes(uploadedBytes)
              return this.uploadProgressStream(
                createStream.call(multipartClient, file, start, end),
                (bytes) => {
                  if (!acceptingProgress || ranges.get(start) !== range) return
                  uploadedBytes += bytes - range.bytes
                  range.bytes = bytes
                  reportBytes(uploadedBytes)
                }
              )
            }
            try {
              await multipartClient.multipartUpload(name, localPath, {
                checkpoint,
                headers,
                parallel: this.settings.multipartParallel,
                partSize: this.settings.partSizeMb * 1024 * 1024,
                progress: async (_progress: number, nextCheckpoint: unknown) => {
                  if (!acceptingProgress || !nextCheckpoint) return
                  const snapshot = structuredClone(nextCheckpoint) as UploadCheckpoint
                  uploadId = snapshot.uploadId
                  checkpointWrite = checkpointWrite.then(async () => {
                    const current = await stat(localPath)
                    if (
                      current.size !== fileSize ||
                      current.mtimeMs !== fileStat.mtimeMs ||
                      current.ctimeMs !== fileStat.ctimeMs
                    ) {
                      throw new Error('本地文件在上传期间发生变化，请清理断点后重试')
                    }
                    const contents = JSON.stringify({
                      ...snapshot,
                      localFile: { mtimeMs: fileStat.mtimeMs, ctimeMs: fileStat.ctimeMs }
                    })
                    const temporaryPath = `${checkpointPath}.${randomUUID()}.tmp`
                    try {
                      await writeFile(temporaryPath, contents)
                      await rename(temporaryPath, checkpointPath)
                      checkpoint = snapshot
                    } finally {
                      await rm(temporaryPath, { force: true })
                    }
                  })
                  await checkpointWrite
                }
              })
              break
            } catch (error) {
              acceptingProgress = false
              multipartClient.cancel()
              await checkpointWrite
              if (
                attempt > 0 ||
                transfer.cancelRequested ||
                transfer.pauseRequested ||
                transfer.batch.cancelled
              )
                throw error
              let missing = this.isMissingUpload(error)
              // ali-oss replaces all part-level 404 errors with "abort"; verify the upload ID first.
              if (!missing && uploadId && this.isSdkAbort(error)) {
                try {
                  await multipartClient.listParts(name, uploadId, { 'max-parts': 1 })
                } catch (verificationError) {
                  if (!this.isMissingUpload(verificationError)) throw verificationError
                  missing = true
                }
              }
              if (
                !missing ||
                transfer.cancelRequested ||
                transfer.pauseRequested ||
                transfer.batch.cancelled
              )
                throw error
              if (
                checkpoint &&
                checkpoint.doneParts.length === Math.ceil(fileSize / checkpoint.partSize)
              ) {
                throw new Error(
                  '上传完成请求的响应可能丢失，分片会话已不存在；请核实远端文件，确认后再清理断点重传'
                )
              }
              if (missingSessionRestarted) throw error
              missingSessionRestarted = true
              await rm(checkpointPath, { force: true })
              checkpoint = undefined
              reportBytes(0)
            } finally {
              acceptingProgress = false
              streamClient._createStream = createStream
              await checkpointWrite
            }
          }
        })
        await rm(checkpointPath, { force: true })
      })
    }
    try {
      onBatchCreated?.(batch.id)
      await this.runPool(files, this.settings.maxUploadJobs, uploadEntry, () => batch.cancelled)
      return !batch.cancelled && !batch.failed.size && batch.done === batch.total
    } finally {
      for (const target of targets.values()) {
        if (this.uploadTargets.get(target.key) === target) this.uploadTargets.delete(target.key)
      }
    }
  }

  private uploadProgressStream(source: Readable, reportBytes: (bytes: number) => void): Transform {
    let bytes = 0
    const stream = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length
        reportBytes(bytes)
        callback(null, chunk)
      }
    })
    source.once('error', (error) => stream.destroy(error))
    stream.once('close', () => source.destroy())
    return source.pipe(stream)
  }

  private assertUploadRunning(transfer: ActiveTransfer): void {
    this.assertCurrentSession(transfer.generation)
    if (
      transfer.cancelRequested ||
      transfer.pauseRequested ||
      transfer.batch.cancelled ||
      this.pausedDirections.has('upload')
    ) {
      const error = new Error('cancel')
      error.name = 'CancelError'
      throw error
    }
  }

  private async retryUpload(
    transfer: ActiveTransfer,
    operation: () => Promise<unknown>
  ): Promise<void> {
    const retryLimit = this.settings.retryTimes
    for (let attempt = 0; ; attempt += 1) {
      this.assertUploadRunning(transfer)
      transfer.error = undefined
      this.reportActiveTransfer(transfer)
      try {
        await operation()
        return
      } catch (error) {
        this.assertUploadRunning(transfer)
        if (attempt >= retryLimit || !this.isRetryableUploadError(error)) throw error
        const delay = Math.min(30000, 1000 * 2 ** attempt * (0.5 + Math.random()))
        await new Promise<void>((resolve) => {
          const finish = (): void => {
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(finish, delay)
          transfer.cancelOperation = finish
          transfer.error = `等待重试（${attempt + 1}/${retryLimit}）：${this.transferErrorMessage(error)}`
          this.reportActiveTransfer(transfer)
          if (
            transfer.cancelRequested ||
            transfer.pauseRequested ||
            transfer.batch.cancelled ||
            transfer.generation !== this.transferGeneration
          )
            finish()
        })
      }
    }
  }

  private isRetryableUploadError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const detail = error as { status?: number; code?: string; name?: string }
    if (detail.name === 'CancelError' || detail.name === 'abort') return false
    if ([408, 429, 500, 502, 503, 504].includes(detail.status || 0)) return true
    if ((detail.status || 0) >= 400) return false
    return (
      detail.status === -1 ||
      detail.status === -2 ||
      [
        'ECONNRESET',
        'ECONNREFUSED',
        'ETIMEDOUT',
        'EAI_AGAIN',
        'EPIPE',
        'ENETUNREACH',
        'EHOSTUNREACH',
        'ConnectionTimeout',
        'ConnectionTimeoutError',
        'RequestTimeout',
        'RequestTimeoutError',
        'SlowDown',
        'ServerBusy',
        'ServiceUnavailable',
        'InternalError'
      ].some((code) => code === detail.code || code === detail.name)
    )
  }

  async download(bucket: string, items: ObjectInfo[], destination: string): Promise<boolean> {
    const generation = this.transferGeneration
    const account = [this.auth?.endpoint || '', this.auth?.accessKeyId || '']
    const listClient = this.bucketClient(bucket)
    const objects: Array<{ name: string; relativePath: string }> = []
    const directories = new Set<string>()
    const discoveries: DownloadDiscovery[] = items.map(() => ({ objects: [], directories: [] }))
    await this.runPool(
      items.map((item, index) => ({ item, index })),
      Math.min(this.settings.maxDownloadJobs, 4),
      async ({ item, index }) => {
        if (generation !== this.transferGeneration) return
        const discovery = discoveries[index]
        if (item.isDirectory) {
          const folderName = item.displayName.replace(/\/$/, '')
          discovery.directories.push(folderName)
          const names = await this.listAllObjectNames(listClient, item.name)
          if (generation !== this.transferGeneration) return
          for (const name of names) {
            const subPath = name.slice(item.name.length)
            if (name.endsWith('/')) {
              const directoryPath = subPath.replace(/\/$/, '')
              if (directoryPath) discovery.directories.push(`${folderName}/${directoryPath}`)
            } else {
              discovery.objects.push({ name, relativePath: `${folderName}/${subPath}` })
            }
          }
        } else {
          discovery.objects.push({ name: item.name, relativePath: item.displayName })
        }
      }
    ).catch((error) => {
      if (generation !== this.transferGeneration) return
      throw error
    })
    if (generation !== this.transferGeneration) return false
    for (const discovery of discoveries) {
      for (const object of discovery.objects) objects.push(object)
      for (const directory of discovery.directories) directories.add(directory)
    }
    const overwritePaths = new Set<string>()
    const targetPaths = new Set<string>()
    for (const object of objects) {
      const localPath = this.resolveDownloadPath(destination, object.relativePath)
      if (localPath === resolve(destination)) throw new Error('下载对象没有有效的本地文件名')
      const targetPath = process.platform === 'win32' ? localPath.toLowerCase() : localPath
      if (targetPaths.has(targetPath)) throw new Error(`多个下载对象指向同一本地文件：${localPath}`)
      targetPaths.add(targetPath)
      try {
        await lstat(localPath)
        overwritePaths.add(localPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (generation !== this.transferGeneration) return false
    }
    if (overwritePaths.size && !(await this.confirmDownloadOverwrite?.([...overwritePaths]))) {
      return false
    }
    if (generation !== this.transferGeneration) return false
    const root = await realpath(destination)
    this.assertCurrentSession(generation)
    const ensureDirectory = async (directory: string): Promise<string> => {
      if (directory === destination) return root
      let resolved: string
      try {
        resolved = await realpath(directory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        const parent = await ensureDirectory(dirname(directory))
        this.assertCurrentSession(generation)
        const child = join(parent, basename(directory))
        await mkdir(child, { recursive: true })
        resolved = await realpath(child)
      }
      const pathFromRoot = relative(root, resolved)
      if (
        pathFromRoot === '..' ||
        pathFromRoot.startsWith(`..${sep}`) ||
        isAbsolute(pathFromRoot)
      ) {
        throw new Error('下载目录指向所选位置之外，请选择其他下载目录')
      }
      return resolved
    }
    for (const directory of directories) {
      await ensureDirectory(this.resolveDownloadPath(destination, directory))
      if (generation !== this.transferGeneration) return false
    }
    if (!objects.length) return true
    const batch = this.newTransferBatch('download', objects.length)

    const downloadObject = async (object: {
      name: string
      relativePath: string
    }): Promise<void> => {
      if (batch.cancelled || generation !== this.transferGeneration) return
      const localPath = this.resolveDownloadPath(destination, object.relativePath)
      const transfer = this.newTransfer('download', object.name, batch)
      const client = this.bucketClient(bucket)
      await this.runControlledTransfer(transfer, client, async () => {
        const parentPath = await ensureDirectory(dirname(localPath))
        const canonicalPath = join(parentPath, basename(localPath))
        const targetPath =
          process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
        this.assertCurrentSession(generation)
        if (this.activeDownloadPaths.has(targetPath)) {
          throw new Error(`该本地文件正在下载中：${localPath}`)
        }
        this.activeDownloadPaths.add(targetPath)
        try {
          const identity = createHash('sha256')
            .update(JSON.stringify([...account, bucket, object.name, targetPath]))
            .digest('hex')
          const checkpointPath = join(dataDirectory(), 'download-checkpoints', `${identity}.json`)
          await mkdir(dirname(checkpointPath), { recursive: true })
          const metadata = await client.getObjectMeta(object.name)
          this.assertCurrentSession(generation)
          const length = metadata.res.headers['content-length']
          const total = length === undefined || length === '' ? NaN : Number(length)
          const etag = String(metadata.res.headers.etag || '')
          if (!Number.isSafeInteger(total) || total < 0) throw new Error('OSS 返回的对象大小无效')
          if (!etag) throw new Error('OSS 未返回对象 ETag，无法安全执行并行下载')

          let workspaceDirectory: string | undefined
          let partialSize = 0
          let checkpoint: DownloadCheckpoint | undefined
          try {
            const parsed = JSON.parse(await readFile(checkpointPath, 'utf8')) as DownloadCheckpoint
            if (!parsed || typeof parsed !== 'object') throw new SyntaxError('下载断点格式无效')
            if (
              parsed.version === 2 &&
              parsed.identity === identity &&
              typeof parsed.directory === 'string' &&
              dirname(parsed.directory) === parentPath &&
              basename(parsed.directory).startsWith('.oss-browser-download-') &&
              (await lstat(parsed.directory)).isDirectory() &&
              (await readFile(join(parsed.directory, 'owner'), 'utf8')) === identity &&
              (await lstat(join(parsed.directory, 'data.part'))).isFile()
            ) {
              workspaceDirectory = parsed.directory
              partialSize = (await stat(join(workspaceDirectory, 'data.part'))).size
            }
            const validRanges =
              Array.isArray(parsed.completed) &&
              parsed.completed.every(
                (range) =>
                  range &&
                  Number.isSafeInteger(range.start) &&
                  Number.isSafeInteger(range.end) &&
                  range.start >= 0 &&
                  range.start < range.end &&
                  range.end <= total
              )
            const maxCompletedEnd = validRanges
              ? parsed.completed.reduce((maximum, range) => Math.max(maximum, range.end), 0)
              : 0
            if (
              workspaceDirectory &&
              parsed.total === total &&
              parsed.etag === etag &&
              Number.isSafeInteger(parsed.partSize) &&
              parsed.partSize > 0 &&
              validRanges &&
              partialSize >= maxCompletedEnd &&
              partialSize <= total
            ) {
              checkpoint = parsed
            }
          } catch (error) {
            if (
              !(error instanceof SyntaxError) &&
              (error as NodeJS.ErrnoException).code !== 'ENOENT'
            )
              throw error
          }

          if (!workspaceDirectory) {
            workspaceDirectory = await mkdtemp(join(parentPath, '.oss-browser-download-'))
            await writeFile(join(workspaceDirectory, 'owner'), identity, { flag: 'wx' })
            await writeFile(join(workspaceDirectory, 'data.part'), Buffer.alloc(0), { flag: 'wx' })
          }
          const partialPath = join(workspaceDirectory, 'data.part')
          if (!checkpoint) {
            await writeFile(partialPath, Buffer.alloc(0))
            checkpoint = {
              version: 2,
              identity,
              directory: workspaceDirectory,
              total,
              etag,
              partSize: Math.max(this.settings.partSizeMb * 1024 * 1024, Math.ceil(total / 10_000)),
              completed: []
            }
          }

          const completed = [...checkpoint.completed].sort((a, b) => a.start - b.start)
          for (let index = 1; index < completed.length; index += 1) {
            if (completed[index].start < completed[index - 1].end) {
              await writeFile(partialPath, Buffer.alloc(0))
              completed.splice(0, completed.length)
              break
            }
          }
          checkpoint.completed = completed
          await writeJsonFileAtomic(checkpointPath, checkpoint)

          const pending: DownloadRange[] = []
          const appendPending = (start: number, end: number): void => {
            for (let offset = start; offset < end; offset += checkpoint.partSize) {
              pending.push({ start: offset, end: Math.min(end, offset + checkpoint.partSize) })
            }
          }
          let cursor = 0
          for (const range of completed) {
            if (cursor < range.start) appendPending(cursor, range.start)
            cursor = range.end
          }
          if (cursor < total) appendPending(cursor, total)

          let completedBytes = completed.reduce((sum, range) => sum + range.end - range.start, 0)
          this.updateTransfer(transfer, total ? completedBytes / total : 0, 'running')
          const activeBytes = new Map<number, number>()
          const activeStreams = new Set<{ destroy: (error?: Error) => void }>()
          let abortError: Error | undefined
          transfer.cancelOperation = () => {
            abortError = new Error('cancel')
            abortError.name = 'CancelError'
            for (const stream of activeStreams) stream.destroy(abortError)
          }

          const file = await open(partialPath, 'r+')
          let checkpointWrite = Promise.resolve()
          const persistCheckpoint = (): Promise<void> => {
            checkpointWrite = checkpointWrite.then(() =>
              writeJsonFileAtomic(checkpointPath, {
                ...checkpoint,
                completed: [...completed].sort((a, b) => a.start - b.start)
              })
            )
            return checkpointWrite
          }
          const queue = [...pending]
          let workerFailed = false
          let workerError: unknown
          const stopWorkers = (error: unknown): void => {
            if (workerFailed) return
            workerFailed = true
            workerError = error
            const streamError = error instanceof Error ? error : new Error(String(error))
            for (const stream of activeStreams) stream.destroy(streamError)
          }

          try {
            const workers = Array.from(
              { length: Math.min(this.settings.multipartParallel, queue.length) },
              async () => {
                while (queue.length && !workerFailed) {
                  const range = queue.shift()
                  if (!range) return
                  if (abortError) {
                    stopWorkers(abortError)
                    return
                  }
                  try {
                    this.assertCurrentSession(generation)
                    const result = await client.getStream(object.name, {
                      headers: {
                        Range: `bytes=${range.start}-${range.end - 1}`,
                        ...(etag ? { 'If-Match': etag } : {})
                      }
                    })
                    const stream = result.stream as typeof result.stream & AsyncIterable<Buffer>
                    activeStreams.add(stream)
                    if (abortError) stream.destroy(abortError)
                    let position = range.start
                    activeBytes.set(range.start, 0)
                    try {
                      for await (const chunk of stream) {
                        if (position + chunk.length > range.end)
                          throw new Error('下载分片长度与预期不一致')
                        let written = 0
                        while (written < chunk.length) {
                          const result = await file.write(
                            chunk,
                            written,
                            chunk.length - written,
                            position + written
                          )
                          if (!result.bytesWritten) throw new Error('下载文件写入未取得进展')
                          written += result.bytesWritten
                        }
                        position += chunk.length
                        activeBytes.set(range.start, position - range.start)
                        const activeDownloaded = [...activeBytes.values()].reduce(
                          (sum, value) => sum + value,
                          0
                        )
                        this.updateTransfer(
                          transfer,
                          Math.min(1, (completedBytes + activeDownloaded) / total),
                          'running'
                        )
                      }
                    } finally {
                      activeStreams.delete(stream)
                      activeBytes.delete(range.start)
                    }
                    if (position !== range.end) throw new Error('下载分片长度与预期不一致')
                    completed.push(range)
                    completedBytes += range.end - range.start
                    await persistCheckpoint()
                  } catch (error) {
                    stopWorkers(error)
                  }
                }
              }
            )
            await Promise.all(workers)
            if (workerFailed) throw workerError
            if (completedBytes !== total) throw new Error('下载文件分片不完整')
          } finally {
            await file.close()
          }

          if ((await stat(partialPath)).size !== total) throw new Error('下载文件大小与预期不一致')
          this.assertCurrentSession(generation)
          await this.commitDownload(partialPath, localPath, overwritePaths.has(localPath))
          await rm(checkpointPath, { force: true })
          await rm(join(workspaceDirectory, 'owner'))
          await rmdir(workspaceDirectory)
        } finally {
          this.activeDownloadPaths.delete(targetPath)
        }
      })
    }
    await this.runPool(
      objects,
      this.settings.maxDownloadJobs,
      downloadObject,
      () => batch.cancelled
    )
    return !batch.cancelled && !batch.failed.size && batch.done === batch.total
  }

  private async commitDownload(
    partialPath: string,
    localPath: string,
    overwrite: boolean
  ): Promise<void> {
    if (overwrite) {
      await rename(partialPath, localPath)
      return
    }
    try {
      try {
        await link(partialPath, localPath)
      } catch (error) {
        if (
          !['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(
            (error as NodeJS.ErrnoException).code || ''
          )
        )
          throw error
        await copyFile(partialPath, localPath, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`本地文件已存在，未覆盖：${localPath}`)
      }
      throw error
    }
    await rm(partialPath, { force: true })
  }

  private client(bucket?: string, region?: string, retryMax = this.settings.retryTimes): OssClient {
    if (!this.auth) throw new Error('请先登录')
    const endpoint = region
      ? `${region}${this.auth.endpointMode === 'private' ? '-internal' : ''}.aliyuncs.com`
      : this.auth.endpointMode === 'public' && bucket && this.bucketRegions.has(bucket)
        ? `${this.bucketRegions.get(bucket)}.aliyuncs.com`
        : this.auth.endpoint.replace(/^https?:\/\//, '')
    return new OSS({
      accessKeyId: this.auth.accessKeyId,
      accessKeySecret: this.auth.accessKeySecret,
      stsToken: this.auth.stsToken,
      endpoint: `${this.auth.secure ? 'https' : 'http'}://${endpoint}`,
      secure: this.auth.secure,
      cname: !region && this.auth.endpointMode === 'cname',
      ...(region ? { region } : {}),
      timeout: this.settings.timeoutSeconds * 1000,
      retryMax,
      bucket
    })
  }

  private ramClient(): RamClient {
    if (!this.auth) throw new Error('请先登录')
    return new RamClient(
      new $OpenApiUtil.Config({
        accessKeyId: this.auth.accessKeyId,
        accessKeySecret: this.auth.accessKeySecret,
        securityToken: this.auth.stsToken,
        endpoint: 'ram.aliyuncs.com'
      })
    )
  }

  private stsClient(): StsClient {
    if (!this.auth) throw new Error('请先登录')
    return new StsClient(
      new $OpenApiUtil.Config({
        accessKeyId: this.auth.accessKeyId,
        accessKeySecret: this.auth.accessKeySecret,
        securityToken: this.auth.stsToken,
        endpoint: 'sts.aliyuncs.com'
      })
    )
  }

  private parseOssPath(path: string): { bucket: string; prefix: string } {
    const match = /^oss:\/\/([^/]+)\/?(.*)$/.exec(path.trim())
    if (!match) throw new Error('预设 OSS 路径格式不正确')
    return { bucket: match[1], prefix: match[2] }
  }

  private resolveDownloadPath(destination: string, relativePath: string): string {
    const localPath = resolve(destination, ...relativePath.split('/'))
    const pathFromDestination = relative(destination, localPath)
    if (
      pathFromDestination === '..' ||
      pathFromDestination.startsWith(`..${sep}`) ||
      isAbsolute(pathFromDestination)
    ) {
      throw new Error('下载文件路径无效，检测到越界穿越风险')
    }
    return localPath
  }

  private bucketClient(bucket: string, retryMax = this.settings.retryTimes): OssClient {
    return this.client(bucket, undefined, retryMax)
  }

  private async discoverPublicBucketRegion(bucket: string): Promise<void> {
    const generation = this.transferGeneration
    if (!this.auth) throw new Error('请先登录')
    const endpoint = this.auth.endpoint.replace(/^https?:\/\//, '')
    const response = await fetch(
      `${this.auth.secure ? 'https' : 'http'}://${bucket}.${endpoint}/?location`
    )
    const body = await response.text()
    this.assertCurrentSession(generation)
    const endpointMatch = /<Endpoint>([^<]+)<\/Endpoint>/.exec(body)
    if (!endpointMatch) return
    const region = endpointMatch[1].replace(/\.aliyuncs\.com$/, '')
    if (region) this.bucketRegions.set(bucket, region)
  }

  private async listAllObjectNames(client: OssClient, prefix: string): Promise<string[]> {
    const names: string[] = []
    for await (const page of this.listObjectNamePages(client, prefix)) names.push(...page)
    return names
  }

  private async *listObjectNamePages(client: OssClient, prefix: string): AsyncGenerator<string[]> {
    const generation = this.transferGeneration
    const seen = new Set<string>()
    let marker: string | undefined
    do {
      this.assertCurrentSession(generation)
      const result = await client.list({ prefix, marker, 'max-keys': 1000 })
      this.assertCurrentSession(generation)
      yield (result.objects || []).map((object) => object.name)
      marker = result.isTruncated ? requireNewMarker(seen, result.nextMarker) : undefined
    } while (marker)
  }

  private async expandLocalPaths(
    paths: string[]
  ): Promise<Array<{ localPath: string; relativePath: string; isDirectory: boolean }>> {
    const files: Array<{ localPath: string; relativePath: string; isDirectory: boolean }> = []
    for (const path of paths) {
      const pathStat = await stat(path)
      if (pathStat.isFile())
        files.push({ localPath: path, relativePath: basename(path), isDirectory: false })
      else {
        const children = await this.walk(path)
        for (const entry of children) {
          files.push({
            localPath: entry.path,
            relativePath: join(basename(path), relative(path, entry.path)),
            isDirectory: entry.isDirectory
          })
        }
      }
    }
    return files
  }

  private async prepareUploadEntries(prefix: string, paths: string[]): Promise<UploadEntry[]> {
    const entries = (await this.expandLocalPaths([...new Set(paths)])).map((file) => ({
      ...file,
      name: `${prefix}${file.relativePath.split(sep).join('/')}${file.isDirectory ? '/' : ''}`
    }))
    const targetPaths = new Map<string, string>()
    return entries.filter((entry) => {
      const existingPath = targetPaths.get(entry.name)
      if (existingPath === entry.localPath) return false
      if (existingPath) {
        throw new Error(`上传内容包含相同的目标路径：${entry.name}`)
      }
      targetPaths.set(entry.name, entry.localPath)
      return true
    })
  }

  private async walk(directory: string): Promise<Array<{ path: string; isDirectory: boolean }>> {
    const files: Array<{ path: string; isDirectory: boolean }> = []
    let pendingDirectories = [directory]
    while (pendingDirectories.length) {
      const listings = new Array<Dirent<string>[]>(pendingDirectories.length)
      await this.runPool(
        pendingDirectories.map((path, index) => ({ path, index })),
        16,
        async ({ path, index }) => {
          listings[index] = await readdir(path, { withFileTypes: true })
        }
      )
      const nextDirectories: string[] = []
      for (let index = 0; index < pendingDirectories.length; index += 1) {
        const currentDirectory = pendingDirectories[index]
        const entries = listings[index]
          .filter((entry) => entry.isDirectory() || entry.isFile())
          .sort((left, right) => left.name.localeCompare(right.name))
        if (!entries.length) {
          files.push({ path: currentDirectory, isDirectory: true })
          continue
        }
        for (const entry of entries) {
          const path = join(currentDirectory, entry.name)
          if (entry.isDirectory()) nextDirectories.push(path)
          else files.push({ path, isDirectory: false })
        }
      }
      pendingDirectories = nextDirectories
    }
    return files
  }

  private async runPool<T>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
    shouldStop: () => boolean = () => false
  ): Promise<void> {
    let nextIndex = 0
    let failed = false
    let firstError: unknown
    const workers = Array.from(
      { length: Math.min(Math.max(concurrency, 1), items.length) },
      async () => {
        while (nextIndex < items.length && !failed && !shouldStop()) {
          const item = items[nextIndex++]
          try {
            await worker(item)
          } catch (error) {
            if (!failed) firstError = error
            failed = true
          }
        }
      }
    )
    await Promise.all(workers)
    if (failed) throw firstError
  }

  cancelTransfer(id: string): void {
    const transfer = this.activeTransfers.get(id)
    if (!transfer) return
    transfer.cancelRequested = true
    this.updateTransfer(transfer, transfer.progress, 'cancelled')
    transfer.cancelOperation()
    this.wakeDirection(transfer.direction)
    this.wakeTransferSlots(transfer.direction)
  }

  async restartUpload(id: string): Promise<void> {
    const retry = this.retryTransfers.get(id)
    if (
      !retry ||
      retry.direction !== 'upload' ||
      retry.transfer.status !== 'error' ||
      !retry.transfer.clearUploadCheckpoint
    )
      return
    this.retryTransfers.delete(id)
    retry.transfer.clearUploadCheckpointRequested = true
    await retry.run()
  }

  async retryTransfer(id: string): Promise<void> {
    const retry = this.retryTransfers.get(id)
    if (!retry || retry.transfer.status !== 'error') return
    this.retryTransfers.delete(id)
    await retry.run()
  }

  retryFailedTransfers(direction: TransferDirection): void {
    const retries = [...this.retryTransfers.entries()].filter(
      ([, retry]) => retry.direction === direction && retry.transfer.status === 'error'
    )
    for (const [id] of retries) this.retryTransfers.delete(id)
    void this.runPool(
      retries,
      direction === 'upload' ? this.settings.maxUploadJobs : this.settings.maxDownloadJobs,
      async ([, retry]) => retry.run()
    ).catch((error) => {
      console.error(`[transfers] Failed to retry ${direction} tasks`, error)
    })
  }

  pauseAllTransfers(direction: TransferDirection): void {
    this.pausedDirections.add(direction)
    for (const transfer of this.activeTransfers.values()) {
      if (transfer.direction !== direction) continue
      transfer.pauseRequested = true
      this.updateTransfer(transfer, transfer.progress, 'paused')
      transfer.cancelOperation()
    }
    this.wakeTransferSlots(direction)
  }

  resumeAllTransfers(direction: TransferDirection): void {
    this.pausedDirections.delete(direction)
    this.wakeDirection(direction)
    this.wakeTransferSlots(direction)
  }

  cancelAllTransfers(direction: TransferDirection): void {
    for (const batch of this.transferBatches.values()) {
      if (batch.direction !== direction) continue
      batch.cancelled = true
      batch.hidden = true
      this.transferBatches.delete(batch.id)
    }
    for (const [id, retry] of this.retryTransfers) {
      if (retry.direction === direction) this.retryTransfers.delete(id)
    }
    this.pausedDirections.delete(direction)
    this.wakeDirection(direction)
    this.wakeTransferSlots(direction)
    for (const transfer of this.activeTransfers.values()) {
      if (transfer.direction === direction) transfer.cancelOperation()
    }
  }

  private resetActiveTransfers(): void {
    this.transferGeneration += 1
    for (const batch of this.transferBatches.values()) {
      batch.cancelled = true
      batch.hidden = true
    }
    this.pausedDirections.clear()
    this.wakeDirection('upload')
    this.wakeDirection('download')
    this.wakeTransferSlots('upload')
    this.wakeTransferSlots('download')
    for (const transfer of this.activeTransfers.values()) transfer.cancelOperation()
    this.activeTransfers.clear()
    this.retryTransfers.clear()
    this.transferBatches.clear()
  }

  private checkpointPath(bucket: string, name: string, localPath: string): string {
    const hash = createHash('sha256')
      .update(`${this.auth?.endpoint}\n${this.auth?.accessKeyId}\n${bucket}\n${name}\n${localPath}`)
      .digest('hex')
    return join(dataDirectory(), 'upload-checkpoints', `${hash}.json`)
  }

  private async readUploadCheckpoint(
    path: string,
    name: string,
    localPath: string,
    file: Stats
  ): Promise<UploadCheckpoint | undefined> {
    await mkdir(join(path, '..'), { recursive: true })
    let saved: UploadCheckpoint | undefined
    try {
      saved = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      if (!(error instanceof SyntaxError)) throw error
    }
    if (
      saved &&
      saved.file === localPath &&
      saved.name === name &&
      saved.fileSize === file.size &&
      saved.localFile?.mtimeMs === file.mtimeMs &&
      saved.localFile?.ctimeMs === file.ctimeMs &&
      typeof saved.uploadId === 'string' &&
      saved.uploadId &&
      Number.isInteger(saved.partSize) &&
      saved.partSize > 0 &&
      Array.isArray(saved.doneParts) &&
      saved.doneParts.every(
        (part) =>
          part &&
          Number.isInteger(part.number) &&
          part.number > 0 &&
          part.number <= Math.ceil(file.size / saved.partSize) &&
          typeof part.etag === 'string'
      ) &&
      new Set(saved.doneParts.map((part) => part.number)).size === saved.doneParts.length
    )
      return saved
    await rm(path, { force: true })
    return undefined
  }

  private isMissingUpload(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    return 'code' in error && error.code === 'NoSuchUpload'
  }

  private isSdkAbort(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const detail = error as { code?: string; name?: string; status?: number; message?: string }
    return (
      detail.name === 'abort' &&
      detail.status === 0 &&
      detail.message === 'upload task has been abort'
    )
  }

  private transferErrorMessage(error: unknown): string {
    if (!error || typeof error !== 'object') return String(error)
    const detail = error as { code?: unknown; name?: unknown; message?: unknown; status?: unknown }
    if (this.isMissingUpload(error)) return '分片上传会话已失效（NoSuchUpload），请清理断点后重试'
    if (this.isSdkAbort(error))
      return '分片上传已中止，服务端返回 404，请检查上传会话或清理断点后重试'
    const message = typeof detail.message === 'string' ? detail.message : ''
    const code = typeof detail.code === 'string' ? detail.code : ''
    if (message) return code && !message.includes(code) ? `${message} (${code})` : message
    if (code) return code
    if (typeof detail.name === 'string') return detail.name
    if (typeof detail.status === 'number') return `传输失败（HTTP ${detail.status}）`
    return '传输失败，未返回具体错误信息'
  }

  private async deleteObjectNames(client: OssClient, names: string[]): Promise<void> {
    for (let index = 0; index < names.length; index += 1000) {
      await client.deleteMulti(names.slice(index, index + 1000), { quiet: true })
    }
  }

  private preservedObjectHeaders(headers: Record<string, unknown>): Record<string, string> {
    const normalized = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
    )
    return Object.fromEntries(
      [
        'cache-control',
        'content-type',
        'content-disposition',
        'content-encoding',
        'content-language',
        'expires'
      ].flatMap((key) => (normalized[key] === undefined ? [] : [[key, String(normalized[key])]]))
    )
  }

  private newTransferBatch(direction: TransferDirection, total: number): TransferBatch {
    const batch: TransferBatch = {
      id: randomUUID(),
      direction,
      total,
      done: 0,
      failed: new Set(),
      cancelled: false,
      hidden: false
    }
    this.transferBatches.set(batch.id, batch)
    return batch
  }

  private async runControlledTransfer(
    transfer: ActiveTransfer,
    client: OssClient,
    operation: () => Promise<void>
  ): Promise<void> {
    try {
      while (!transfer.batch.cancelled) {
        this.activeTransfers.set(transfer.id, transfer)
        let acquiredSlot = false
        try {
          if (this.pausedDirections.has(transfer.direction)) {
            this.updateTransfer(transfer, transfer.progress, 'paused')
          }
          if (!transfer.cancelRequested) await this.waitWhilePaused(transfer.direction)
          if (transfer.batch.cancelled) return
          if (transfer.cancelRequested) {
            this.updateTransfer(transfer, transfer.progress, 'cancelled')
            return
          }
          if (this.pausedDirections.has(transfer.direction)) continue
          const target = transfer.uploadTarget
          if (target) {
            const existing = this.uploadTargets.get(target.key)
            if (existing && existing !== target) {
              throw new Error(`目标已有上传任务，请等待其结束后重试：${transfer.name}`)
            }
            this.uploadTargets.set(target.key, target)
          }
          acquiredSlot = await this.acquireTransferSlot(transfer)
          if (!acquiredSlot) continue
          if (transfer.batch.cancelled) return
          if (transfer.cancelRequested) {
            this.updateTransfer(transfer, transfer.progress, 'cancelled')
            return
          }
          if (this.pausedDirections.has(transfer.direction)) continue
          transfer.pauseRequested = false
          transfer.error = undefined
          if (transfer.status !== 'running') {
            this.updateTransfer(transfer, transfer.progress, 'running')
          }
          transfer.cancelOperation = () => client.cancel()
          if (transfer.clearUploadCheckpointRequested) {
            await transfer.clearUploadCheckpoint?.()
            transfer.clearUploadCheckpointRequested = false
            transfer.progress = 0
            if (transfer.batch.cancelled || transfer.cancelRequested) return
            if (transfer.pauseRequested || this.pausedDirections.has(transfer.direction)) continue
          }
          await operation()
          if (transfer.pauseRequested) {
            transfer.pauseRequested = false
            continue
          }
          if (transfer.batch.cancelled || transfer.cancelRequested) return
          transfer.batch.failed.delete(transfer.id)
          this.retryTransfers.delete(transfer.id)
          this.updateTransfer(transfer, 1, 'done')
          return
        } catch (error) {
          if (transfer.batch.cancelled) return
          if (transfer.pauseRequested) {
            transfer.pauseRequested = false
            if (this.pausedDirections.has(transfer.direction)) {
              this.updateTransfer(transfer, transfer.progress, 'paused')
            }
            continue
          }
          if (transfer.cancelRequested) {
            this.updateTransfer(transfer, transfer.progress, 'cancelled')
            return
          }
          if (this.pausedDirections.has(transfer.direction)) {
            this.updateTransfer(transfer, transfer.progress, 'paused')
            continue
          }
          this.failTransfer(transfer, error)
          this.retryTransfers.set(transfer.id, {
            direction: transfer.direction,
            transfer,
            run: () => this.runControlledTransfer(transfer, client, operation)
          })
          return
        } finally {
          this.activeTransfers.delete(transfer.id)
          if (acquiredSlot) {
            this.transferSlots[transfer.direction] -= 1
            this.wakeTransferSlots(transfer.direction)
          }
        }
      }
    } finally {
      transfer.clearUploadCheckpointRequested = false
      const target = transfer.uploadTarget
      if (target && this.uploadTargets.get(target.key) === target) {
        this.uploadTargets.delete(target.key)
      }
    }
  }

  private async acquireTransferSlot(transfer: ActiveTransfer): Promise<boolean> {
    const direction = transfer.direction
    while (!transfer.batch.cancelled && !transfer.cancelRequested) {
      if (this.pausedDirections.has(direction)) return false
      const limit =
        direction === 'upload' ? this.settings.maxUploadJobs : this.settings.maxDownloadJobs
      if (this.transferSlots[direction] < limit) {
        this.transferSlots[direction] += 1
        return true
      }
      await new Promise<void>((resolve) => this.slotWaiters[direction].push(resolve))
    }
    return false
  }

  private wakeTransferSlots(direction: TransferDirection): void {
    for (const resolve of this.slotWaiters[direction].splice(0)) resolve()
  }

  private assertCurrentSession(generation: number): void {
    if (generation !== this.transferGeneration) throw new Error('账号已切换，当前任务已取消')
  }

  private async waitWhilePaused(direction: TransferDirection): Promise<void> {
    if (!this.pausedDirections.has(direction)) return
    await new Promise<void>((resolve) => this.pauseWaiters[direction].push(resolve))
  }

  private wakeDirection(direction: TransferDirection): void {
    const waiters = this.pauseWaiters[direction].splice(0)
    for (const resolve of waiters) resolve()
  }

  private newTransfer(
    direction: TransferItem['direction'],
    name: string,
    batch: TransferBatch
  ): ActiveTransfer {
    const transfer: ActiveTransfer = {
      id: randomUUID(),
      direction,
      name,
      progress: 0,
      status: 'running',
      generation: this.transferGeneration,
      batch,
      cancelRequested: false,
      pauseRequested: false,
      cancelOperation: () => undefined,
      lastProgressReportAt: Date.now()
    }
    this.reportActiveTransfer(transfer)
    return transfer
  }

  private updateTransfer(
    transfer: ActiveTransfer,
    progress: number,
    status: TransferItem['status']
  ): void {
    const statusChanged = transfer.status !== status
    if (status === 'done' && transfer.status !== 'done') {
      transfer.batch.done += 1
      if (transfer.batch.done === transfer.batch.total)
        this.transferBatches.delete(transfer.batch.id)
    }
    transfer.progress = progress
    transfer.status = status
    const now = Date.now()
    if (status === 'running' && !statusChanged && now - transfer.lastProgressReportAt < 100) return
    transfer.lastProgressReportAt = now
    this.reportActiveTransfer(transfer)
  }

  private failTransfer(transfer: ActiveTransfer, error: unknown): void {
    transfer.batch.failed.add(transfer.id)
    transfer.status = 'error'
    transfer.error = this.transferErrorMessage(error)
    this.reportActiveTransfer(transfer)
  }

  private reportActiveTransfer(transfer: ActiveTransfer): void {
    if (transfer.generation !== this.transferGeneration || transfer.batch.hidden) return
    this.reportTransfer({
      id: transfer.id,
      batchId: transfer.batch.id,
      batchTotal: transfer.batch.total,
      batchDone: transfer.batch.done,
      direction: transfer.direction,
      name: transfer.name,
      progress: transfer.progress,
      status: transfer.status,
      error: transfer.error
    })
  }
}
