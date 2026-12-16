import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppController, type AppController } from './useAppController'

vi.mock('../i18n', () => ({ t: (key: string) => key, setLocale: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

async function fixture(): Promise<{
  controller: AppController
  setHeaders: ReturnType<typeof vi.fn>
  pickDownloadFolder: ReturnType<typeof vi.fn>
  download: ReturnType<typeof vi.fn>
  defaultDomain: ReturnType<typeof vi.fn>
  domains: ReturnType<typeof vi.fn>
  signedUrl: ReturnType<typeof vi.fn>
}> {
  const setHeaders = vi.fn(async () => undefined)
  const pickDownloadFolder = vi.fn(async () => '/tmp/download')
  const download = vi.fn(async () => true)
  const defaultDomain = vi.fn(async () => 'bucket.custom.example.com')
  const domains = vi.fn(async () => ['assets.example.com'])
  const signedUrl = vi.fn(async () => 'https://bucket.custom.example.com/file.txt?Signature=test')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  vi.stubGlobal('document', { documentElement: { dataset: {} } })
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    ossBrowser: {
      auth: { connect: vi.fn() },
      system: { platform: 'darwin' },
      objects: {
        defaultDomain,
        domains,
        signedUrl,
        isPublic: vi.fn(async () => false),
        details: async () => ({
          headers: {
            'cache-control': 'max-age=60',
            'content-type': 'text/plain',
            'content-disposition': 'attachment'
          },
          metadata: {}
        }),
        setHeaders
      },
      files: { onDrop: () => () => {}, pickDownloadFolder, download },
      profiles: {
        connect: async () => ({
          profile: {
            id: 'new-endpoint|new-key',
            label: 'new account',
            endpoint: 'new-endpoint',
            endpointMode: 'custom',
            accessKeyId: 'new-key',
            secure: true,
            remember: false,
            hasCdnCredentials: false
          },
          buckets: []
        })
      }
    }
  })
  let controller!: AppController
  await renderToString(
    createSSRApp({
      setup() {
        controller = useAppController()
        return () => null
      }
    })
  )
  controller.currentBucket.value = { name: 'bucket', region: '' }
  controller.objects.value = [
    { name: 'file.txt', displayName: 'file.txt', size: 1, isDirectory: false }
  ]
  controller.selectedNames.value = new Set(['file.txt'])
  return { controller, setHeaders, pickDownloadFolder, download, defaultDomain, domains, signedUrl }
}

describe('object action contracts', () => {
  it.each(['项目', 'nested/child/'])('enters the exact folder created for %j', async (name) => {
    const { controller } = await fixture()
    const createFolder = vi.fn(async () => undefined)
    const list = vi.fn(async () => ({ objects: [], isTruncated: false }))
    Object.assign(window.ossBrowser.objects, { createFolder, list })
    const bucket = controller.currentBucket.value!
    await controller.fileBrowser.visit(bucket, 'parent/')
    controller.openModal('create-folder')
    controller.objectForm.name = name
    await controller.createFolder()

    const child = `parent/${name.endsWith('/') ? name : `${name}/`}`
    expect(createFolder).toHaveBeenCalledExactlyOnceWith('bucket', child)
    expect(list).toHaveBeenLastCalledWith('bucket', child, undefined)
    expect(controller.navigationHistory.value).toEqual([
      'oss://bucket/parent/',
      `oss://bucket/${child}`
    ])
    expect(controller.modal.value).toBeNull()
  })

  it('keeps the new-folder form open if creation fails', async () => {
    const { controller } = await fixture()
    Object.assign(window.ossBrowser.objects, {
      createFolder: vi.fn().mockRejectedValue(new Error('AccessDenied')),
      list: vi.fn()
    })
    controller.openModal('create-folder')
    controller.objectForm.name = 'denied'
    await controller.createFolder()

    expect(controller.modal.value).toBe('create-folder')
    expect(controller.createFolderTask.error.value).toBe('AccessDenied')
    expect(window.ossBrowser.objects.list).not.toHaveBeenCalled()
  })

  it('does not enter a newly created folder after the user navigates elsewhere', async () => {
    const { controller } = await fixture()
    const pending = Promise.withResolvers<void>()
    const list = vi.fn(async () => ({ objects: [], isTruncated: false }))
    Object.assign(window.ossBrowser.objects, { createFolder: () => pending.promise, list })
    const bucket = controller.currentBucket.value!
    await controller.fileBrowser.visit(bucket, 'parent/')
    controller.openModal('create-folder')
    controller.objectForm.name = 'new'
    const creating = controller.createFolder()
    await controller.fileBrowser.visit(bucket, 'elsewhere/')
    pending.resolve()
    await creating

    expect(controller.prefix.value).toBe('elsewhere/')
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('uses a snapshot of the selected files for batch links and leaves out folders', async () => {
    const { controller, signedUrl } = await fixture()
    const signedUrls = vi.fn(async (_bucket: string, names: string[]) =>
      names.map((name) => `https://bucket.custom.example.com/${encodeURIComponent(name)}?sig=test`)
    )
    Object.assign(window.ossBrowser.objects, { signedUrls })
    controller.objects.value.push(
      { name: '照片.jpg', displayName: '照片.jpg', size: 1, isDirectory: false },
      { name: 'folder/', displayName: 'folder', size: 0, isDirectory: true }
    )
    controller.selectedNames.value = new Set(['file.txt', 'folder/', '照片.jpg'])
    controller.handleObjectAction('share')
    await vi.waitFor(() => expect(controller.sharePreparing.value).toBe(false))
    controller.selectedNames.value = new Set(['folder/'])
    controller.objectForm.expires = 900
    await controller.createShareLink()
    expect(signedUrls).toHaveBeenCalledExactlyOnceWith('bucket', ['file.txt', '照片.jpg'], 900)
    expect(signedUrl).not.toHaveBeenCalled()
    expect(window.ossBrowser.objects.isPublic).not.toHaveBeenCalled()
    expect(controller.previewUrl.value.split('\n')).toHaveLength(2)
  })

  it('requires fresh credentials and endpoint confirmation for an unreadable profile', async () => {
    const { controller } = await fixture()
    controller.auth.accessKeySecret = 'previous'
    controller.selectProfileForLogin({
      id: 'oss.example|old',
      label: 'old',
      endpoint: 'oss.example',
      endpointMode: 'custom',
      accessKeyId: 'old',
      secure: true,
      remember: true,
      hasCdnCredentials: false,
      needsLogin: true
    })
    expect(controller.selectedLoginProfileId.value).toBeNull()
    expect(controller.auth.accessKeyId).toBe('old')
    expect(controller.auth.accessKeySecret).toBe('')
    expect(controller.auth.endpoint).toBe('')
    expect(controller.errorMessage.value).toContain('重新输入登录信息')
  })

  it.each([
    { remember: false, saveSucceeds: true },
    { remember: true, saveSucceeds: false },
    { remember: true, saveSucceeds: true }
  ])(
    'stores a session only after requested secure storage succeeds (%j)',
    async ({ remember, saveSucceeds }) => {
      const { controller } = await fixture()
      const profile = { name: 'bucket', region: '' }
      vi.mocked(window.ossBrowser.auth.connect).mockResolvedValue([profile])
      const save = vi.fn(async () => {
        if (!saveSucceeds) throw new Error('fixture secure storage is unavailable')
      })
      Object.assign(window.ossBrowser.profiles, { save, list: async () => [] })
      Object.assign(controller.auth, {
        accessKeyId: 'test-id',
        accessKeySecret: 'fixture-secret',
        remember
      })
      await controller.login()

      expect(controller.loggedIn.value).toBe(true)
      expect(controller.auth.accessKeySecret).toBe('')
      expect(save).toHaveBeenCalledTimes(Number(remember))
      const writes = vi
        .mocked(localStorage.setItem)
        .mock.calls.filter(([key]) => key === 'oss-browser-session')
      if (remember && saveSucceeds) {
        expect(writes).toEqual([
          ['oss-browser-session', JSON.stringify({ profileId: controller.profileId() })]
        ])
      } else {
        expect(writes).toEqual([])
      }
      if (remember && !saveSucceeds) {
        expect(controller.auth.remember).toBe(false)
        expect(controller.errorMessage.value).toBe('fixture secure storage is unavailable')
      }
    }
  )

  it.each(['\n', '\r\n'])(
    'changes the CDN domain as one transaction with %j lines',
    async (eol) => {
      const { controller } = await fixture()
      controller.cacheForm.domainName = 'old.example.com'
      controller.selectedCdnDomain.value = 'new.example.com'
      const urls = [
        'http://old.example.com:8080/dir/%E5%9B%BE?q=a+b#part',
        'https://old.example.com/other?token=old.example.com'
      ]
      controller.cacheForm.objectPath = [' ', urls[0], '', urls[1], ' '].join(eol)
      controller.updateCacheDomain()
      expect(controller.cacheForm.domainName).toBe('new.example.com')
      expect(controller.cacheForm.objectPath.split('\n')).toEqual(
        urls.map((url) => url.replace('://old.example.com', '://new.example.com'))
      )

      const previousText = [urls[0], 'invalid refresh URL', urls[1]].join(eol)
      controller.cacheForm.objectPath = previousText
      controller.selectedCdnDomain.value = 'another.example.com'
      controller.updateCacheDomain()
      expect(controller.cacheForm.objectPath).toBe(previousText)
      expect(controller.cacheForm.domainName).toBe('new.example.com')
      expect(controller.selectedCdnDomain.value).toBe('new.example.com')
      expect(localStorage.setItem).toHaveBeenCalledTimes(1)
    }
  )

  it('warns about nested contents only when deleting a folder', async () => {
    const { controller } = await fixture()
    controller.removeSelected()
    expect(controller.confirmation.value?.title).toBe('删除所选项目')
    expect(controller.confirmation.value?.description).not.toContain('全部内容')
    controller.objects.value = [
      { name: 'folder/', displayName: 'folder', size: 0, isDirectory: true }
    ]
    controller.selectedNames.value = new Set(['folder/'])
    controller.removeSelected()
    expect(controller.confirmation.value?.description).toContain('所选文件夹及其中全部内容也会删除')
  })

  it('deletes only the objects named by the original confirmation', async () => {
    const { controller } = await fixture()
    const remove = vi.fn(async () => undefined)
    Object.assign(window.ossBrowser.objects, {
      remove,
      list: vi.fn(async () => ({ objects: [], isTruncated: false }))
    })
    controller.removeSelected()
    controller.selectedNames.value = new Set()
    await controller.confirmation.value!.action()
    expect(remove).toHaveBeenCalledExactlyOnceWith('bucket', ['file.txt'])
  })

  it('keeps earlier selections and coalesces repeated load-more clicks', async () => {
    const { controller } = await fixture()
    const first = controller.objects.value[0]
    const list = vi
      .fn()
      .mockResolvedValueOnce({ objects: [first], isTruncated: true, nextMarker: 'next' })
      .mockResolvedValueOnce({ objects: [{ ...first, name: 'two.txt' }], isTruncated: false })
    Object.assign(window.ossBrowser.objects, {
      list,
      scan: vi.fn(async () => ({ directories: 0, files: 1, isTruncated: false }))
    })
    await controller.loadObjects()
    controller.toggleSelection(first)
    await Promise.all([controller.loadObjects(true), controller.loadObjects(true)])
    expect(controller.objects.value.map((item) => item.name)).toEqual(['file.txt', 'two.txt'])
    expect([...controller.selectedNames.value]).toEqual(['file.txt'])
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('clears temporary credentials and the remembered session when logging out', async () => {
    const { controller } = await fixture()
    Object.assign(window.ossBrowser, { auth: { disconnect: vi.fn(async () => undefined) } })
    Object.assign(controller.auth, {
      accessKeySecret: 'temporary',
      stsToken: 'temporary',
      cdnCredentials: { accessKeyId: 'test', accessKeySecret: 'temporary' }
    })
    await controller.logout()
    expect(controller.auth.accessKeySecret).toBe('')
    expect(controller.auth.stsToken).toBe('')
    expect(controller.auth.cdnCredentials).toBeUndefined()
    expect(localStorage.removeItem).toHaveBeenCalledWith('oss-browser-session')
  })

  it('saves the open text file and keeps edits typed while saving', async () => {
    const { controller } = await fixture()
    let finish!: (etag: string) => void
    const saveText = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve
        })
    )
    Object.assign(window.ossBrowser.objects, {
      readText: async () => ({ content: 'original', etag: 'v1' }),
      saveText
    })
    await controller.openPreview()
    controller.previewText.value = 'first edit'
    const saving = controller.savePreviewText()
    controller.selectedNames.value = new Set()
    controller.previewText.value = 'later edit'
    await controller.savePreviewText()
    expect(saveText).toHaveBeenCalledExactlyOnceWith('bucket', 'file.txt', 'first edit', 'v1')
    finish('v2')
    await saving
    expect(controller.modal.value).toBe('preview')
    expect(controller.previewText.value).toBe('later edit')
    const again = controller.savePreviewText()
    expect(saveText).toHaveBeenLastCalledWith('bucket', 'file.txt', 'later edit', 'v2')
    finish('v3')
    await again
    expect(controller.modal.value).toBeNull()
  })

  it('disables retry for an oversized preview and still permits downloading the file', async () => {
    const { controller, download } = await fixture()
    controller.objects.value[0].size = 6 * 1024 * 1024
    await controller.openPreview()
    expect(controller.previewCanRetry.value).toBe(false)
    expect(controller.previewError.value).toBe('文本预览最大支持 5 MB，请下载后查看。')
    await controller.downloadSelected()
    expect(download).toHaveBeenCalledOnce()
    controller.objects.value = [
      { name: 'image.png', displayName: 'image.png', size: 100, isDirectory: false }
    ]
    controller.selectedNames.value = new Set(['image.png'])
    await controller.openPreview()
    expect(controller.previewCanRetry.value).toBe(true)
  })
  it('uses the configured default domain with no region and ignores an invalid remembered domain', async () => {
    const { controller, defaultDomain, signedUrl } = await fixture()
    vi.spyOn(localStorage, 'getItem').mockImplementation((key) =>
      key.startsWith('oss-browser-domain:') ? 'bucket..aliyuncs.com' : null
    )
    controller.handleObjectAction('share')
    await vi.waitFor(() => expect(controller.sharePreparing.value).toBe(false))
    expect(defaultDomain).toHaveBeenCalledExactlyOnceWith('bucket')
    expect(controller.domainOptions.value).toEqual([
      'bucket.custom.example.com',
      'assets.example.com'
    ])
    expect(controller.selectedDomain.value).toBe('bucket.custom.example.com')
    await controller.createShareLink()
    expect(controller.previewUrl.value).toBe(await signedUrl.mock.results[0].value)
  })

  it('keeps the default address when domain discovery is denied and permits an explicit CNAME', async () => {
    const { controller, domains } = await fixture()
    domains.mockRejectedValueOnce(new Error('AccessDenied'))
    controller.handleObjectAction('share')
    await vi.waitFor(() => expect(controller.sharePreparing.value).toBe(false))
    expect(controller.domainOptions.value).toEqual(['bucket.custom.example.com'])
    await controller.createShareLink()
    expect(controller.previewUrl.value).toBe(
      'https://bucket.custom.example.com/file.txt?Signature=test'
    )
    controller.selectedDomain.value = 'assets.example.com'
    await controller.createShareLink()
    expect(controller.previewUrl.value).toBe('https://assets.example.com/file.txt?Signature=test')
  })

  it('uses the configured host for unsigned public addresses', async () => {
    const { controller, signedUrl } = await fixture()
    vi.spyOn(window.ossBrowser.objects, 'isPublic').mockResolvedValue(true)
    controller.handleObjectAction('share')
    await vi.waitFor(() => expect(controller.sharePreparing.value).toBe(false))
    expect(controller.previewUrl.value).toBe('https://bucket.custom.example.com/file.txt')
    expect(signedUrl).not.toHaveBeenCalled()
  })

  it('reports default-domain failures and does not generate a link with stale domain state', async () => {
    const { controller, defaultDomain, signedUrl } = await fixture()
    controller.selectedDomain.value = 'stale.example.com'
    defaultDomain.mockRejectedValueOnce(new Error('domain unavailable'))
    controller.handleObjectAction('share')
    await vi.waitFor(() => expect(controller.sharePreparing.value).toBe(false))
    expect(controller.errorMessage.value).toBe('domain unavailable')
    expect(controller.selectedDomain.value).toBe('')
    await controller.createShareLink()
    expect(controller.previewUrl.value).toBe('')
    expect(signedUrl).not.toHaveBeenCalled()
  })

  it('submits null to delete cleared single-object headers', async () => {
    const { controller, setHeaders } = await fixture()
    controller.handleObjectAction('headers')
    await vi.waitFor(() => expect(controller.modal.value).toBe('headers'))
    controller.objectForm.cacheControl = ''
    controller.objectForm.contentDisposition = ''
    await controller.applyHeaders()
    expect(setHeaders).toHaveBeenCalledExactlyOnceWith('bucket', 'file.txt', {
      'Cache-Control': null,
      'Content-Type': 'text/plain',
      'Content-Disposition': null
    })
  })

  it('keeps blank headers unchanged when editing multiple objects', async () => {
    const { controller, setHeaders } = await fixture()
    controller.objects.value.push({
      name: 'second.txt',
      displayName: 'second.txt',
      size: 1,
      isDirectory: false
    })
    controller.selectedNames.value = new Set(['file.txt', 'second.txt'])
    controller.handleObjectAction('headers')
    await vi.waitFor(() => expect(controller.modal.value).toBe('headers'))
    controller.objectForm.cacheControl = 'no-cache'
    await controller.applyHeaders()
    expect(setHeaders.mock.calls).toEqual([
      ['bucket', 'file.txt', { 'Cache-Control': 'no-cache' }],
      ['bucket', 'second.txt', { 'Cache-Control': 'no-cache' }]
    ])
  })

  it('does not start a download selected before an account switch', async () => {
    const { controller, pickDownloadFolder, download } = await fixture()
    let choose!: (path: string) => void
    pickDownloadFolder.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          choose = resolve
        })
    )
    const pending = controller.downloadSelected()
    await controller.useProfile({
      id: 'new-endpoint|new-key',
      label: 'new account',
      endpoint: 'new-endpoint',
      endpointMode: 'custom',
      accessKeyId: 'new-key',
      secure: true,
      remember: false,
      hasCdnCredentials: false
    })
    choose('/tmp/download')
    await pending
    expect(download).not.toHaveBeenCalled()
  })
})
