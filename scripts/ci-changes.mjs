import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DOCS_ONLY_PATTERNS = [
  /^website\//,
  /^docs\//,
  /^\.vscode\//,
  /^\.impeccable\//,
  /^resources\//,
  /^build\//,
  /^\.github\/workflows\/pages\.yml$/,
  /^LICENSE$/,
  /^[^/]+\.md$/
]

const SHARED_CI_FILES = new Set([
  '.github/workflows/ci.yml',
  'scripts/ci-changes.mjs',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml'
])

export function classifyChanges(files) {
  if (!files || files.length === 0) {
    return { web: true, renderer: true, rust: true }
  }

  let web = false
  let renderer = false
  let rust = false

  for (const raw of files) {
    const file = raw.trim().replaceAll('\\', '/')
    if (!file) continue

    if (DOCS_ONLY_PATTERNS.some((pattern) => pattern.test(file))) {
      continue
    }

    if (SHARED_CI_FILES.has(file)) {
      return { web: true, renderer: true, rust: true }
    }

    // Any remaining code/config/workflow/cask file runs the fast web check (typecheck/lint/vitest)
    // because unit tests validate Casks/oss-browser.rb, release.yml, tauri.conf.json, and IPC surface.
    web = true

    if (file.startsWith('src-tauri/')) {
      rust = true
    }

    if (
      file.startsWith('src/renderer/') ||
      file.startsWith('src/shared/') ||
      file === 'tests/renderer-properties.browser.mts' ||
      /^vite\.config\./.test(file)
    ) {
      renderer = true
    }
  }

  return { web, renderer, rust }
}

function listChangedFiles(env) {
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') return null
  try {
    if (env.GITHUB_EVENT_NAME === 'pull_request') {
      const output = execFileSync('git', ['diff', '--name-only', 'HEAD^1', 'HEAD'], {
        encoding: 'utf8'
      })
      return output.split('\n').filter(Boolean)
    }
    const before = env.GITHUB_EVENT_BEFORE
    if (before && !/^0+$/.test(before)) {
      try {
        execFileSync('git', ['cat-file', '-e', `${before}^{commit}`], { stdio: 'ignore' })
      } catch {
        execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', before], {
          stdio: 'ignore'
        })
      }
      const output = execFileSync('git', ['diff', '--name-only', before, 'HEAD'], {
        encoding: 'utf8'
      })
      return output.split('\n').filter(Boolean)
    }
    const output = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], {
      encoding: 'utf8'
    })
    return output.split('\n').filter(Boolean)
  } catch {
    return null
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = listChangedFiles(process.env)
  const result = classifyChanges(files)
  const lines = [
    `web=${result.web}`,
    `renderer=${result.renderer}`,
    `rust=${result.rust}`,
    `any=${result.web || result.renderer || result.rust}`
  ]
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
  }
  console.log(`Changed files (${files ? files.length : 'fallback-all'}): ${lines.join(', ')}`)
}
