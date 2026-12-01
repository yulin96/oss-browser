import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readJsonFile, writeJsonFileAtomic } from '../src/main/atomic-json-file'

const temporaryDirectories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'oss-browser-test-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  )
})

describe('atomic JSON files', () => {
  it('only treats a missing file as empty', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'settings.json')

    await expect(readJsonFile(path)).resolves.toBeUndefined()
    await writeFile(path, '{broken', 'utf8')
    await expect(readJsonFile(path)).rejects.toThrow('配置文件内容已损坏')
  })

  it('writes complete JSON and removes the temporary file', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'settings.json')

    await writeJsonFileAtomic(path, { enabled: true })

    await expect(readFile(path, 'utf8')).resolves.toContain('"enabled": true')
    await expect(readdir(directory)).resolves.toEqual(['settings.json'])
  })

  it.each([null, {}, { label: '新配置', nested: [true, 2] }])(
    'keeps the previous JSON %j intact when a write fails',
    async (previous) => {
      const directory = await temporaryDirectory()
      const path = join(directory, 'settings.json')
      await writeJsonFileAtomic(path, previous)
      const circular: unknown[] = []
      circular.push(circular)

      for (const invalid of [circular, { size: 1n }, undefined]) {
        await expect(writeJsonFileAtomic(path, invalid)).rejects.toThrow('写入配置文件失败')
        await expect(readJsonFile(path)).resolves.toEqual(previous)
        await expect(readdir(directory)).resolves.toEqual(['settings.json'])
      }
    }
  )

  it.each(['settings.json', '配置 文件.json'])(
    'removes the written temporary file when rename cannot replace %s',
    async (name) => {
      const directory = await temporaryDirectory()
      const unavailableDestination = join(directory, name)
      await mkdir(unavailableDestination)
      const existingChild = join(unavailableDestination, 'keep.txt')
      await writeFile(existingChild, 'existing contents')

      await expect(writeJsonFileAtomic(unavailableDestination, { retried: true })).rejects.toThrow(
        '写入配置文件失败'
      )
      await expect(readdir(directory)).resolves.toEqual([name])
      await expect(readFile(existingChild, 'utf8')).resolves.toBe('existing contents')
    }
  )
})
