import type { UpdateState } from '../shared/types'
import { emit, native } from './bridge'
import { resolveReleaseVersion } from '../shared/release-version.mjs'

export class UpdateService {
  private state: UpdateState = { status: 'idle' }

  constructor(private readonly current: string) {}

  getState(): UpdateState {
    return this.state
  }

  private set(state: UpdateState): UpdateState {
    this.state = state
    emit('update:status', state)
    return state
  }

  async check(): Promise<UpdateState> {
    if (process.env.OSS_BROWSER_RELEASE !== '1') return { status: 'unsupported' }
    if (['checking', 'downloading', 'downloaded'].includes(this.state.status)) return this.state
    this.set({ status: 'checking' })
    try {
      const response = await fetch(
        'https://api.github.com/repos/yulin96/oss-browser/releases/latest',
        { signal: AbortSignal.timeout(15000) }
      )
      if (!response.ok) throw new Error('GitHub ' + response.status)
      const { tag_name, body } = (await response.json()) as { tag_name: string; body?: string }
      if (!/^v\d+\.\d+\.\d+$/.test(tag_name)) throw new Error('无效版本号')
      const version = tag_name.slice(1)
      try {
        resolveReleaseVersion(this.current, version)
      } catch {
        return this.set({ status: 'not-available', version: this.current })
      }
      const manual = process.platform === 'darwin' || process.env.OSS_BROWSER_SIGNED_UPDATES !== '1'
      return this.set({ status: 'available', version, manual, releaseNotes: body?.trim() })
    } catch {
      return this.set({ status: 'error', errorStage: 'check' })
    }
  }

  async download(): Promise<void> {
    const { status, version, manual, releaseNotes } = this.state
    if (status !== 'available' || !version) return
    try {
      if (manual) {
        const path =
          process.platform === 'darwin'
            ? 'download/v' + version + '/oss-browser-' + version + '-' + process.arch + '.dmg'
            : 'tag/v' + version
        await native('open', 'https://github.com/yulin96/oss-browser/releases/' + path)
        return
      }
      this.set({ status: 'downloading', version, releaseNotes, percent: 0 })
      await native('download-update', { version, releaseNotes })
      this.set({ status: 'downloaded', version, releaseNotes, percent: 100 })
    } catch {
      this.set({ status: 'error', version, errorStage: manual ? 'open-download' : 'download' })
    }
  }

  async install(): Promise<void> {
    if (process.platform === 'darwin' || this.state.status !== 'downloaded') return
    try {
      await native('install-update')
    } catch {
      this.set({ status: 'error', version: this.state.version, errorStage: 'download' })
    }
  }
}
