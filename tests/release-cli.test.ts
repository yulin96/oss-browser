import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

const release = fileURLToPath(new URL('../scripts/release.mts', import.meta.url))

it.each(['exact', 'trailing separator', 'dot segment', 'different directory'] as const)(
  'validates the release root with Git returning %s',
  async (variant) => {
    const root = await realpath(await mkdtemp(`${tmpdir()}${sep}oss release 路径-`))
    try {
      const packageJson = '{"version":"1.0.0"}'
      const notes = '# Changelog\n\n## 未发布\n'
      await writeFile(`${root}${sep}package.json`, packageJson)
      await writeFile(`${root}${sep}release-notes.md`, notes)
      const stub = `${root}${sep}stub.mjs`
      // Stop at the clean-worktree check and reject any unexpected subprocess call.
      await writeFile(
        stub,
        `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
childProcess.execFileSync = (command, args) => {
  if (command === 'git' && args.join(' ') === 'rev-parse --show-toplevel') return process.env.OSS_TEST_ROOT
  if (command === 'git' && args.join(' ') === 'status --porcelain') return ' M fixture'
  throw new Error('Unexpected subprocess: ' + command + ' ' + args.join(' '))
}
childProcess.spawnSync = () => { throw new Error('Unexpected spawnSync') }
syncBuiltinESMExports()
`
      )
      const reported = {
        exact: root,
        'trailing separator': `${root}${sep}`,
        'dot segment': `${root}${sep}placeholder${sep}..`,
        'different directory': `${root}${sep}other`
      }[variant]
      const result = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(stub).href, release, 'patch'],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, OSS_TEST_ROOT: reported }
        }
      )

      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr.trim()).toBe(
        variant === 'different directory' ? '请在仓库根目录执行发布命令' : '工作区必须保持干净'
      )
      expect(await readFile(`${root}${sep}package.json`, 'utf8')).toBe(packageJson)
      expect(await readFile(`${root}${sep}release-notes.md`, 'utf8')).toBe(notes)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
