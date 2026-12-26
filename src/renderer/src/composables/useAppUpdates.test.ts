import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfirmationRequest } from './useConfirmation'
import { useAppUpdates } from './useAppUpdates'

vi.mock('../i18n', () => ({
  t: (key: string, params: Record<string, string | number> = {}) =>
    key.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ''))
}))

afterEach(() => vi.unstubAllGlobals())

describe('update confirmation', () => {
  it.each([
    ['check', '检查更新失败，请稍后重试', '检查更新', 0],
    ['download', '下载更新失败，可前往 GitHub 手动下载。', '前往 GitHub', 1],
    ['open-download', '无法打开下载页面，请前往 GitHub 下载。', '前往 GitHub', 1]
  ] as const)(
    'offers recovery appropriate to the %s stage',
    async (errorStage, description, button, prompts) => {
      const requestConfirmation = vi.fn<(request: ConfirmationRequest) => void>()
      vi.stubGlobal('window', {
        ossBrowser: {
          system: {
            platform: 'win32',
            getVersion: async () => '0.5.12',
            getReleaseNotes: async () => ''
          },
          updates: { getState: async () => ({ status: 'error', version: '0.6.0', errorStage }) },
          onUpdate: () => vi.fn()
        }
      })
      const updates = useAppUpdates(requestConfirmation)
      await updates.initializeUpdates()
      expect(updates.updateDescription.value).toBe(description)
      expect(updates.updateButtonLabel.value).toBe(button)
      expect(requestConfirmation).toHaveBeenCalledTimes(prompts)
    }
  )
  it.each([
    ['darwin', false, '下载更新', '发现新版本 0.6.0', '新版本 0.6.0 已发布，是否现在下载？'],
    ['darwin', true, '手动下载', '发现新版本 0.6.0，请前往 GitHub 下载', '发现新版本 0.6.0，请前往 GitHub 下载'],
    ['win32', false, '下载更新', '发现新版本 0.6.0', '新版本 0.6.0 已发布，是否现在下载？'],
    ['linux', false, '下载更新', '发现新版本 0.6.0', '新版本 0.6.0 已发布，是否现在下载？']
  ])(
    'describes the update action on %s (manual=%s) and waits for confirmation',
    async (platform, manual, label, description, text) => {
      const requestConfirmation = vi.fn<(request: ConfirmationRequest) => void>()
      const download = vi.fn(async () => undefined)
      const removeListener = vi.fn()
      vi.stubGlobal('window', {
        ossBrowser: {
          system: {
            platform,
            getVersion: async () => '0.5.12',
            getReleaseNotes: async () => '当前版本说明'
          },
          updates: {
            getState: async () => ({
              status: 'available',
              manual,
              version: '0.6.0',
              releaseNotes: '新版本说明'
            }),
            download
          },
          onUpdate: () => removeListener
        }
      })
      const updates = useAppUpdates(requestConfirmation)
      await updates.initializeUpdates()
      expect(updates.updateButtonLabel.value).toBe(label)
      expect(updates.updateDescription.value).toBe(description)
      expect(requestConfirmation).toHaveBeenCalledOnce()
      const request = requestConfirmation.mock.calls[0][0]
      expect(request).toMatchObject({
        title: '发现新版本',
        description: text,
        details: '新版本说明',
        confirmLabel: label
      })
      expect(download).not.toHaveBeenCalled()
      await request.action()
      expect(download).toHaveBeenCalledOnce()
      updates.disposeUpdates()
      expect(removeListener).toHaveBeenCalledOnce()
    }
  )
})
