import { createServer, get as httpGet, type IncomingMessage, type ServerResponse } from 'node:http'
import { get as httpsGet } from 'node:https'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import mime from 'mime'
import type { OssService } from './oss-service'

type Previews = Pick<OssService, 'resolveLocalMediaPreview' | 'resolveObjectPreview'>

async function streamLocal(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { size } = await stat(path)
  const range = req.headers.range
  const match = range?.match(/^bytes=(\d*)-(\d*)$/)
  const start = match?.[1]
    ? Number(match[1])
    : match?.[2]
      ? Math.max(0, size - Number(match[2]))
      : 0
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (range && (!match || (!match[1] && !match[2]) || start > end)) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    return
  }
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  res.writeHead(range ? 206 : 200, {
    'Content-Type': mime.getType(path) || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1
  })
  if (req.method === 'HEAD' || !size) res.end()
  else await pipeline(createReadStream(path, { start, end }), res)
}

export async function startMediaServer(oss: Previews) {
  const server = createServer((req, res) => {
    const fail = (): void => {
      if (res.headersSent) res.destroy()
      else res.writeHead(502).end()
    }
    const match = req.url?.match(/^\/(object|upload)\/([a-f0-9-]{36})$/)
    if (!match || req.headers.host !== '127.0.0.1:' + req.socket.localPort)
      return void res.writeHead(404).end()
    const origin = req.headers.origin
    if (
      origin &&
      ![
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
        'http://127.0.0.1:1420'
      ].includes(origin)
    )
      return void res.writeHead(403).end()
    res.setHeader('Access-Control-Allow-Origin', origin || '*')
    res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.method === 'OPTIONS')
      return void res
        .writeHead(204, {
          'Access-Control-Allow-Headers': 'Range',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS'
        })
        .end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end()
    if (match[1] === 'upload') {
      const path = oss.resolveLocalMediaPreview(match[2])
      if (!path) return void res.writeHead(404).end()
      void streamLocal(path, req, res).catch(fail)
      return
    }
    const url = oss.resolveObjectPreview(match[2], req.method)
    if (!url) return void res.writeHead(404).end()
    const get = url.startsWith('https:') ? httpsGet : httpGet
    const upstream = get(
      url,
      { method: req.method, headers: req.headers.range ? { Range: req.headers.range } : {} },
      (response) => {
        for (const header of [
          'content-type',
          'content-length',
          'content-range',
          'accept-ranges',
          'content-encoding'
        ]) {
          const value = response.headers[header]
          if (value) res.setHeader(header, value)
        }
        res.writeHead(response.statusCode || 502)
        void pipeline(response, res).catch(fail)
      }
    )
    upstream.on('error', fail)
    res.on('close', () => upstream.destroy())
  })
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  )
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('预览服务启动失败')
  return { server, origin: 'http://127.0.0.1:' + address.port }
}
