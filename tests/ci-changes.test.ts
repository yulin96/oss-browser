import { describe, expect, it } from 'vitest'
import { classifyChanges } from '../scripts/ci-changes.mjs'

describe('CI change detection', () => {
  it('fails open when changed files cannot be determined', () => {
    expect(classifyChanges(null)).toEqual({ web: true, renderer: true, rust: true })
    expect(classifyChanges([])).toEqual({ web: true, renderer: true, rust: true })
  })

  it('skips all heavy jobs for docs and website-only changes', () => {
    expect(classifyChanges(['README.md', 'website/index.html', 'docs/guide.md'])).toEqual({
      web: false,
      renderer: false,
      rust: false
    })
  })

  it('skips rust for frontend and locale-only changes', () => {
    expect(
      classifyChanges([
        'src/renderer/src/locales/zh-TW.ts',
        'tests/use-transfers.test.ts',
        'website/index.html'
      ])
    ).toEqual({
      web: true,
      renderer: true,
      rust: false
    })
  })

  it('skips rust and renderer for Casks, scripts, and unit-test-only changes', () => {
    expect(classifyChanges(['Casks/oss-browser.rb'])).toEqual({
      web: true,
      renderer: false,
      rust: false
    })
    expect(classifyChanges(['.github/workflows/release.yml', 'scripts/release-assets.mjs'])).toEqual(
      {
        web: true,
        renderer: false,
        rust: false
      }
    )
  })

  it('skips renderer for Rust-only changes while keeping web security tests', () => {
    expect(classifyChanges(['src-tauri/src/oss.rs', 'src-tauri/Cargo.toml'])).toEqual({
      web: true,
      renderer: false,
      rust: true
    })
  })

  it('runs everything when shared manifests or CI workflow change', () => {
    expect(classifyChanges(['.github/workflows/ci.yml'])).toEqual({
      web: true,
      renderer: true,
      rust: true
    })
    expect(classifyChanges(['package.json'])).toEqual({
      web: true,
      renderer: true,
      rust: true
    })
  })
})
