import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { createServer as createViteServer } from 'vite'
import { createUnityWebSameOrigin } from '../unityWebSameOrigin.ts'

/** 两个隔离上游回显转发结果，验收实际代理顺序、查询参数和认证头。 */
async function startUpstream(t: TestContext, name: string) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ name, url: req.url, method: req.method, authorization: req.headers.authorization, tenant: req.headers['tenant-id'] }))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()) }))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

test('物联网管理走专用代理，场景业务和测点查询仍走场景网关', async t => {
  const [scene, iot] = await Promise.all([startUpstream(t, 'scene'), startUpstream(t, 'iot')])
  const shared = createUnityWebSameOrigin(process.cwd(), new URL('https://localhost:8443'), '/threeWeb/', {
    VITE_DIM3D_SERVER_URL: scene, UNITY_WEB_DEV_IOT_ADMIN_URL: iot + '/dts-api/',
  })
  // 验收只发送代理请求，无需预构建或修改当前开发服务的依赖缓存。
  const web = await createViteServer({
    configFile: false, envFile: false, publicDir: false, optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, proxy: shared.proxy(5191), hmr: false, watch: null },
  })
  t.after(() => web.close())
  await web.listen(0)
  const origin = web.resolvedUrls?.local[0] || web.resolvedUrls?.network[0]
  assert.ok(origin)

  const get = async (url: string, method = 'GET') => {
    const response = await fetch(new URL(url, origin), { method, headers: { Authorization: 'Bearer fixture', 'tenant-id': '1' } })
    assert.equal(response.status, 200)
    return response.json()
  }
  const connector = '/admin-api/iot/connector/page?pageNo=1&pageSize=10'
  assert.deepEqual(await get(connector), {
    name: 'iot', url: '/dts-api' + connector, method: 'GET', authorization: 'Bearer fixture', tenant: '1',
  })
  assert.equal((await get('/admin-api/iot/device-binding/page')).name, 'iot')
  assert.equal((await get('/admin-api/iot/message-inbox/replay', 'POST')).method, 'POST')
  assert.equal((await get('/api/operation/dim3d/scene/page')).name, 'scene')
  assert.equal((await get('/admin-api/dimensions/iot-state/get')).name, 'scene')
})
