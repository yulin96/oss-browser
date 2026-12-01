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

  it('reproduces rounding of a release component above safe integer precision', () => {
    const requested = `${BigInt(Number.MAX_SAFE_INTEGER) + 2n}.0.0`
    expect(resolveReleaseVersion('1.0.0', requested)).toBe('9007199254740992.0.0')
    expect(resolveReleaseVersion('1.0.0', requested)).not.toBe(requested)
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
