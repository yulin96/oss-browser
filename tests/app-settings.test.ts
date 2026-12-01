import { describe, expect, it } from 'vitest'
import { DEFAULT_APP_SETTINGS, validateAppSettings } from '../src/shared/app-settings'

describe('validateAppSettings', () => {
  it.each([
    ['maxUploadJobs', 1, 10],
    ['maxDownloadJobs', 1, 10],
    ['multipartParallel', 1, 10],
    ['partSizeMb', 1, 1024],
    ['timeoutSeconds', 10, 86400],
    ['retryTimes', 0, 10],
    ['listPageSize', 10, 1000]
  ] as const)('enforces the integer range for %s', (key, minimum, maximum) => {
    for (const value of [minimum, Math.floor((minimum + maximum) / 2), maximum]) {
      expect(validateAppSettings({ ...DEFAULT_APP_SETTINGS, [key]: value })[key]).toBe(value)
    }
    for (const value of [
      minimum - 1,
      maximum + 1,
      minimum + 0.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      String(maximum),
      null,
      undefined
    ]) {
      expect(() => validateAppSettings({ ...DEFAULT_APP_SETTINGS, [key]: value })).toThrow()
    }
  })

  it('returns an independent validated settings object', () => {
    const source = { ...DEFAULT_APP_SETTINGS }

    const result = validateAppSettings(source)

    expect(result).toEqual(source)
    expect(result).not.toBe(source)
  })

  it('rejects invalid boolean and conflict policy values', () => {
    expect(() =>
      validateAppSettings({ ...DEFAULT_APP_SETTINGS, showImagePreview: 'yes' })
    ).toThrow()
    expect(() =>
      validateAppSettings({ ...DEFAULT_APP_SETTINGS, uploadConflictPolicy: 'overwrite' })
    ).toThrow()
  })
})
