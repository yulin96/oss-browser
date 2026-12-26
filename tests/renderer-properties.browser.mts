import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { availableParallelism } from 'node:os'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { createServer, type Plugin, type ViteDevServer } from 'vite'
import type { ObjectInfo, OssBrowserApi, TransferItem } from '../src/shared/types.js'

interface PreviewFixture {
  kind: string
  name: string
  url?: string
  language?: string
}

declare global {
  interface Window {
    ossBrowser: OssBrowserApi
    fixtureCalls: string[]
    reportFixtureTransfer: (item: TransferItem) => void
    setPreviewFixture: (object: PreviewFixture, content: string) => void
  }
}

const renderer = fileURLToPath(new URL('../src/renderer/', import.meta.url))
const rendererSource = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))
const previewFixturePath = '/@id/__x00__oss-browser-preview-fixture'
const previewFixture: Plugin = {
  name: 'oss-browser-preview-fixture',
  load(id) {
    if (id !== '\0oss-browser-preview-fixture') return
    return `
import { createApp, h, ref } from 'vue'
import { TooltipProvider } from 'reka-ui'
import SharePreviewDialogs from '@/components/SharePreviewDialogs.vue'
const controller = {
  modal: ref('preview'),
  objectPreview: ref(),
  previewText: ref('')
}
const host = document.createElement('div')
document.body.append(host)
createApp({ render: () => h(TooltipProvider, {}, {
  default: () => h(SharePreviewDialogs, { controller })
}) }).directive('keyboard-click', {}).mount(host)
window.setPreviewFixture = (object, content) => {
  controller.objectPreview.value = object
  controller.previewText.value = content
}
`
  }
}

const workspaceObjects = [
  ['alpha', '2026-10-10'],
  ['bravo', '2026-10-01'],
  ['charlie', '2026-10-10'],
  ['delta', '2026-10-05']
].map(([name, date]) => ({
  name: `workspace/${name}.txt`,
  displayName: `${name}.txt`,
  size: 1,
  isDirectory: false,
  lastModified: `${date}T12:00:00Z`
}))

