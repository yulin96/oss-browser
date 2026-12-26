import { readFile, readdir } from 'node:fs/promises'
import { expect, it } from 'vitest'

it('routes every renderer channel through the Rust backend', async () => {
  const dir = 'src-tauri/src/'
  const rust = (
    await Promise.all(
      (await readdir(dir))
        .filter((p) => p.endsWith('.rs') && p !== 'integration.rs')
        .map((p) => readFile(dir + p, 'utf8'))
    )
  ).join('\n')
  const desktop = await readFile('src/renderer/src/desktop.ts', 'utf8')
  const calls = [...desktop.matchAll(/\bcall\(\s*'([^']+)'/g)].map((m) => m[1])
  expect(calls.length).toBeGreaterThan(60)
  expect(new Set(calls).size).toBe(calls.length)
  for (const channel of calls) expect(rust).toContain('"' + channel + '"')
  expect(calls).not.toContain('open-profiles')
  expect(calls).not.toContain('seal-profile')
})

it('restricts window permissions to main and keeps native plugins private', async () => {
  expect(await readdir('src-tauri/capabilities')).toEqual(['main.json'])
  const scope = JSON.parse(await readFile('src-tauri/capabilities/main.json', 'utf8'))
  expect(scope.windows).toEqual(['main'])
  for (const p of scope.permissions) expect(p).toMatch(/^core:(event|window):allow-/)
})
