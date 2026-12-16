import { createInterface } from 'node:readline'

export function dataDirectory(): string {
  const path = process.env.OSS_BROWSER_DATA
  if (!path) throw new Error('缺少应用数据目录')
  return path
}

// Only the host can answer these requests. They are never dispatched from webview calls.
let sequence = 0
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>()
function send(message: object): void {
  process.stdout.write(JSON.stringify(message) + '\n')
}

export function native<T>(action: string, data?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = ++sequence
    pending.set(request, { resolve: (value) => resolve(value as T), reject })
    send({ request, action, data })
  })
}

export function emit(event: string, data: unknown): void {
  send({ event, data })
}

export function serve(handlers: Record<string, (...args: never[]) => unknown>): void {
  // Keep SDK diagnostics off the JSON transport.
  console.log = console.info = console.warn = console.debug = console.error = () => {}
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  input.on('close', () => process.exit(0))
  input.on('line', async (line) => {
    const message = JSON.parse(line)
    if (message.request !== undefined) {
      const callback = pending.get(message.request)
      pending.delete(message.request)
      if (message.error) callback?.reject(new Error(message.error))
      else callback?.resolve(message.result)
      return
    }
    const { id, channel, args } = message
    try {
      if (!Object.hasOwn(handlers, channel)) throw new Error('未知操作')
      const result = await handlers[channel](...(args as never[]))
      send({ id, result: result ?? null })
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : '操作失败' })
    }
  })
}
