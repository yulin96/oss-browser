import { manifest } from '../scripts/release-assets.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'

describe('GitHub release configuration', () => {
  it('publishes only complete macOS, Windows and Linux update signatures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oss-update-'))
    try {
      await writeFile(join(dir, 'oss-browser-1.0.1-arm64.app.tar.gz.sig'), 'mac-signature')
      await writeFile(join(dir, 'oss-browser-1.0.1-x64.exe.sig'), 'win-signature')
      await expect(manifest('1.0.1', 'changes', dir)).rejects.toThrow()
      await writeFile(join(dir, 'oss-browser-1.0.1-x64.AppImage.sig'), 'linux-signature')
      const result = await manifest('1.0.1', 'changes', dir)
      expect(result.platforms).toEqual({
        'darwin-aarch64': {
          signature: 'mac-signature',
          url: 'https://github.com/yulin96/oss-browser/releases/download/v1.0.1/oss-browser-1.0.1-arm64.app.tar.gz'
        },
        'windows-x86_64': {
          signature: 'win-signature',
          url: 'https://github.com/yulin96/oss-browser/releases/download/v1.0.1/oss-browser-1.0.1-x64.exe'
        },
        'linux-x86_64': {
          signature: 'linux-signature',
          url: 'https://github.com/yulin96/oss-browser/releases/download/v1.0.1/oss-browser-1.0.1-x64.AppImage'
        }
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('uses GitHub for signed updates and keeps version in package.json', async () => {
    const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'))
    expect(config.version).toBe('../package.json')
    expect(config.plugins.updater.endpoints).toEqual([
      'https://github.com/yulin96/oss-browser/releases/latest/download/latest.json'
    ])
    expect(config.bundle.externalBin).toBeUndefined()
    expect(config.bundle.resources).toBeUndefined()
  })

  it('builds macOS ARM64, Windows and Linux without OSS configuration', async () => {
    const workflow = parse(await readFile('.github/workflows/release.yml', 'utf8'))
    expect(workflow.permissions).toEqual({ contents: 'write' })
    const targets = workflow.jobs.build.strategy.matrix.include
    expect(
      targets.map((job: { name: string; os: string; bundles: string }) => [
        job.name,
        job.os,
        job.bundles
      ])
    ).toEqual([
      ['macOS-arm64', 'macos-15', 'app,dmg'],
      ['Windows-x64', 'windows-latest', 'nsis'],
      ['Linux-x64', 'ubuntu-24.04', 'appimage,deb']
    ])
    const packaging = workflow.jobs.build.steps.find(
      (step: { name: string }) => step.name === 'Package native application'
    )
    expect(packaging.run).toContain('pnpm exec tauri build --bundles ${{ matrix.bundles }}')
    expect(packaging.run).toContain('node scripts/release-assets.mjs collect')
    expect(packaging.run).not.toContain('"$RUNNER_OS" != "macOS"')
    expect(workflow.jobs.release.needs).toEqual(['verify', 'build'])
    expect(
      workflow.jobs.verify.steps.some((step: { run?: string }) =>
        (step.run ?? '').includes('pnpm test:rust')
      )
    ).toBe(true)
    const steps = [
      ...workflow.jobs.verify.steps,
      ...workflow.jobs.build.steps,
      ...workflow.jobs.release.steps
    ]
    expect(
      steps
        .flatMap((step: { env?: Record<string, string> }) => Object.keys(step.env ?? {}))
        .filter((name: string) => name.startsWith('OSS_'))
    ).toEqual([])
    expect(
      steps.some((step: { run?: string }) =>
        /upload-release-to-oss|OSS_[A-Z_]+/.test(step.run ?? '')
      )
    ).toBe(false)
    const homebrew = workflow.jobs.release.steps.find(
      (step: { name: string }) => step.name === 'Prepare stable Homebrew downloads'
    )
    expect(homebrew.run).toContain('release-assets/oss-browser-latest-arm64.dmg')
    expect(homebrew.run).not.toContain('release-assets/oss-browser-latest-x64.dmg')
    const publish = workflow.jobs.release.steps.find(
      (step: { name: string }) => step.name === 'Create release and upload files'
    )
    expect(publish.env).toEqual({ GH_TOKEN: '${{ github.token }}' })
    expect(publish.run).toContain('--draft\n')
    expect(publish.run).toContain('--draft=false')
  })
})
