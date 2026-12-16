import type {
  AppLocale,
  AppSettings,
  AuthConfig,
  CacheRefreshRequest,
  CdnCredentials,
  FloatingUploadTarget,
  ObjectInfo,
  ObjectHeaderChanges,
  SavedProfile,
  TransferItem,
  UploadOptions
} from '../shared/types'
import { translate } from '../shared/i18n'
import { OssService } from './oss-service'
import { FloatingUploadManager } from './floating-upload-manager'
import { FloatingUploadStore } from './floating-upload-store'
import { ProfileStore, toSavedProfileSummary } from './profile-store'
import { UpdateService } from './update-service'
import { emit, native, serve } from './bridge'
import { startMediaServer } from './media'
import { dirname } from 'node:path'
declare const APP_VERSION: string
declare const RELEASE_NOTES: string
let authGeneration = 0
let appLocale: AppLocale = 'zh-CN'
// Coalesce bursts of small files into a single WebView event per frame.
const progress = new Map<string, TransferItem>()
function scheduleProgress(item: TransferItem): void {
  if (!progress.size)
    setTimeout(() => {
      emit('transfer:progress', Array.from(progress.values()))
      progress.clear()
    }, 16)
  progress.set(item.id, item)
}
const oss = new OssService(
  (item) => {
    scheduleProgress(item)
    floatingUpload.handleTransfer(item)
  },
  (paths) =>
    native<boolean>('confirm', {
      title: translate(appLocale, '覆盖本地文件'),
      message:
        translate(appLocale, '下载目录中已有 {count} 个同名文件，是否覆盖？', {
          count: paths.length
        }) +
        '\n' +
        paths.slice(0, 10).join('\n')
    })
)
const profiles = new ProfileStore()
const floatingUpload = new FloatingUploadManager(oss, new FloatingUploadStore())
const updates = new UpdateService(APP_VERSION)
let lastUploadDirectory: string | undefined
let lastDownloadDirectory: string | undefined

