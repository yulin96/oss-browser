import { dataDirectory, native } from './bridge'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CdnCredentials, SavedProfile, SavedProfileSummary } from '../shared/types'
import { readJsonFile, writeJsonFileAtomic } from './atomic-json-file'

interface StoredProfile {
  id: string
  label: string
  encryptedConfig: string
}

export class ProfileStore {
  private mutationQueue: Promise<unknown> = Promise.resolve()

  private get path(): string {
    return join(dataDirectory(), 'profiles-v2.json')
  }

  async list(): Promise<SavedProfileSummary[]> {
    return this.mutate(async () => {
      const stored = await this.read()
      const profiles = await this.decrypt(stored)
      return profiles.map(toSavedProfileSummary)
    })
  }

  async get(id: string): Promise<SavedProfile> {
    return this.mutate(async () => {
      const stored = await this.read()
      const target = stored.find((item) => item.id === id)
      if (!target) throw new Error('未找到已保存账号')
      const profiles = await this.decrypt([target])
      return profiles[0]
    })
  }

  async save(profile: SavedProfile): Promise<void> {
    await this.mutate(async () => {
      const stored = await this.read()
      const next: StoredProfile = {
        id: profile.id,
        label: profile.label,
        encryptedConfig: await native<string>('seal-profile', {
          id: profile.id,
          config: profile.config
        })
      }
      const index = stored.findIndex((item) => item.id === profile.id)
      if (index === -1) stored.unshift(next)
      else stored[index] = next
      await writeJsonFileAtomic(this.path, stored)
    })
  }

  async remove(id: string): Promise<void> {
    await this.mutate(async () => {
      const stored = await this.read()
      await writeJsonFileAtomic(
        this.path,
        stored.filter((item) => item.id !== id)
      )
    })
  }

  async setSecure(id: string, secure: boolean): Promise<void> {
    await this.updateConfig(id, (config) => ({ ...config, secure }))
  }

  async setCdnCredentials(id: string, credentials?: CdnCredentials): Promise<void> {
    await this.updateConfig(id, (config) => ({ ...config, cdnCredentials: credentials }))
  }

  async clear(): Promise<void> {
    await this.mutate(() => rm(this.path, { force: true }))
  }

  private async read(): Promise<StoredProfile[]> {
    const parsed = await readJsonFile(this.path)
    if (parsed === undefined) return []
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (profile) =>
          profile &&
          typeof profile === 'object' &&
          typeof profile.id === 'string' &&
          typeof profile.label === 'string' &&
          typeof profile.encryptedConfig === 'string'
      )
    ) {
      throw new Error('账号配置文件格式不正确')
    }
    return parsed as StoredProfile[]
  }

  private async updateConfig(
    id: string,
    update: (config: SavedProfile['config']) => SavedProfile['config']
  ): Promise<void> {
    await this.mutate(async () => {
      const stored = await this.read()
      const target = stored.find((item) => item.id === id)
      if (!target) throw new Error('未找到已保存账号')
      const [profile] = await this.decrypt([target])
      target.encryptedConfig = await native<string>('seal-profile', {
        id,
        config: update(profile.config)
      })
      await writeJsonFileAtomic(this.path, stored)
    })
  }

  private async decrypt(stored: StoredProfile[]): Promise<SavedProfile[]> {
    if (!stored.length) return []
    return native<SavedProfile[]>('open-profiles', stored)
  }

  private mutate<T>(task: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(task, task)
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}

export function toSavedProfileSummary(profile: SavedProfile): SavedProfileSummary {
  return {
    id: profile.id,
    label: profile.label,
    alias: profile.config.alias,
    endpoint: profile.config.endpoint,
    endpointMode: profile.config.endpointMode,
    accessKeyId: profile.config.accessKeyId,
    secure: profile.config.secure,
    remember: profile.config.remember,
    presetPath: profile.config.presetPath,
    hasCdnCredentials: Boolean(profile.config.cdnCredentials),
    cdnAccessKeyId: profile.config.cdnCredentials?.accessKeyId
  }
}
