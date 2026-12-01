import { describe, expect, it } from 'vitest'
import { resolveReleaseVersion } from '../src/shared/release-version.mjs'

describe('release version', () => {
  it('increments exactly the requested part and resets every lower part', () => {
    const parts = [0, 1, 17, 999]
    for (const major of parts) {
      for (const minor of parts) {
        for (const patch of parts) {
          const current = `${major}.${minor}.${patch}`
          expect(resolveReleaseVersion(current, 'major')).toBe(`${major + 1}.0.0`)
          expect(resolveReleaseVersion(current, 'minor')).toBe(`${major}.${minor + 1}.0`)
          expect(resolveReleaseVersion(current, 'patch')).toBe(`${major}.${minor}.${patch + 1}`)
        }
      }
    }
  })

  const maximum = Number.MAX_SAFE_INTEGER
  const unsafe = BigInt(maximum) + 2n

  it.each([`${unsafe}.0.0`, `2.${unsafe}.0`, `2.0.${unsafe}`])(
    'rejects an out-of-range component in current or requested version %s',
    (version) => {
      expect(() => resolveReleaseVersion('1.0.0', version)).toThrow('超出安全整数范围')
      expect(() => resolveReleaseVersion(version, 'major')).toThrow('超出安全整数范围')
    }
  )

  it.each([
    [`${maximum}.0.0`, 'major'],
    [`1.${maximum}.0`, 'minor'],
    [`1.0.${maximum}`, 'patch']
  ])('rejects incrementing %s by %s beyond the maximum', (current, increment) => {
    expect(() => resolveReleaseVersion(current, increment)).toThrow('超出安全整数范围')
  })

  it('preserves the largest safe value in an explicit or incremented component', () => {
    expect(resolveReleaseVersion('1.0.0', `${maximum}.0.0`)).toBe(`${maximum}.0.0`)
    expect(resolveReleaseVersion(`1.0.${maximum - 1}`, 'patch')).toBe(`1.0.${maximum}`)
    expect(resolveReleaseVersion(`1.0.${maximum}`, 'minor')).toBe('1.1.0')
  })

  it.each([
    ['patch', '0.5.1'],
    ['minor', '0.6.0'],
    ['major', '1.0.0'],
    ['0.7.0', '0.7.0']
  ])('resolves %s', (input, expected) => {
    expect(resolveReleaseVersion('0.5.0', input)).toBe(expected)
  })

  it.each(['invalid', 'v0.6.0', '0.5.0', '0.4.99'])('rejects %s', (input) => {
    expect(() => resolveReleaseVersion('0.5.0', input)).toThrow()
  })
})
