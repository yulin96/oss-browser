import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { OssBrowserApi, TransferItem } from '../../shared/types'

declare global {
  interface Window {
    ossBrowser: OssBrowserApi
  }
}

function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  while (args.length && args.at(-1) === undefined) args.pop()
  return invoke<T>('dispatch', { channel, args }).catch((error) => {
    throw new Error(String(error))
  })
}

function subscription(promise: Promise<UnlistenFn>): UnlistenFn {
  return () => {
    void promise.then((remove) => remove())
  }
}
function on<T>(event: string, listener: (data: T) => void): UnlistenFn {
  return subscription(listen<T>(event, ({ payload }) => listener(payload)))
}

const api: OssBrowserApi = {
  auth: {
    connect: (config) => call('auth:connect', config),
    disconnect: () => call('auth:disconnect'),
    setSecure: (secure) => call('auth:setSecure', secure),
    setCdnCredentials: (credentials) => call('auth:setCdnCredentials', credentials),
    probePermissions: () => call('auth:probePermissions')
  },
  profiles: {
    list: () => call('profiles:list'),
    connect: (id) => call('profiles:connect', id),
    save: (profile) => call('profiles:save', profile),
    setSecure: (id, secure) => call('profiles:setSecure', id, secure),
    setCdnCredentials: (id, credentials) => call('profiles:setCdnCredentials', id, credentials),
    remove: (id) => call('profiles:remove', id),
    clear: () => call('profiles:clear')
  },
  settings: {
    update: (settings) => call('settings:update', settings)
  },
  ram: {
    listUsers: () => call('ram:listUsers'),
    saveUser: (userName, displayName, comments, originalName) =>
      call('ram:saveUser', userName, displayName, comments, originalName),
    removeUser: (userName) => call('ram:removeUser', userName),
    listAccessKeys: (userName) => call('ram:listAccessKeys', userName),
    createAccessKey: (userName) => call('ram:createAccessKey', userName),
    removeAccessKey: (userName, accessKeyId) => call('ram:removeAccessKey', userName, accessKeyId)
  },
  buckets: {
    list: () => call('buckets:list'),
    getStorageStat: (name) => call('buckets:getStorageStat', name),
    getAcl: (name) => call('buckets:getAcl', name),
    create: (name, region, acl) => call('buckets:create', name, region, acl),
    remove: (name) => call('buckets:remove', name),
    setAcl: (name, acl) => call('buckets:setAcl', name, acl),
    listMultipart: (name) => call('buckets:listMultipart', name),
    abortMultipartBatch: (bucket, uploads) => call('buckets:abortMultipartBatch', bucket, uploads),
    abortMultipart: (bucket, name, uploadId) =>
      call('buckets:abortMultipart', bucket, name, uploadId)
  },
  objects: {
    list: (bucket, prefix, marker) => call('objects:list', bucket, prefix, marker),
    scan: (bucket, prefix, marker, keyword) =>
      call('objects:scan', bucket, prefix, marker, keyword),
    createFolder: (bucket, path) => call('objects:createFolder', bucket, path),
    remove: (bucket, names) => call('objects:remove', bucket, names),
    copy: (bucket, source, target) => call('objects:copy', bucket, source, target),
    move: (bucket, source, target) => call('objects:move', bucket, source, target),
    transfer: (bucket, items, targetPath, move) =>
      call('objects:transfer', bucket, items, targetPath, move),
    isPublic: (bucket, name) => call('objects:isPublic', bucket, name),
    setAcl: (bucket, name, acl) => call('objects:setAcl', bucket, name, acl),
    setHeaders: (bucket, name, headers) => call('objects:setHeaders', bucket, name, headers),
    signedUrl: (bucket, name, expires, process) =>
      call('objects:signedUrl', bucket, name, expires, process),
    signedUrls: (bucket, names, expires) => call('objects:signedUrls', bucket, names, expires),
    defaultDomain: (bucket) => call('objects:defaultDomain', bucket),
    preparePreview: (bucket, name) => call('objects:preparePreview', bucket, name),
    discardPreview: (url) => call('objects:discardPreview', url),
    imageDimensions: (bucket, name) => call('objects:imageDimensions', bucket, name),
    readText: (bucket, name) => call('objects:readText', bucket, name),
    saveText: (bucket, name, content, etag) =>
      call('objects:saveText', bucket, name, content, etag),
    createSymlink: (bucket, name, target) => call('objects:createSymlink', bucket, name, target),
    restore: (bucket, names, days) => call('objects:restore', bucket, names, days),
    details: (bucket, name) => call('objects:details', bucket, name),
    domains: (bucket) => call('objects:domains', bucket)
  },
  cache: {
    domains: () => call('cache:domains'),
    refresh: (request) => call('cache:refresh', request),
    tasks: (domainName, taskId) => call('cache:tasks', domainName, taskId),
    quota: (domainName) => call('cache:quota', domainName)
  },
  files: {
    onDrop: (listener) =>
      subscription(
        getCurrentWindow().onDragDropEvent(({ payload }) => {
          if (payload.type === 'enter') listener(null, true)
          if (payload.type === 'leave') listener(null, false)
          if (payload.type === 'drop') listener(payload.paths, false)
        })
      ),
    pickUpload: (kind) => call('files:pickUpload', kind),
    pickDownloadFolder: () => call('files:pickDownloadFolder'),
    findUploadConflicts: (bucket, prefix, paths) =>
      call('files:findUploadConflicts', bucket, prefix, paths),
    discardUploadPreparation: (id) => call('files:discardUploadPreparation', id),
    upload: (bucket, prefix, paths, options) =>
      call('files:upload', bucket, prefix, paths, options),
    download: (bucket, items, destination) => call('files:download', bucket, items, destination)
  },
  transfers: {
    restartUpload: (id) => call('transfers:restartUpload', id),
    retry: (id) => call('transfers:retry', id),
    retryFailed: (direction) => call('transfers:retryFailed', direction),
    cancel: (id) => call('transfers:cancel', id),
    pauseAll: (direction) => call('transfers:pauseAll', direction),
    resumeAll: (direction) => call('transfers:resumeAll', direction),
    cancelAll: (direction) => call('transfers:cancelAll', direction)
  },
  floatingUpload: {
    getState: () => call('floating-upload:getState'),
    toggle: (suggestedTarget) => call('floating-upload:toggle', suggestedTarget),
    setTarget: (target) => call('floating-upload:setTarget', target),
    close: () => call('floating-upload:close'),
    showMenu: (suggestedTarget) => call('floating-upload:showMenu', suggestedTarget),
    setExpanded: (expanded, duration) => call('floating-upload:setExpanded', expanded, duration),
    getPosition: () => call('floating-upload:getPosition'),
    moveTo: (position) => call('floating-upload:moveTo', position),
    finishMove: () => call('floating-upload:finishMove'),
    upload: (paths) => call('floating-upload:upload', paths),
    resolveRequest: (skipNames) => call('floating-upload:resolveRequest', skipNames),
    onState: (listener) => on('floating-upload:state', listener),
    onRequest: (listener) => on('floating-upload:request', listener)
  },
  system: {
    platform:
      import.meta.env.TAURI_ENV_PLATFORM === 'darwin'
        ? 'darwin'
        : import.meta.env.TAURI_ENV_PLATFORM === 'windows'
          ? 'win32'
          : 'linux',
    setLocale: (locale) => call('system:setLocale', locale),
    getVersion: () => call('system:getVersion'),
    getReleaseNotes: () => call('system:getReleaseNotes'),
    openExternal: (url) => call('system:openExternal', url),
    revealFile: (path) => call('system:revealFile', path),
    writeClipboard: (text) => call('system:writeClipboard', text)
  },
  window: {
    minimize: () => getCurrentWindow().minimize(),
    close: () => getCurrentWindow().close(),
    isMaximized: () => getCurrentWindow().isMaximized(),
    toggleMaximize: async () => {
      await getCurrentWindow().toggleMaximize()
      return getCurrentWindow().isMaximized()
    },
    onMaximizeChange: (listener) =>
      subscription(
        getCurrentWindow().onResized(() => {
          void getCurrentWindow().isMaximized().then(listener)
        })
      )
  },
  updates: {
    getState: () => call('updates:getState'),
    check: () => call('updates:check'),
    download: () => call('updates:download'),
    install: () => call('updates:install')
  },
  onTransfer: (listener) =>
    on<TransferItem[]>('transfer:progress', (items) => items.forEach(listener)),
  onUpdate: (listener) => on('update:status', listener)
}

if (isTauri()) window.ossBrowser = api
