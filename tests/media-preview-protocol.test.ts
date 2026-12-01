import { beforeAll, expect, it, vi } from 'vitest'

type PreviewHandler = (request: Request) => Promise<Response>

const electron = vi.hoisted(() => ({
  ready: vi.fn<(callback: () => Promise<void>) => void>(),
  register: vi.fn<(scheme: string, handler: PreviewHandler) => void>(),
  fetch: vi.fn<(url: string, options: RequestInit) => Promise<Response>>(),
  resolvePreview: vi.fn<(token: string, method: string) => string>()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
    setName: vi.fn(),
    setPath: vi.fn(),
    on: vi.fn(),
    whenReady: () => ({ then: electron.ready })
  },
  BrowserWindow: class {
    on = vi.fn()
    loadFile = vi.fn()
    loadURL = vi.fn()
    setWindowButtonPosition = vi.fn()
  },
  clipboard: {},
  dialog: {},
  ipcMain: { handle: vi.fn() },
  net: { fetch: electron.fetch },
  protocol: { handle: electron.register, registerSchemesAsPrivileged: vi.fn() },
  screen: {},
  Menu: { setApplicationMenu: vi.fn() },
  shell: {}
}))

vi.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: vi.fn() },
  is: { dev: true },
  optimizer: {}
}))
vi.mock('../src/main/oss-service', () => ({
  OssService: class {
    resolveObjectPreview = electron.resolvePreview
  }
}))
vi.mock('../src/main/floating-upload-manager', () => ({ FloatingUploadManager: class {} }))
vi.mock('../src/main/update-service', () => ({
  UpdateService: class {
    initialize = vi.fn()
  }
}))
vi.mock('../src/main/window-state-store', () => ({
  WindowStateStore: class {
    load = vi.fn().mockResolvedValue(undefined)
  }
}))
vi.mock('../src/main/window-security', () => ({
  assertTrustedIpcSender: vi.fn(),
  configureRendererWindow: vi.fn(),
  openExternalUrl: vi.fn()
}))
vi.mock('../resources/icon.png?asset', () => ({ default: '/fixture.png' }))

let handle: PreviewHandler
beforeAll(async () => {
  await import('../src/main/index')
  await electron.ready.mock.calls[0][0]()
  const [scheme, registered] = electron.register.mock.calls[0]
  expect(scheme).toBe('oss-browser-media')
  handle = registered
})

it.each([
  { method: 'HEAD', length: 0, range: undefined },
  { method: 'HEAD', length: 4051, range: undefined },
  { method: 'GET', length: 11, range: 'bytes=5-15' },
  { method: 'GET', length: 15, range: undefined }
])(
  'preserves method, range and length for $method length=$length range=$range',
  async ({ method, length, range }) => {
    electron.fetch.mockReset()
    electron.resolvePreview.mockReset().mockReturnValue('https://fixtures.example/document.pdf')
    electron.fetch.mockImplementation(async (_url, options) => {
      if (new Headers(options.headers).get('range') === 'bytes=0-0') {
        return new Response('a', { status: 206, headers: { 'Content-Length': '1' } })
      }
      return new Response(method === 'HEAD' ? null : 'a'.repeat(length), {
        status: range ? 206 : 200,
        headers: {
          'Content-Length': String(length),
          ...(range ? { 'Content-Range': 'bytes 5-15/4051' } : {})
        }
      })
    })
    const request = new Request('oss-browser-media://object/fixture-token', {
      method,
      headers: range ? { range } : undefined
    })
    const response = await handle(request)

    expect(response.headers.get('Content-Length')).toBe(String(length))
    expect(electron.resolvePreview).toHaveBeenCalledExactlyOnceWith('fixture-token', method)
    expect(electron.fetch).toHaveBeenCalledExactlyOnceWith(
      'https://fixtures.example/document.pdf',
      {
        method,
        signal: request.signal,
        headers: range ? { range } : undefined
      }
    )
    expect(response.status).toBe(range ? 206 : 200)
    expect(response.headers.get('Content-Range')).toBe(range ? 'bytes 5-15/4051' : null)
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'a'.repeat(length))
  }
)
