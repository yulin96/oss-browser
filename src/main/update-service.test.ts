import { afterEach, describe, it, expect, vi } from 'vitest'
import { native } from './bridge'
import { UpdateService } from './update-service'

vi.mock('./bridge', () => ({ native: vi.fn(), emit: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

function fixture(platform: string, signed: boolean) {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }))
  vi.stubEnv('OSS_BROWSER_RELEASE', '1')
  vi.stubEnv('OSS_BROWSER_SIGNED_UPDATES', signed ? '1' : '0')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ tag_name: 'v1.2.3', body: 'notes' }))
  )
  return new UpdateService('1.2.2')
}
describe('GitHub updates', () => {
  it('leaves development sessions offline', async () => {
    const service = fixture('win32', true)
    vi.stubEnv('OSS_BROWSER_RELEASE', '0')
    expect(await service.check()).toEqual({ status: 'unsupported' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each(['win32', 'linux'])(
    'requires explicit installation after a verified %s download',
    async (platform) => {
      const service = fixture(platform, true)
      expect(await service.check()).toMatchObject({
        status: 'available',
        releaseNotes: 'notes',
        manual: false
      })
      await service.install()
      expect(native).not.toHaveBeenCalled()
      await service.download()
      expect(service.getState().status).toBe('downloaded')
      await service.install()
      expect(vi.mocked(native).mock.calls.map((c) => c[0])).toEqual([
        'download-update',
        'install-update'
      ])
    }
  )
  it.each(['darwin', 'linux', 'win32'])(
    'uses GitHub when installation is unavailable on %s',
    async (platform) => {
      const service = fixture(platform, platform === 'darwin')
      expect(await service.check()).toMatchObject({ manual: true })
      await service.download()
      await service.install()
      expect(native).toHaveBeenCalledExactlyOnceWith(
        'open',
        'https://github.com/yulin96/oss-browser/releases/' +
          (platform === 'darwin'
            ? 'download/v1.2.3/oss-browser-1.2.3-' + process.arch + '.dmg'
            : 'tag/v1.2.3')
      )
    }
  )
  it('does not install on signature failure', async () => {
    const service = fixture('win32', true)
    await service.check()
    vi.mocked(native).mockRejectedValueOnce(new Error('signature'))
    await service.download()
    await service.install()
    expect(service.getState()).toMatchObject({ status: 'error', errorStage: 'download' })
    expect(native).toHaveBeenCalledTimes(1)
  })
})
