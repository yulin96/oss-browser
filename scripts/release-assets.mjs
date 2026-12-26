import { execFileSync } from 'node:child_process'
import { mkdir, copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const directory = 'release-assets'

export function resolveReleaseLayout(target, hostArch = process.arch) {
  if (!target) {
    return { releaseDir: 'src-tauri/target/release', arch: hostArch }
  }
  const arch = target.startsWith('x86_64-')
    ? 'x64'
    : target.startsWith('aarch64-')
      ? 'arm64'
      : undefined
  if (!arch) {
    throw new Error('Unsupported Rust target triple: ' + target)
  }
  return { releaseDir: join('src-tauri/target', target, 'release'), arch }
}

async function collect(version, target) {
  const { releaseDir, arch } = resolveReleaseLayout(target)
  await mkdir(directory, { recursive: true })
  const prefix = join(directory, 'oss-browser-' + version + '-' + arch)
  const signed = !!process.env.TAURI_UPDATER_PUBLIC_KEY
  async function copy(type, extension, signature = false) {
    const source = join(releaseDir, 'bundle', type)
    const files = (await readdir(source)).filter((name) => name.endsWith(extension))
    if (files.length !== 1) throw new Error('Expected one ' + extension + ' file in ' + source)
    const file = join(source, files[0])
    await copyFile(file, prefix + extension)
    if (signature && signed) await copyFile(file + '.sig', prefix + extension + '.sig')
  }
  if (process.platform === 'darwin') {
    await copy('dmg', '.dmg')
    execFileSync('ditto', [
      '-c',
      '-k',
      '--keepParent',
      join(releaseDir, 'bundle/macos/OSS Browser.app'),
      prefix + '-mac.zip'
    ])
  } else if (process.platform === 'win32') {
    await copy('nsis', '.exe', true)
    execFileSync('7z', ['a', resolve(prefix + '-win.zip'), 'oss-browser.exe'], { cwd: releaseDir })
  } else {
    await copy('appimage', '.AppImage', true)
    await copy('deb', '.deb')
  }
}

export async function manifest(version, notes, root) {
  const platforms = {}
  for (const [platform, extension] of [
    ['windows-x86_64', 'exe'],
    ['linux-x86_64', 'AppImage']
  ]) {
    const file = 'oss-browser-' + version + '-x64.' + extension
    const signature = (await readFile(join(root, file + '.sig'), 'utf8')).trim()
    if (!signature) throw new Error('Missing signature for ' + file)
    platforms[platform] = {
      signature,
      url: 'https://github.com/yulin96/oss-browser/releases/download/v' + version + '/' + file
    }
  }
  return { version, notes, pub_date: new Date().toISOString(), platforms }
}

function parseTargetArg(argv) {
  const index = argv.indexOf('--target')
  if (index === -1) return undefined
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error('Missing value for --target')
  return value
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'))
  if (process.argv[2] === 'collect') await collect(version, parseTargetArg(process.argv.slice(3)))
  else if (process.argv[2] === 'manifest') {
    const notes = await readFile('.release/release-notes.md', 'utf8')
    await writeFile(
      join(directory, 'latest.json'),
      JSON.stringify(await manifest(version, notes, directory), null, 2)
    )
  } else throw new Error('Expected collect or manifest')
}