const handlers = {
  'auth:connect': async (config: AuthConfig) => {
    const generation = ++authGeneration
    progress.clear()
    oss.disconnect()
    await floatingUpload.setAccount(null)
    if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
    try {
      const buckets = await oss.connect(config)
      if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
      await floatingUpload.setAccount(`${config.endpoint}|${config.accessKeyId}`)
      if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
      return buckets
    } catch (error) {
      if (generation === authGeneration) {
        progress.clear()
        oss.disconnect()
        await floatingUpload.setAccount(null)
      }
      throw error
    }
  },
  'auth:disconnect': async () => {
    authGeneration += 1
    progress.clear()
    oss.disconnect()
    await floatingUpload.setAccount(null)
  },
  'auth:setSecure': (secure: boolean) => oss.setSecure(secure),
  'auth:setCdnCredentials': (credentials?: CdnCredentials) => oss.setCdnCredentials(credentials),
  'auth:probePermissions': () => oss.probePermissions(),
  'profiles:list': () => profiles.list(),
  'profiles:connect': async (id: string) => {
    const generation = ++authGeneration
    progress.clear()
    oss.disconnect()
    await floatingUpload.setAccount(null)
    if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
    const profile = await profiles.get(id)
    if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
    try {
      const buckets = await oss.connect(profile.config)
      if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
      await floatingUpload.setAccount(profile.id)
      if (generation !== authGeneration) throw new Error('账号已切换，当前登录已取消')
      return { profile: toSavedProfileSummary(profile), buckets }
    } catch (error) {
      if (generation === authGeneration) {
        progress.clear()
        oss.disconnect()
        await floatingUpload.setAccount(null)
      }
      throw error
    }
  },
  'profiles:save': (profile: SavedProfile) => profiles.save(profile),
  'profiles:setSecure': (id: string, secure: boolean) => profiles.setSecure(id, secure),
  'profiles:setCdnCredentials': (id: string, credentials?: CdnCredentials) =>
    profiles.setCdnCredentials(id, credentials),
  'profiles:remove': (id: string) => profiles.remove(id),
  'profiles:clear': () => profiles.clear(),
  'settings:update': (settings: AppSettings) => oss.updateSettings(settings),
  'ram:listUsers': () => oss.listRamUsers(),
  'ram:saveUser': (
    userName: string,
    displayName: string,
    comments: string,
    originalName?: string
  ) => oss.saveRamUser(userName, displayName, comments, originalName),
  'ram:removeUser': (userName: string) => oss.removeRamUser(userName),
  'ram:listAccessKeys': (userName: string) => oss.listRamAccessKeys(userName),
  'ram:createAccessKey': (userName: string) => oss.createRamAccessKey(userName),
  'ram:removeAccessKey': (userName: string, accessKeyId: string) =>
    oss.removeRamAccessKey(userName, accessKeyId),
  'buckets:list': () => oss.listBuckets(),
  'buckets:getStorageStat': (name: string) => oss.getBucketStorageStat(name),
  'buckets:getAcl': (name: string) => oss.getBucketAcl(name),
  'buckets:create': (name: string, region: string, acl: string) =>
    oss.createBucket(name, region, acl),
  'buckets:remove': (name: string) => oss.removeBucket(name),
  'buckets:setAcl': (name: string, acl: string) => oss.setBucketAcl(name, acl),
  'buckets:listMultipart': (name: string) => oss.listMultipart(name),
  'buckets:abortMultipartBatch': (...args: Parameters<OssService['abortMultipartBatch']>) =>
    oss.abortMultipartBatch(...args),
  'buckets:abortMultipart': (bucket: string, name: string, uploadId: string) =>
    oss.abortMultipart(bucket, name, uploadId),
  'objects:list': (bucket: string, prefix: string, marker?: string) =>
    oss.listObjects(bucket, prefix, marker),
  'objects:scan': (bucket: string, prefix: string, marker?: string, keyword?: string) =>
    oss.scanObjects(bucket, prefix, marker, keyword),
  'objects:createFolder': (bucket: string, path: string) => oss.createFolder(bucket, path),
  'objects:remove': (bucket: string, names: string[]) => oss.removeObjects(bucket, names),
  'objects:copy': (bucket: string, source: string, target: string) =>
    oss.copyObject(bucket, source, target),
  'objects:move': (bucket: string, source: string, target: string) =>
    oss.moveObject(bucket, source, target),
  'objects:transfer': (bucket: string, items: ObjectInfo[], targetPath: string, move: boolean) =>
    oss.transferObjects(bucket, items, targetPath, move),
  'objects:setAcl': (bucket: string, name: string, acl: string) =>
    oss.setObjectAcl(bucket, name, acl),
  'objects:isPublic': (bucket: string, name: string) => oss.isObjectPublic(bucket, name),
  'objects:setHeaders': (bucket: string, name: string, headers: ObjectHeaderChanges) =>
    oss.setObjectHeaders(bucket, name, headers),
  'objects:signedUrl': (bucket: string, name: string, expires: number, process?: string) =>
    oss.signedUrl(bucket, name, expires, process),
  'objects:signedUrls': (bucket: string, names: string[], expires: number) =>
    oss.signedUrls(bucket, names, expires),
  'objects:preparePreview': (bucket: string, name: string) =>
    oss.prepareObjectPreview(bucket, name),
  'objects:imageDimensions': (bucket: string, name: string) => oss.getImageDimensions(bucket, name),
  'objects:readText': (bucket: string, name: string) => oss.readText(bucket, name),
  'objects:saveText': (bucket: string, name: string, content: string, etag: string) =>
    oss.saveText(bucket, name, content, etag),
  'objects:createSymlink': (bucket: string, name: string, target: string) =>
    oss.createSymlink(bucket, name, target),
  'objects:restore': (bucket: string, names: string[], days: number) =>
    oss.restoreObjects(bucket, names, days),
  'objects:details': (bucket: string, name: string) => oss.getObjectDetails(bucket, name),
  'objects:domains': (bucket: string) => oss.listCnameDomains(bucket),
  'objects:defaultDomain': (bucket: string) => oss.defaultObjectDomain(bucket),
  'cache:domains': () => oss.listCdnDomains(),
  'cache:refresh': (request: CacheRefreshRequest) => oss.refreshCdnCache(request),
  'cache:tasks': (domainName: string, taskId?: string) =>
    oss.listCdnRefreshTasks(domainName, taskId),
  'cache:quota': (domainName: string) => oss.getCdnRefreshQuota(domainName),

  'files:findUploadConflicts': (bucket: string, prefix: string, paths: string[]) =>
    oss.findUploadConflicts(bucket, prefix, paths),
  'files:discardUploadPreparation': (id: string) => oss.discardUploadPreparation(id),
  'files:upload': (bucket: string, prefix: string, paths: string[], options?: UploadOptions) =>
    oss.upload(bucket, prefix, paths, options),
  'files:download': (bucket: string, items: ObjectInfo[], destination: string) =>
    oss.download(bucket, items, destination),
  'transfers:cancel': (id: string) => oss.cancelTransfer(id),
  'transfers:restartUpload': (id: string) => oss.restartUpload(id),
  'transfers:retry': (id: string) => oss.retryTransfer(id),
  'transfers:retryFailed': (direction: TransferItem['direction']) =>
    oss.retryFailedTransfers(direction),
  'transfers:pauseAll': (direction: TransferItem['direction']) => oss.pauseAllTransfers(direction),
  'transfers:resumeAll': (direction: TransferItem['direction']) =>
    oss.resumeAllTransfers(direction),
  'transfers:cancelAll': (direction: TransferItem['direction']) =>
    oss.cancelAllTransfers(direction),
  'floating-upload:getState': () => floatingUpload.getState(),
  'floating-upload:useTarget': async (target: FloatingUploadTarget) => {
    if (floatingUpload.getState().visible) return floatingUpload.setTarget(target)
    return floatingUpload.toggle(target)
  },
  'floating-upload:toggle': (suggestedTarget?: FloatingUploadTarget) =>
    floatingUpload.toggle(suggestedTarget),
  'floating-upload:setTarget': (target: FloatingUploadTarget) => floatingUpload.setTarget(target),
  'floating-upload:close': () => floatingUpload.close(),
  'floating-upload:showMenu': (suggestedTarget?: FloatingUploadTarget) =>
    floatingUpload.showMenu(suggestedTarget),
  'floating-upload:setExpanded': (expanded: boolean, duration: number) =>
    floatingUpload.setExpanded(expanded, duration),
  'floating-upload:finishMove': () => floatingUpload.finishMove(),
  'floating-upload:upload': (paths: string[]) => floatingUpload.upload(paths),
  'floating-upload:resolveRequest': (skipNames: string[] | null) =>
    floatingUpload.resolveRequest(skipNames),
  'system:setLocale': (locale: unknown) => {
    if (
      typeof locale !== 'string' ||
      !['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR'].includes(locale)
    )
      throw new Error('Unsupported language')
    appLocale = locale as AppLocale
    floatingUpload.setLocale(appLocale)
  },

  'objects:discardPreview': (value: string) => {
    if (!URL.canParse(value)) return
    const url = new URL(value)
    if (url.origin === oss.previewOrigin && url.pathname.startsWith('/object/'))
      oss.discardObjectPreview(url.pathname.slice(8))
  },
  'files:pickUpload': async (kind: 'files' | 'folder') => {
    const paths = await native<string[]>('pick', {
      kind,
      title: translate(appLocale, '选择上传内容'),
      directory: lastUploadDirectory
    })
    if (paths.length) lastUploadDirectory = kind === 'folder' ? paths[0] : dirname(paths[0])
    return paths
  },
  'files:pickDownloadFolder': async () => {
    const paths = await native<string[]>('pick', {
      kind: 'folder',
      download: true,
      title: translate(appLocale, '选择下载位置'),
      directory: lastDownloadDirectory
    })
    if (paths.length) lastDownloadDirectory = paths[0]
    return paths[0] ?? null
  },
  'system:getVersion': () => APP_VERSION,
  'system:getReleaseNotes': () => RELEASE_NOTES,
  'updates:getState': () => updates.getState(),
  'updates:check': () => updates.check(),
  'updates:download': () => updates.download(),
  'updates:install': () => updates.install()
}

void startMediaServer(oss).then(({ origin }) => {
  oss.previewOrigin = origin
  serve(handlers)
  if (process.env.OSS_BROWSER_RELEASE === '1') setTimeout(() => void updates.check(), 5000)
})
