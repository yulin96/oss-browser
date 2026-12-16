import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

it('routes all desktop calls to the service or a native handler', async () => {
  const [service, desktop, host] = await Promise.all(
    ['src/main/index.ts', 'src/renderer/src/desktop.ts', 'src-tauri/src/main.rs'].map((path) =>
      readFile(path, 'utf8')
    )
  )
  const handlers = [...service.matchAll(/'([\w-]+:\w+)':/g)].map((match) => match[1])
  const calls = [...desktop.matchAll(/\bcall\(\s*'([^']+)'/g)].map((match) => match[1])
  expect(calls.length).toBeGreaterThan(60)
  expect(handlers.length).toBe(new Set(handlers).size)
  for (const channel of calls) {
    if (!handlers.includes(channel)) expect(host).toContain('"' + channel + '"')
  }
  expect(handlers.filter((h) => !calls.includes(h))).toEqual(['floating-upload:useTarget'])
  expect(calls).not.toContain('open-profiles')
  expect(calls).not.toContain('seal-profile')
})
it('keeps native plugins inaccessible to webview scripts', async () => {
  for (const label of ['main', 'floating']) {
    const scope = JSON.parse(await readFile('src-tauri/capabilities/' + label + '.json', 'utf8'))
    expect(scope.windows).toEqual([label])
    for (const permission of scope.permissions)
      expect(permission).toMatch(/^core:(event|window):allow-/)
  }
})