function pdfWithRotation(rotation: number): string {
  const drawing = '0 0 0 rg\n0 0 90 150 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Rotate ${rotation} /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = pdf.length
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  return `${pdf}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}

describe(
  'renderer regression properties',
  { timeout: 45_000, concurrency: Math.max(1, Math.min(4, availableParallelism())) },
  () => {
  let server: ViteDevServer
  let browser: Browser
  let origin: string

  before(async () => {
    server = await createServer({
      root: renderer,
      configFile: false,
      resolve: { alias: { '@': rendererSource, '@renderer': rendererSource } },
      plugins: [vue(), tailwindcss(), previewFixture],
      server: { host: '127.0.0.1', port: 0, ws: false }
    })
    await server.listen()
    origin = `http://127.0.0.1:${(server.httpServer?.address() as AddressInfo).port}`
    browser = await chromium.launch({ channel: process.env.OSS_BROWSER_TEST_CHANNEL || undefined })
  })

  after(async () => {
    await browser?.close()
    await server?.close()
  })

  async function workspace(
    test: TestContext,
    {
      width = 1100,
      restore = true,
      paginate = false,
      repeatMarker = false,
      items = workspaceObjects
    } = {}
  ): Promise<Page> {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      locale: 'zh-CN',
      reducedMotion: 'reduce'
    })
    test.after(() => page.close())
    page.setDefaultTimeout(8000)
    await page.addInitScript(
      ({ items, restore, paginate, repeatMarker }) => {
        const bucket = { name: 'fixture-bucket', region: 'oss-cn-hangzhou' }
        const profile = {
          id: 'endpoint|test-id',
          label: 'Fixture Account',
          endpoint: 'endpoint',
          endpointMode: 'custom',
          accessKeyId: 'test-id',
          secure: true,
          remember: true,
          hasCdnCredentials: false,
          presetPath: 'oss://fixture-bucket/workspace/'
        }
        if (restore) {
          localStorage.setItem('oss-browser-session', JSON.stringify({ profileId: profile.id }))
        }
        window.fixtureCalls = []
        const subscribe = () => () => {}
        const finishTransfer = (direction: TransferItem['direction'], name: string): boolean => {
          const transfer = { id: 'file', batchId: 'batch', batchTotal: 1, name, direction }
          window.reportFixtureTransfer({
            ...transfer,
            status: 'running',
            progress: 0.5,
            batchDone: 0
          })
          window.reportFixtureTransfer({ ...transfer, status: 'done', progress: 1, batchDone: 1 })
          return true
        }
        const mockApi = {
          auth: {
            connect: async () => [bucket],
            disconnect: async () => window.fixtureCalls.push('disconnect')
          },
          system: {
            platform: 'darwin',
            getVersion: async () => '1.0.0',
            getReleaseNotes: async () => '',
            setLocale: async () => {},
            writeClipboard: async (text: string) => window.fixtureCalls.push(text)
          },
          settings: { update: async () => {} },
          profiles: {
            list: async () => (restore ? [profile] : []),
            connect: async () => ({ profile, buckets: [bucket] }),
            save: async () => {
              throw new Error('系统安全存储不可用，请启用系统密钥环，或关闭“记住登录信息”后连接')
            },
            remove: async () => window.fixtureCalls.push('remove')
          },
          buckets: { getStorageStat: async () => null },
          objects: {
            list: async (_bucket: string, prefix: string, marker?: string) => {
              if (prefix !== 'workspace/') return { objects: [], isTruncated: false }
              if (!paginate) return { objects: items, isTruncated: false }
              if (!marker)
                return { objects: items.slice(0, 2), isTruncated: true, nextMarker: 'page-2' }
              return {
                objects: items.slice(2),
                isTruncated: repeatMarker,
                nextMarker: repeatMarker ? marker : undefined
              }
            },
            scan: async () => {
              const groupCounts: Record<string, number> = {}
              for (const item of items.slice(2)) {
                const key = String(new Date(item.lastModified).setHours(0, 0, 0, 0))
                groupCounts[key] = (groupCounts[key] || 0) + 1
              }
              return {
                directories: 0,
                files: items.length - 2,
                groupCounts,
                matches: [],
                isTruncated: false
              }
            },
            createFolder: async (_bucket: string, name: string) => window.fixtureCalls.push(name),
            defaultBaseUrl: async () => 'https://bucket.example.com/',
            domains: async () => ['assets.example.com'],
            isPublic: async () => false,
            signedUrls: async (_bucket: string, names: string[], expiry: number) =>
              names.map((name) => `https://bucket.example.com/${name}?expires=${expiry}`),
            readText: async (_bucket: string, name: string) => {
              window.fixtureCalls.push(name)
              return { content: name, etag: 'test-etag' }
            }
          },
          files: {
            onDrop: () => () => {},
            pickUpload: async () => ['/example.txt'],
            findUploadConflicts: async () => ({ id: 'preparation', conflicts: [] }),
            upload: async () => finishTransfer('upload', 'example.txt'),
            pickDownloadFolder: async () => '/fixture-downloads',
            download: async (_bucket: string, files: ObjectInfo[]) =>
              finishTransfer('download', files[0].displayName)
          },
          onUpdate: subscribe,
          onTransfer: (listener: (item: TransferItem) => void) => {
            window.reportFixtureTransfer = listener
            return () => {}
          },
          updates: { getState: async () => ({ status: 'idle' }) }
        }
        window.ossBrowser = mockApi as unknown as OssBrowserApi
      },
      { items, restore, paginate, repeatMarker }
    )
    await page.goto(origin)
    if (restore) {
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>('.address-wrap input')?.value ===
          'oss://fixture-bucket/workspace/'
      )
    }
    return page
  }

  async function preview(page: Page, object: PreviewFixture, content = ''): Promise<void> {
    await page.evaluate(([descriptor, text]) => window.setPreviewFixture(descriptor, text), [
      object,
      content
    ] as const)
  }

  async function preparePreviewFixture(page: Page): Promise<void> {
    await page.addScriptTag({ type: 'module', url: origin + previewFixturePath })
    await page.waitForFunction(() => typeof window.setPreviewFixture === 'function')
  }

  async function expectSelected(page: Page, names: string[]): Promise<void> {
    await page.waitForFunction(
      (expected) => {
        const checked = [...document.querySelectorAll('[data-object-name] input:checked')].map(
          (input) => input.closest<HTMLElement>('[data-object-name]')?.dataset.objectName
        )
        const rows = [...document.querySelectorAll<HTMLElement>('[data-object-name].selected')].map(
          (row) => row.dataset.objectName
        )
        return (
          JSON.stringify(checked.sort()) === JSON.stringify(expected) &&
          JSON.stringify(rows.sort()) === JSON.stringify(expected)
        )
      },
      [...names].sort()
    )
  }

  it('keeps pagination and selection for a whitespace-only search', async (test) => {
    const page = await workspace(test, { paginate: true })
    const first = page.locator('[data-object-name] input').first()
    await first.check()
    await page.locator('.toolbar-search input').fill('   ')
    assert.ok(await first.isChecked())
    assert.ok(await page.getByRole('button', { name: '加载更多', exact: true }).isVisible())
    assert.equal(await page.locator('.search-count-status').count(), 0)
  })

  it('does not present a failed list request as an empty directory', async (test) => {
    const page = await workspace(test)
    await page.evaluate(() => {
      window.ossBrowser.objects.list = async () => {
        throw new Error('AccessDenied')
      }
    })
    await page.locator('.quick-nav [aria-label="刷新"]').click()
    await page.locator('.error-strip').waitFor()
    assert.equal(await page.locator('.empty-state').count(), 0)
  })

  it('keeps the list and selection usable after an invalid continuation until refresh', async (test) => {
    const page = await workspace(test, { paginate: true, repeatMarker: true })
    const first = 'workspace/alpha.txt'
    await page.locator(`[data-object-name="${first}"] input`).click()
    await expectSelected(page, [first])

    const loadMore = page.getByRole('button', { name: '加载更多', exact: true })
    await loadMore.click()
    const error = page
      .getByRole('alert')
      .getByText('服务器返回无效的分页信息，请刷新后重试', { exact: true })
    await error.waitFor()
    assert.equal(await page.locator('[data-object-name]').count(), 2)
    assert.equal(await loadMore.isVisible(), false)
    await expectSelected(page, [first])

    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await loadMore.waitFor()
    assert.equal(await error.isVisible(), false)
  })

  for (const [trigger, title] of [
    ['设置', '设置'],
    ['收藏夹', '收藏管理'],
    ['管理账号', '已保存账号']
  ]) {
    it(`does not open the close tooltip automatically in ${title}`, async (test) => {
      const page = await workspace(test)
      if (trigger === '管理账号')
        await page.getByRole('button', { name: '设置', exact: true }).click()
      const opener = page.getByRole('button', { name: trigger, exact: true })
      if (trigger === '收藏夹') await opener.press('Enter')
      else await opener.click()
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await dialog.waitFor()
      const close = dialog.getByRole('button', { name: '关闭', exact: true })
      const tooltip = page.locator('[data-slot="tooltip-content"]')
      assert.equal(await tooltip.count(), 0)
      assert.ok(await dialog.evaluate((el) => el === document.activeElement))
      if (trigger === '设置') {
        await close.hover()
        await tooltip.waitFor({ state: 'visible' })
        assert.match(await tooltip.innerText(), /关闭/)
        await page.mouse.move(0, 0)
        await tooltip.waitFor({ state: 'hidden' })
      }
      await page.keyboard.press('Tab')
      assert.ok(await close.evaluate((el) => el === document.activeElement))
      await tooltip.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    })
  }

  it('submits a rename with plain Enter only when the action is enabled', async (test) => {
    const page = await workspace(test)
    await page.evaluate(() => {
      window.ossBrowser.objects.move = async (_bucket, _source, target) => {
        window.fixtureCalls.push(target)
      }
    })
    await page.locator('[data-object-name="workspace/alpha.txt"]').click({ button: 'right' })
    await page.locator('.context-menu').getByText('重命名', { exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '重命名' })
    const input = dialog.getByRole('textbox')
    await input.fill('')
    await input.press('Enter')
    await input.fill('新名字.txt')
    await input.press('Shift+Enter')
    await input.dispatchEvent('keydown', { key: 'Enter', repeat: true })
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    await input.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), ['workspace/新名字.txt'])
  })

  it('keeps Enter on a focused cancel button and in multiline text', async (test) => {
    const page = await workspace(test)
    await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
    const folder = page.getByRole('dialog', { name: '新建文件夹' })
    await folder.getByRole('textbox').fill('no-folder')
    await folder.getByRole('button', { name: '取消', exact: true }).press('Enter')
    await folder.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    await page.getByText('alpha.txt', { exact: true }).click()
    const editor = page.getByRole('dialog').locator('textarea')
    await editor.fill('one')
    await editor.press('Enter')
    await editor.pressSequentially('two')
    assert.equal(await editor.inputValue(), 'one\ntwo')
    await editor.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
  })

  it('handles Enter and Escape in the topmost confirmation only', async (test) => {
    const page = await workspace(test)
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '管理账号', exact: true }).click()
    const accounts = page.getByRole('dialog', { name: '已保存账号', exact: true })
    const remove = accounts.getByRole('button', { name: '删除', exact: true })
    const alert = page.getByRole('alertdialog')
    await remove.click()
    await alert.waitFor()
    await page.keyboard.press('Escape')
    await alert.waitFor({ state: 'hidden' })
    assert.ok(await accounts.isVisible())
    await remove.click()
    await alert.waitFor()
    await alert.getByRole('button', { name: '取消', exact: true }).press('Enter')
    await alert.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    await remove.click()
    await alert.waitFor()
    const confirm = alert.getByRole('button', { name: '删除', exact: true })
    await confirm.dispatchEvent('keydown', { key: 'Enter', repeat: true })
    await confirm.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    assert.equal(await alert.getAttribute('data-state'), 'open')
    await page.keyboard.press('Enter')
    await alert.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.fixtureCalls.length > 0)
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), ['remove'])
    assert.ok(await accounts.isVisible())
    await accounts.dispatchEvent('keydown', { key: 'Escape', repeat: true })
    assert.ok(await accounts.isVisible())
    await page.keyboard.press('Escape')
    await accounts.waitFor({ state: 'hidden' })
    assert.ok(await page.getByRole('dialog', { name: '设置', exact: true }).isVisible())
  })

  it('skips a conflicting upload with Enter without replacing the object', async (test) => {
    const page = await workspace(test)
    await page.evaluate(() => {
      window.ossBrowser.files.findUploadConflicts = async () => ({
        id: 'prepared',
        conflicts: [{ name: 'workspace/example.txt', displayName: 'example.txt' }]
      })
      window.ossBrowser.files.upload = async (_bucket, _prefix, _paths, options) => {
        window.fixtureCalls.push(...(options?.skipNames ?? []))
        return true
      }
    })
    await page.getByRole('button', { name: '上传', exact: true }).click()
    await page.locator('.upload-menu').getByText('上传文件', { exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '发现同名文件' })
    await dialog.waitFor()
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), ['workspace/example.txt'])
  })

  it('enters the new folder and adds a back-history entry', async (test) => {
    const page = await workspace(test)
    const address = page.locator('.address-wrap input')
    await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建文件夹' })
    const name = dialog.getByLabel('文件夹名称')
    await name.waitFor()
    assert.ok(await name.evaluate((el) => el === document.activeElement))
    await name.fill('新目录')
    await name.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await address.inputValue(), 'oss://fixture-bucket/workspace/新目录/')
    assert.deepEqual(await page.evaluate(() => window.fixtureCalls), ['workspace/新目录/'])
    await page.getByRole('button', { name: '后退', exact: true }).click()
    assert.equal(await address.inputValue(), 'oss://fixture-bucket/workspace/')
  })

  for (const { width, menu } of [
    { width: 1100, menu: false },
    { width: 1440, menu: true }
  ]) {
    it(`copies one signed link per selected file at ${width}px`, async (test) => {
      const page = await workspace(test, { width })
      await page.locator('[data-object-name="workspace/alpha.txt"] input').click()
      await page.locator('[data-object-name="workspace/bravo.txt"] input').click()
      if (menu) {
        await page.locator('[data-object-name="workspace/alpha.txt"]').click({ button: 'right' })
        await page.locator('.context-menu').getByText('批量复制链接', { exact: true }).click()
      } else {
        await page.getByRole('button', { name: '批量复制链接', exact: true }).click()
      }
      const dialog = page.getByRole('dialog', { name: '批量复制链接' })
      await dialog.getByLabel('访问域名').selectOption('assets.example.com')
      await dialog.getByLabel('有效期（秒）').fill('900')
      if (menu) await page.keyboard.press('Enter')
      else await dialog.getByRole('button', { name: '生成', exact: true }).click()
      const links = dialog.getByLabel('2 条链接')
      await links.waitFor()
      const expected = [
        'https://assets.example.com/workspace/alpha.txt?expires=900',
        'https://assets.example.com/workspace/bravo.txt?expires=900'
      ].join('\n')
      assert.equal(await links.inputValue(), expected)
      if (menu) await page.keyboard.press('Enter')
      else await dialog.getByRole('button', { name: '复制全部链接', exact: true }).click()
      await dialog.getByRole('button', { name: '已复制', exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [expected])
      await expectSelected(page, ['workspace/alpha.txt', 'workspace/bravo.txt'])
    })
  }

  for (const mode of ['列表模式', '图标模式']) {
    it(`shows the full date count while the group checkbox selects only loaded items in ${mode}`, async (test) => {
      const page = await workspace(test, { paginate: true })
      await page.getByRole('button', { name: mode, exact: true }).click()
      await page.getByRole('button', { name: '分组方式', exact: true }).focus()
      await page.getByText('按修改日期分组', { exact: true }).click()
      const newestGroup = page.locator('.object-group-heading [role=checkbox]').first()
      await newestGroup.getByText('已加载 1/2 个对象', { exact: true }).waitFor()
      await newestGroup.click()
      await expectSelected(page, ['workspace/alpha.txt'])
      await page.getByRole('button', { name: '加载更多', exact: true }).click()
      await newestGroup.getByText('2 个对象', { exact: true }).waitFor()
      assert.equal(await newestGroup.getAttribute('aria-checked'), 'mixed')
      await newestGroup.click()
      await expectSelected(page, ['workspace/alpha.txt', 'workspace/charlie.txt'])
    })

    it(`keeps the first page's selection while loading more in ${mode}`, async (test) => {
      const page = await workspace(test, { paginate: true })
      await page.getByRole('button', { name: mode, exact: true }).click()
      const first = 'workspace/alpha.txt'
      await page.locator(`[data-object-name="${first}"] input`).click()
      await expectSelected(page, [first])
      await page.getByRole('button', { name: '加载更多', exact: true }).click()
      await page.locator('[data-object-name="workspace/delta.txt"]').waitFor()
      await expectSelected(page, [first])
      assert.equal(await page.locator('[data-object-name]').count(), workspaceObjects.length)
    })

    it(`selects and shrinks ranges in displayed order in ${mode}`, async (test) => {
      const page = await workspace(test)
      await page.getByRole('button', { name: mode, exact: true }).click()
      await page.getByRole('button', { name: '分组方式', exact: true }).focus()
      await page.getByText('按修改日期分组', { exact: true }).click()
      const displayed = ['alpha', 'charlie', 'delta', 'bravo'].map(
        (name) => `workspace/${name}.txt`
      )
      for (const [anchor, end, shrink] of [
        [0, 3, 1],
        [3, 0, 2]
      ]) {
        await page.getByRole('button', { name: '全选', exact: true }).click()
        await page.getByRole('button', { name: '取消全选', exact: true }).click()
        await expectSelected(page, [])
        const checkbox = (index: number): Locator =>
          page.locator(`[data-object-name="${displayed[index]}"] input`)
        await checkbox(anchor).click()
        await expectSelected(page, [displayed[anchor]])
        await checkbox(end).click({ modifiers: ['Shift'] })
        await expectSelected(
          page,
          displayed.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)
        )
        await checkbox(shrink).click({ modifiers: ['Shift'] })
        await expectSelected(
          page,
          displayed.slice(Math.min(anchor, shrink), Math.max(anchor, shrink) + 1)
        )
      }
      const newestGroup = page.locator('.object-group-heading [role=checkbox]').first()
      await newestGroup.click()
      await expectSelected(page, displayed)
      await newestGroup.click()
      await expectSelected(page, displayed.slice(2))
    })

    it(`matches a forward or reverse drag rectangle and restores selection on Escape in ${mode}`, async (test) => {
      const page = await workspace(test)
      await page.getByRole('button', { name: mode, exact: true }).click()
      const surface = page.locator(mode === '列表模式' ? '.file-table' : '.object-grid-scroll')
      const items = surface.locator('[data-object-name]')
      await items.last().waitFor()
      await page.waitForFunction(() => !document.querySelector('.file-content-enter-active'))
      const boxes = await items.evaluateAll((elements) =>
        elements.map((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect()
          return { name: (element as HTMLElement).dataset.objectName!, left, top, right, bottom }
        })
      )
      const first = boxes[0]
      const last = boxes.at(-1)
      assert.ok(last)
      const start = { x: first.left + 40, y: first.top + 19 }
      const end = { x: last.left + 52, y: last.bottom - 8 }
      const hit = boxes
        .filter(
          ({ left, top, right, bottom }) =>
            left < Math.max(start.x, end.x) &&
            right > Math.min(start.x, end.x) &&
            top < Math.max(start.y, end.y) &&
            bottom > Math.min(start.y, end.y)
        )
        .map(({ name }) => name)
      assert.ok(hit.length >= 2)
      for (const [from, to] of [
        [start, end],
        [end, start]
      ]) {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 8 })
        await expectSelected(page, hit)
        await page.mouse.up()
        await expectSelected(page, hit)
      }
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 13, start.y + 8, { steps: 4 })
      await expectSelected(page, [first.name])
      await page.keyboard.press('Escape')
      await expectSelected(page, hit)
      await page.mouse.move(end.x, end.y)
      await page.mouse.up()
      await expectSelected(page, hit)

      const cancelAll = page.getByRole('button', { name: '取消全选', exact: true })
      if (!(await cancelAll.isVisible())) {
        await page.getByRole('button', { name: '全选', exact: true }).click()
      }
      await cancelAll.click()
      await items.last().locator('input').click()
      await expectSelected(page, [last.name])
      for (const modifier of ['Control', 'Meta', 'Shift']) {
        await page.keyboard.down(modifier)
        await page.mouse.move(start.x, start.y)
        await page.mouse.down()
        await page.mouse.move(start.x + 13, start.y + 8, { steps: 4 })
        await page.mouse.up()
        await page.keyboard.up(modifier)
        await expectSelected(page, [first.name, last.name])
        await items.first().locator('input').click()
        await expectSelected(page, [last.name])
      }
      assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    })

    it(`includes newly reached objects while dragging at the scroll edge in ${mode}`, async (test) => {
      const items = Array.from({ length: 80 }, (_, index) => {
        const name = `item-${String(index).padStart(2, '0')}.txt`
        return { ...workspaceObjects[0], name: `workspace/${name}`, displayName: name }
      })
      const page = await workspace(test, { items })
      await page.getByRole('button', { name: mode, exact: true }).click()
      const surfaceClass = mode === '列表模式' ? '.file-table' : '.object-grid-scroll'
      const surface = page.locator(surfaceClass)
      const first = surface.locator('[data-object-name]').first()
      await first.waitFor()
      await page.waitForFunction(() => !document.querySelector('.file-content-enter-active'))
      const surfaceBox = await surface.boundingBox()
      const firstBox = await first.boundingBox()
      assert.ok(surfaceBox && firstBox)
      const initiallyHidden = await surface
        .locator('[data-object-name]')
        .evaluateAll(
          (elements, bottom) =>
            elements
              .filter((element) => element.getBoundingClientRect().top >= bottom)
              .map((element) => element.getAttribute('data-object-name')!),
          surfaceBox.y + surfaceBox.height
        )
      assert.ok(initiallyHidden.length)
      await page.mouse.move(firstBox.x + 40, firstBox.y + 17)
      await page.mouse.down()
      await page.mouse.move(firstBox.x + 59, surfaceBox.y + surfaceBox.height - 4, { steps: 8 })
      await page.waitForFunction(
        ({ surfaceClass, names }) => {
          const surface = document.querySelector(surfaceClass)
          return (
            !!surface &&
            surface.scrollTop > 0 &&
            names.some((name) =>
              surface.querySelector(`[data-object-name="${name}"] input:checked`)
            )
          )
        },
        { surfaceClass, names: initiallyHidden }
      )
      await page.mouse.up()
      assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    })
  }

  for (const width of [1100, 1440]) {
    it(`keeps address, upload menu, transfer panel and nested confirmation behavior at ${width}px`, async (test) => {
      const page = await workspace(test, { width })
      const address = page.locator('.address-wrap input')
      assert.equal(await address.getAttribute('spellcheck'), 'false')

      const menu = page.locator('.upload-menu')
      assert.equal(await menu.isVisible(), false)
      await page.getByRole('button', { name: '上传', exact: true }).click()
      await menu.waitFor({ state: 'visible' })
      assert.equal(await menu.locator(':scope > div > svg').count(), 2)
      await address.focus()
      await menu.waitFor({ state: 'hidden' })

      const panel = page.locator('.transfer-panel')
      await page.locator('.transfer-panel-trigger').click()
      await panel.waitFor({ state: 'visible' })
      const panelTop = await panel.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).top)
      )
      assert.equal(panelTop, 160)
      await panel.click({ position: { x: 7, y: 7 } })
      assert.equal(await panel.isVisible(), true)
      await page.locator('.top-brand').click()
      await panel.waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.getByRole('button', { name: '管理账号', exact: true }).click()
      const accounts = page.getByRole('dialog', { name: '已保存账号', exact: true })
      await accounts.getByRole('button', { name: '删除', exact: true }).click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor({ state: 'visible' })
      assert.ok(
        await dialog.evaluate(
          (element) =>
            Number(getComputedStyle(element).zIndex) >
            Math.max(
              ...[...document.querySelectorAll('.modal-mask')].map((mask) =>
                Number(getComputedStyle(mask).zIndex)
              )
            )
        )
      )
      await dialog.getByRole('button', { name: '取消', exact: true }).focus()
      for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        assert.ok(await dialog.evaluate((element) => element.contains(document.activeElement)))
      }
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await accounts.isVisible(), true)
      assert.deepEqual(await page.evaluate(() => window.fixtureCalls), [])
    })
  }

  for (const direction of ['upload', 'download']) {
    it(`keeps completed ${direction} in the transfer panel without a completion toast`, async (test) => {
      const page = await workspace(test)
      let name
      if (direction === 'upload') {
        await page.getByRole('button', { name: '上传', exact: true }).click()
        await page.locator('.upload-menu').getByText('上传文件', { exact: true }).click()
        name = 'example.txt'
      } else {
        await page.locator('[data-object-name="workspace/alpha.txt"] input').click()
        await page.getByRole('button', { name: '下载', exact: true }).click()
        name = 'alpha.txt'
      }
      const panel = page.locator('.transfer-panel')
      await panel.getByText(name, { exact: true }).waitFor()
      assert.match(await panel.innerText(), /已完成|完成/)
      assert.equal(await page.locator('.success-toast').isVisible(), false)
    })
  }

  for (const width of [1100, 1440]) {
    it(`surfaces safe-storage failure on the Bucket home at ${width}px without storing a session`, async (test) => {
      const page = await workspace(test, { width, restore: false })
      await page.locator('input[autocomplete=username]').fill('fixture-user')
      await page.locator('input[autocomplete=current-password]').fill('fixture-secret')
      await page.getByRole('button', { name: '连接', exact: true }).click()
      await page.getByText('fixture-bucket', { exact: true }).waitFor()
      const banner = page.locator('.workspace-full > .error-strip')
      await banner.waitFor()
      assert.match(await banner.innerText(), /系统安全存储不可用|系统密钥环/)
      assert.equal(await page.evaluate(() => localStorage.getItem('oss-browser-session')), null)
    })
  }

  for (const rotation of [0, 90, 180, 270]) {
    it(`composes four toolbar rotations with a PDF intrinsic rotation of ${rotation} degrees`, async (test) => {
      const page = await workspace(test)
      await page.route('**/fixture.pdf', (route) =>
        route.fulfill({ contentType: 'application/pdf', body: pdfWithRotation(rotation) })
      )
      await preparePreviewFixture(page)
      await preview(page, { name: 'fixture.pdf', kind: 'pdf', url: origin + '/fixture.pdf' })
      const rotate = page
        .locator('.pdf-preview [role=button]')
        .filter({ has: page.locator('svg.lucide-rotate-cw') })
      for (let turn = 0; turn <= 4; turn += 1) {
        await page.waitForFunction(
          (quarterTurns) => {
            const canvas = document.querySelector<HTMLCanvasElement>('.pdf-page-shell canvas')
            if (!canvas || canvas.width < 2 || canvas.height < 2) return false
            const landscape = canvas.width > canvas.height
            if (landscape !== (quarterTurns % 2 === 1)) return false
            const corners = [
              [0.1, 0.9],
              [0.1, 0.1],
              [0.9, 0.1],
              [0.9, 0.9]
            ]
            const context = canvas.getContext('2d')
            if (!context) return false
            return corners.every(([x, y], index) => {
              const [red, green, blue, alpha] = context.getImageData(
                Math.floor(x * canvas.width),
                Math.floor(y * canvas.height),
                1,
                1
              ).data
              return (
                alpha === 255 &&
                (index === quarterTurns ? red + green + blue < 30 : red + green + blue > 730)
              )
            })
          },
          (rotation / 90 + turn) % 4
        )
        if (turn < 4) await rotate.click()
      }
    })
  }

  for (const format of ['csv', 'tsv']) {
    for (const [rows, columns] of [
      [499, 2],
      [500, 2],
      [502, 2],
      [2, 49],
      [2, 50],
      [2, 51]
    ]) {
      it(`bounds a ${rows} by ${columns} ${format.toUpperCase()} preview`, async (test) => {
        const page = await workspace(test)
        await preparePreviewFixture(page)
        const separator = format === 'csv' ? ',' : '\t'
        const header = Array.from({ length: columns }, (_, n) => `heading-${n}`).join(separator)
        const lines = Array.from({ length: rows }, (_, row) =>
          Array.from({ length: columns }, (_, col) => `value-${row}-${col}`).join(separator)
        )
        if (rows > 500 && format === 'csv') lines.push('"unclosed field beyond the preview')
        await preview(
          page,
          { kind: format, name: `table.${format}` },
          [header, ...lines].join('\n')
        )
        const table = page.locator('.data-preview-table')
        await table.waitFor()
        assert.equal(await table.locator('tbody tr').count(), Math.min(500, rows))
        assert.equal(await table.locator('thead th').count(), Math.min(50, columns))
        assert.equal(
          await table.locator('tbody tr').last().locator('td').first().textContent(),
          `value-${Math.min(500, rows) - 1}-0`
        )
        assert.equal(
          await page.locator('.preview-toolbar-hint').isVisible(),
          rows > 500 || columns > 50
        )
        assert.equal(await page.locator('.preview-parse-error').isVisible(), false)
      })
    }
  }

  for (const [oldName, nextName] of [
    ['first.ts', 'second.ts'],
    ['一.ts', '二.js']
  ]) {
    it(`resets editor draft from ${oldName} to ${nextName} and tracks both scroll axes`, async (test) => {
      const page = await workspace(test)
      await preparePreviewFixture(page)
      const original = Array.from(
        { length: 120 },
        (_, line) => `// ${line} ${'long '.repeat(70)}\n`
      ).join('')
      await preview(page, { kind: 'code', name: oldName, language: 'typescript' }, original)
      await page.getByRole('button', { name: '编辑', exact: true }).click()
      const editor = page.getByRole('textbox', { name: '编辑代码' })
      for (const [x, y] of [
        [17, 57],
        [100_000, 100_000]
      ]) {
        const offsets = await editor.evaluate(
          (element, [left, top]) => {
            element.scrollTo(left, top)
            return [element.scrollLeft, element.scrollTop]
          },
          [x, y]
        )
        assert.ok(offsets.every((offset) => offset > 0))
        await page.waitForFunction(([left, top]) => {
          const code = document.querySelector('.code-editor-highlight code')
          const transform = code && new DOMMatrix(getComputedStyle(code).transform)
          return transform?.e === -left && transform?.f === -top
        }, offsets)
      }
      await editor.fill('unsaved old draft')
      await preview(
        page,
        { kind: 'code', name: nextName, language: 'javascript' },
        'new file content'
      )
      await page.getByRole('button', { name: '编辑', exact: true }).click()
      assert.equal(await editor.inputValue(), 'new file content')
      assert.equal(
        await page.getByRole('button', { name: '保存修改', exact: true }).isVisible(),
        false
      )
    })
  }
})
