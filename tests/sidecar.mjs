import { createServer } from 'node:http'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

test(
  'standalone service supports concurrent requests and private host callbacks',
  { timeout: 15000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), 'oss-browser-sidecar-'))
    let signed = false
    const server = createServer((req, res) => {
      signed = !!req.headers.authorization
      res.writeHead(200, { 'Content-Type': 'application/xml' })
      res.end(
        '<ListAllMyBucketsResult><Owner><ID>test</ID></Owner><Buckets><Bucket><Name>fixture</Name><Location>oss-test</Location></Bucket></Buckets><IsTruncated>false</IsTruncated></ListAllMyBucketsResult>'
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    await writeFile(join(data, 'service.cjs'), await readFile('out/service.cjs'))
    const child = spawn(process.execPath, [resolve(data, 'service.cjs')], {
      cwd: data,
      env: { ...process.env, OSS_BROWSER_DATA: data, OSS_BROWSER_RELEASE: '0' }
    })
    t.after(async () => {
      if (child.exitCode === null) child.kill()
      await rm(data, { recursive: true, force: true })
    })
    const input = createInterface({ input: child.stdout })
    const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
    let profile
    const results = []
    send({ id: 1, channel: 'system:getVersion', args: [] })
    send({
      id: 2,
      channel: 'profiles:save',
      args: [
        {
          id: 'test',
          label: '测试',
          config: { accessKeySecret: 'test-password', endpoint: 'oss.example' }
        }
      ]
    })
    send({ id: 3, channel: 'open-profiles', args: [] })
    send({ id: 4, channel: 'constructor', args: [] })
    send({
      id: 6,
      channel: 'auth:connect',
      args: [
        {
          endpoint: '127.0.0.1:' + server.address().port,
          endpointMode: 'custom',
          secure: false,
          accessKeyId: 'fixture',
          accessKeySecret: 'mock-secret'
        }
      ]
    })
    for await (const line of input) {
      const response = JSON.parse(line)
      if (response.request) {
        if (response.action === 'seal-profile') {
          profile = response.data.config
          send({ request: response.request, result: 'sealed' })
        } else {
          assert.equal(response.action, 'open-profiles')
          const [{ id, label, encryptedConfig }] = response.data
          assert.equal(encryptedConfig, 'sealed')
          send({ request: response.request, result: [{ id, label, config: profile }] })
        }
      } else {
        results[response.id] = response
        if (response.id === 2) send({ id: 5, channel: 'profiles:list', args: [] })
        if (results.filter(Boolean).length === 6) break
      }
    }
    assert.equal(results[1].result, JSON.parse(await readFile('package.json', 'utf8')).version)
    assert.equal(results[6].error, undefined)
    assert.ok(signed)
    assert.equal(results[6].result[0].name, 'fixture')
    assert.equal(results[2].error, undefined)
    assert.ok(results[3].error && results[4].error)
    assert.equal(results[5].result[0].label, '测试')
    assert.ok(!JSON.stringify(results).includes('test-password'))
    assert.ok(!(await readFile(join(data, 'profiles-v2.json'), 'utf8')).includes('test-password'))
    const exit = once(child, 'exit')
    child.stdin.end()
    assert.equal((await exit)[0], 0)
  }
)
