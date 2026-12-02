import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppPlatform,
  FloatingUploadRequest,
  FloatingUploadState,
  OssBrowserApi,
  TransferItem,
  UpdateState
} from '../shared/types'

const api: OssBrowserApi = {
  auth: {
    connect: (config) => ipcRenderer.invoke('auth:connect', config),
    disconnect: () => ipcRenderer.invoke('auth:disconnect'),
    setSecure: (secure) => ipcRenderer.invoke('auth:setSecure', secure),
    setCdnCredentials: (credentials) => ipcRenderer.invoke('auth:setCdnCredentials', credentials),
    probePermissions: () => ipcRenderer.invoke('auth:probePermissions')
  },
  profiles: {
    list: () => ipcRenderer.invoke('profiles:list'),
    connect: (id) => ipcRenderer.invoke('profiles:connect', id),
    save: (profile) => ipcRenderer.invoke('profiles:save', profile),
    setSecure: (id, secure) => ipcRenderer.invoke('profiles:setSecure', id, secure),
    setCdnCredentials: (id, credentials) =>
      ipcRenderer.invoke('profiles:setCdnCredentials', id, credentials),
    remove: (id) => ipcRenderer.invoke('profiles:remove', id),
    clear: () => ipcRenderer.invoke('profiles:clear')
  },
  settings: {
    update: (settings) => ipcRenderer.invoke('settings:update', settings)
  },
  ram: {
    listUsers: () => ipcRenderer.invoke('ram:listUsers'),
    saveUser: (userName, displayName, comments, originalName) =>
      ipcRenderer.invoke('ram:saveUser', userName, displayName, comments, originalName),
    removeUser: (userName) => ipcRenderer.invoke('ram:removeUser', userName),
    listAccessKeys: (userName) => ipcRenderer.invoke('ram:listAccessKeys', userName),
    createAccessKey: (userName) => ipcRenderer.invoke('ram:createAccessKey', userName),
    removeAccessKey: (userName, accessKeyId) =>
      ipcRenderer.invoke('ram:removeAccessKey', userName, accessKeyId)
  },
  buckets: {
    list: () => ipcRenderer.invoke('buckets:list'),
    getStorageStat: (name) => ipcRenderer.invoke('buckets:getStorageStat', name),
    getAcl: (name) => ipcRenderer.invoke('buckets:getAcl', name),
    create: (name, region, acl) => ipcRenderer.invoke('buckets:create', name, region, acl),
    remove: (name) => ipcRenderer.invoke('buckets:remove', name),
    setAcl: (name, acl) => ipcRenderer.invoke('buckets:setAcl', name, acl),
    listMultipart: (name) => ipcRenderer.invoke('buckets:listMultipart', name),
    abortMultipartBatch: (bucket, uploads) =>
      ipcRenderer.invoke('buckets:abortMultipartBatch', bucket, uploads),
    abortMultipart: (bucket, name, uploadId) =>
      ipcRenderer.invoke('buckets:abortMultipart', bucket, name, uploadId)
  },
  objects: {
    list: (bucket, prefix, marker) => ipcRenderer.invoke('objects:list', bucket, prefix, marker),
    scan: (bucket, prefix, marker, keyword) =>
      ipcRenderer.invoke('objects:scan', bucket, prefix, marker, keyword),
    createFolder: (bucket, path) => ipcRenderer.invoke('objects:createFolder', bucket, path),
    remove: (bucket, names) => ipcRenderer.invoke('objects:remove', bucket, names),
    copy: (bucket, source, target) => ipcRenderer.invoke('objects:copy', bucket, source, target),
    move: (bucket, source, target) => ipcRenderer.invoke('objects:move', bucket, source, target),
    transfer: (bucket, items, targetPath, move) =>
      ipcRenderer.invoke('objects:transfer', bucket, items, targetPath, move),
    isPublic: (bucket, name) => ipcRenderer.invoke('objects:isPublic', bucket, name),
    setAcl: (bucket, name, acl) => ipcRenderer.invoke('objects:setAcl', bucket, name, acl),
    setHeaders: (bucket, name, headers) =>
      ipcRenderer.invoke('objects:setHeaders', bucket, name, headers),
    signedUrl: (bucket, name, expires, process) =>
      ipcRenderer.invoke('objects:signedUrl', bucket, name, expires, process),
    signedUrls: (bucket, names, expires) =>
      ipcRenderer.invoke('objects:signedUrls', bucket, names, expires),
    defaultDomain: (bucket) => ipcRenderer.invoke('objects:defaultDomain', bucket),
    preparePreview: (bucket, name) => ipcRenderer.invoke('objects:preparePreview', bucket, name),
    discardPreview: (url) => ipcRenderer.invoke('objects:discardPreview', url),
    imageDimensions: (bucket, name) => ipcRenderer.invoke('objects:imageDimensions', bucket, name),
    readText: (bucket, name) => ipcRenderer.invoke('objects:readText', bucket, name),
    saveText: (bucket, name, content, etag) =>
      ipcRenderer.invoke('objects:saveText', bucket, name, content, etag),
    createSymlink: (bucket, name, target) =>
      ipcRenderer.invoke('objects:createSymlink', bucket, name, target),
    restore: (bucket, names, days) => ipcRenderer.invoke('objects:restore', bucket, names, days),
    details: (bucket, name) => ipcRenderer.invoke('objects:details', bucket, name),
    domains: (bucket) => ipcRenderer.invoke('objects:domains', bucket)
  },
  cache: {
    domains: () => ipcRenderer.invoke('cache:domains'),
    refresh: (request) => ipcRenderer.invoke('cache:refresh', request),
    tasks: (domainName, taskId) => ipcRenderer.invoke('cache:tasks', domainName, taskId),
    quota: (domainName) => ipcRenderer.invoke('cache:quota', domainName)
  },
  files: {
    getPathForFile: (file) => webUtils.getPathForFile(file),
    pickUpload: (kind) => ipcRenderer.invoke('files:pickUpload', kind),
    pickDownloadFolder: () => ipcRenderer.invoke('files:pickDownloadFolder'),
    findUploadConflicts: (bucket, prefix, paths) =>
      ipcRenderer.invoke('files:findUploadConflicts', bucket, prefix, paths),
    discardUploadPreparation: (id) => ipcRenderer.invoke('files:discardUploadPreparation', id),
    upload: (bucket, prefix, paths, options) =>
      ipcRenderer.invoke('files:upload', bucket, prefix, paths, options),
    download: (bucket, items, destination) =>
      ipcRenderer.invoke('files:download', bucket, items, destination)
  },
  transfers: {
    restartUpload: (id) => ipcRenderer.invoke('transfers:restartUpload', id),
    retry: (id) => ipcRenderer.invoke('transfers:retry', id),
    retryFailed: (direction) => ipcRenderer.invoke('transfers:retryFailed', direction),
    cancel: (id) => ipcRenderer.invoke('transfers:cancel', id),
    pauseAll: (direction) => ipcRenderer.invoke('transfers:pauseAll', direction),
    resumeAll: (direction) => ipcRenderer.invoke('transfers:resumeAll', direction),
    cancelAll: (direction) => ipcRenderer.invoke('transfers:cancelAll', direction)
  },
  floatingUpload: {
    getState: () => ipcRenderer.invoke('floating-upload:getState'),
    toggle: (suggestedTarget) => ipcRenderer.invoke('floating-upload:toggle', suggestedTarget),
    setTarget: (target) => ipcRenderer.invoke('floating-upload:setTarget', target),
    close: () => ipcRenderer.invoke('floating-upload:close'),
    showMenu: (suggestedTarget) => ipcRenderer.invoke('floating-upload:showMenu', suggestedTarget),
    setExpanded: (expanded, duration) =>
      ipcRenderer.invoke('floating-upload:setExpanded', expanded, duration),
    getPosition: () => ipcRenderer.invoke('floating-upload:getPosition'),
    moveTo: (position) => ipcRenderer.invoke('floating-upload:moveTo', position),
    finishMove: () => ipcRenderer.invoke('floating-upload:finishMove'),
    upload: (paths) => ipcRenderer.invoke('floating-upload:upload', paths),
    resolveRequest: (skipNames) => ipcRenderer.invoke('floating-upload:resolveRequest', skipNames),
    onState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: FloatingUploadState): void =>
        listener(state)
      ipcRenderer.on('floating-upload:state', handler)
      return () => ipcRenderer.removeListener('floating-upload:state', handler)
    },
    onRequest: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, request: FloatingUploadRequest): void =>
        listener(request)
      ipcRenderer.on('floating-upload:request', handler)
      return () => ipcRenderer.removeListener('floating-upload:request', handler)
    }
  },
  system: {
    platform: process.platform as AppPlatform,
    setLocale: (locale) => ipcRenderer.invoke('system:setLocale', locale),
    getVersion: () => ipcRenderer.invoke('system:getVersion'),
    getReleaseNotes: () => ipcRenderer.invoke('system:getReleaseNotes'),
    openExternal: (url) => ipcRenderer.invoke('system:openExternal', url),
    revealFile: (path) => ipcRenderer.invoke('system:revealFile', path),
    writeClipboard: (text) => ipcRenderer.invoke('system:writeClipboard', text)
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximizeChange: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void =>
        listener(maximized)
      ipcRenderer.on('window:maximize-change', handler)
      return () => ipcRenderer.removeListener('window:maximize-change', handler)
    }
  },
  updates: {
    getState: () => ipcRenderer.invoke('updates:getState'),
    check: () => ipcRenderer.invoke('updates:check'),
    download: () => ipcRenderer.invoke('updates:download'),
    install: () => ipcRenderer.invoke('updates:install')
  },
  onTransfer: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, item: TransferItem): void => listener(item)
    ipcRenderer.on('transfer:progress', handler)
    return () => ipcRenderer.removeListener('transfer:progress', handler)
  },
  onUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState): void => listener(state)
    ipcRenderer.on('update:status', handler)
    return () => ipcRenderer.removeListener('update:status', handler)
  }
}

contextBridge.exposeInMainWorld('ossBrowser', api)
