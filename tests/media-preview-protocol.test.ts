import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { startMediaServer } from '../src/main/media'

const token = randomUUID()
const local = resolve('resources/icon.png')
const remote = createServer()
const resolveObjectPreview = vi.fn()
const resolveLocalMediaPreview = vi.fn((id: string) => (id === token ? local : undefined))
let media: Awaited<ReturnType<typeof startMediaServer>>
beforeAll(async () => {
  remote.listen(0, '127.0.0.1')
  await once(remote, 'listening')
  media = await startMediaServer({ resolveObjectPreview, resolveLocalMediaPreview })
})
afterAll(() => {
  remote.close()
  media.server.close()
})

it.each([
  { method: 'HEAD', length: 0, range: undefined },
  { method: 'HEAD', length: 4051, range: undefined },
  { method: 'GET', length: 11, range: 'bytes=5-15' },
  { method: 'GET', length: 15, range: undefined }
])(
  'preserves method, range and length for $method length=$length range=$range',
  async ({ method, length, range }) => {
    const address = remote.address()
    if (!address || typeof address === 'string') throw new Error('missing test server')
    resolveObjectPreview.mockReset().mockReturnValue('http://127.0.0.1:' + address.port + '/test')
    const upstream = vi.fn()
    remote.once('request', (req, res) => {
      upstream(req.method, req.headers.range)
      res
        .writeHead(range ? 206 : 200, {
          'Content-Length': length,
          ...(range ? { 'Content-Range': 'bytes 5-15/4051' } : {})
        })
        .end('a'.repeat(length))
    })
    const response = await fetch(media.origin + '/object/' + token, {
      method,
      headers: range ? { range } : undefined
    })
    expect(resolveObjectPreview).toHaveBeenCalledExactlyOnceWith(token, method)
    expect(upstream).toHaveBeenCalledExactlyOnceWith(method, range)
    expect(response.headers.get('Content-Length')).toBe(String(length))
    expect(response.status).toBe(range ? 206 : 200)
    expect(response.headers.get('Content-Range')).toBe(range ? 'bytes 5-15/4051' : null)
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'a'.repeat(length))
  }
)
it('streams local ranges, rejects revoked tokens and cross-origin requests', async () => {
  const url = media.origin + '/upload/' + token
  const content = await readFile(local)
  const response = await fetch(url, { headers: { range: 'bytes=5-15' } })
  expect(response.status).toBe(206)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(content.subarray(5, 16))
  expect((await fetch(url, { headers: { range: 'bytes=10-0' } })).status).toBe(416)
  expect((await fetch(url, { headers: { origin: 'https://example.com' } })).status).toBe(403)
  resolveLocalMediaPreview.mockReturnValue(undefined)
  expect((await fetch(url)).status).toBe(404)
})
