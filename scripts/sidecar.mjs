import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { extractVersionReleaseNotes } from '../src/shared/release-notes.mts'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const notes = extractVersionReleaseNotes(readFileSync('release-notes.md', 'utf8'), version)
await build({
  entryPoints: ['src/main/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  outfile: 'out/service.cjs',
  define: { APP_VERSION: JSON.stringify(version), RELEASE_NOTES: JSON.stringify(notes ?? '') }
})

if (process.argv.includes('--bundle')) {
  const target = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)[1]
  if (
    !target.startsWith(process.arch === 'arm64' ? 'aarch64-' : 'x86_64-') ||
    (process.env.TAURI_ENV_TARGET_TRIPLE && process.env.TAURI_ENV_TARGET_TRIPLE !== target)
  ) {
    throw new Error('Build the Node sidecar on a matching native runner')
  }
  await mkdir('out/bin', { recursive: true })
  await copyFile(
    process.execPath,
    'out/bin/oss-service-' + target + (process.platform === 'win32' ? '.exe' : '')
  )
}
