import { it } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

// 分别覆盖本机默认根路径与共享站点的网关前缀，交付目录仍可独立移动。
for (const { layout, publicPathPrefix } of [
  { layout: 'public/unity-web', publicPathPrefix: '' },
  { layout: 'unity-web', publicPathPrefix: '/dts/unity-runtime' },
]) {
  it(`网关支持移动后的 ${layout} 布局`, { timeout: 15000 }, async (context) => {
    const temporaryRoot = fileURLToPath(new URL('../../.tmp/', import.meta.url))
    await mkdir(temporaryRoot, { recursive: true })
    const root = await mkdtemp(path.join(temporaryRoot, 'unity-deployment-'))
    let child: ReturnType<typeof spawn> | undefined
    let backend: ReturnType<typeof createServer> | undefined
    context.after(async () => {
      // 先结束占用目录和连接的进程，再删除临时文件，兼容窗口系统的目录占用规则。
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill()
        await once(child, 'exit')
      }
      if (backend) {
        backend.closeAllConnections()
        await new Promise<void>(resolve => backend!.close(() => resolve()))
      }
      await rm(root, { recursive: true, force: true })
    })
    const buildDirectory = path.join(root, layout, 'player/Build')
    await mkdir(buildDirectory, { recursive: true })
    await mkdir(path.join(root, layout, 'art/9tyf'), { recursive: true })
    await mkdir(path.join(root, 'server'))
    await mkdir(path.join(root, 'unrelated-working-directory'))
    const identity = { schemaVersion: 1, platform: 'WebGL', projectId: '1', releaseHash: 'sha256:' + 'a'.repeat(64),
      appCompatibility: '0.1.0', unityVersion: '6000.6.7f1' }
    await writeFile(path.join(root, layout, 'ArtStartupRelease.json'), JSON.stringify(identity))
    await writeFile(path.join(root, layout, 'art/9tyf/ArtReleaseManifest.json'), JSON.stringify(identity))
    for (const suffix of ['loader.js', 'framework.js', 'data', 'wasm']) {
      await writeFile(path.join(buildDirectory, `player.${suffix}`), 'fixture')
    }
    await copyFile(new URL('../unityWebDevGateway.ts', import.meta.url), path.join(root, 'server/unityWebDevGateway.ts'))
    await copyFile(new URL('../unityWebPackages.ts', import.meta.url), path.join(root, 'server/unityWebPackages.ts'))

    // 模拟配置仍指向已删除的研发包：网关需可启动，配置入口仍能修复部署。
    await mkdir(path.join(root, 'config'))
    await writeFile(path.join(root, 'config/webgpu-packages.json'), JSON.stringify({
      active: 'development', packages: { stable: 'unity-web/player', development: 'missing-package/player' },
    }))

    // 模拟本机身份后端，验证启动接口仍沿用正常登录校验流程。
    backend = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json')
      // 回传只读资源请求，检查本机加密入口保留资源编号、签名参数与租户身份。
      if (request.url?.startsWith('/admin-api/dim3d/resources/')) {
        response.end(JSON.stringify({ url: request.url, authorization: request.headers.authorization,
          tenant: request.headers['tenant-id'], method: request.method }))
        return
      }
      response.end(JSON.stringify({ code: 200, data: { user: { id: '1' } } }))
    })
    backend.listen(0, '127.0.0.1')
    await once(backend, 'listening')
    const backendPort = (backend.address() as { port: number }).port
    const reservation = createServer()
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const port = (reservation.address() as { port: number }).port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    const env = { ...process.env, UNITY_WEB_DEV_PORT: String(port),
      UNITY_WEB_DEV_BACKEND: `http://127.0.0.1:${backendPort}`, UNITY_WEB_DEV_PUBLIC_ORIGIN: 'https://deployment.test',
      UNITY_WEB_DEV_PUBLIC_PATH_PREFIX: publicPathPrefix,
      UNITY_WEB_DEV_API_MODE: 'admin' }
    // 清除开发终端中的路径覆盖，检查网关依靠自身相对位置定位交付目录。
    for (const key of ['UNITY_WEB_DEV_PLAYER_DIR', 'UNITY_WEB_DEV_ART_DIR', 'UNITY_WEB_DEV_DESCRIPTOR_FILE',
      'UNITY_WEB_DEV_PROJECT_ID', 'UNITY_WEB_DEV_PROJECT_NAME']) delete env[key]
    child = spawn(process.execPath, ['--experimental-strip-types', path.join(root, 'server/unityWebDevGateway.ts')], {
      cwd: path.join(root, 'unrelated-working-directory'), env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let diagnostics = ''
    child.stderr.on('data', value => { diagnostics += String(value) })
    const address = `http://127.0.0.1:${port}`
    let ready = false
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      ready = await fetch(`${address}/health`).then(response => response.ok).catch(() => false)
      if (!ready) await setTimeout(50)
    }
    assert.ok(ready, diagnostics)
    const headers = {
      Authorization: 'Bearer fixture', ClientId: 'fixture', 'X-Unity-Platform': 'operation', 'tenant-id': '1',
    }
    const missingPackage = await fetch(`${address}/bootstrap`, { headers })
    assert.equal(missingPackage.status, 503)
    assert.deepEqual(await missingPackage.json(), { code: 'UNITY_WEB_DEPLOYMENT_UNAVAILABLE',
      error: '资源包不完整：请确认播放器、启动描述和美术资源清单均已放入该目录' })
    const brokenConfig = await (await fetch(`${address}/config/webgpu`, { headers })).json()
    const repaired = await fetch(`${address}/config/webgpu`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...brokenConfig, active: 'stable' }),
    })
    assert.equal(repaired.status, 200)
    // 资源代理必须限定已登录身份和只读路由，不能把网关变成任意后端转发入口。
    const resourcePath = '/admin-api/dim3d/resources/2122892047650189313/current'
    assert.equal((await fetch(`${address}${resourcePath}`)).status, 401)
    assert.equal((await fetch(`${address}${resourcePath}`, { headers: { Authorization: 'Bearer fixture' } })).status, 401)
    const current = await (await fetch(`${address}${resourcePath}`, { headers })).json()
    assert.deepEqual(current, { url: resourcePath, authorization: 'Bearer fixture', tenant: '1', method: 'GET' })
    const filePath = resourcePath.replace('/current', '/file?revision=1&contentHash=abc&path=textures%2Ftest.png')
    const file = await (await fetch(`${address}${filePath}`, { headers })).json()
    assert.equal(file.url, filePath)
    assert.equal((await fetch(`${address}${resourcePath}`, { method: 'POST', headers })).status, 404)
    assert.equal((await fetch(`${address}${resourcePath.replace('/current', '/delete')}`, { headers })).status, 404)
    const response = await fetch(`${address}/bootstrap`, { headers })
    assert.equal(response.status, 200)
    const bootstrap = await response.json() as {
      build: Record<string, unknown>; art: { releaseBaseUrl: string; projectId: string }; business: { apiBaseUrl: string }
    }
    assert.equal(bootstrap.art.projectId, identity.projectId)
    // 相对地址包含版本快照；前端代理去掉应用根下的 unity-runtime 前缀后交给网关。
    assert.match(String(bootstrap.build.loaderUrl), /^\.\/unity-runtime\/packages\/[0-9a-f]{24}\/player\/Build\/player.loader.js$/)
    const artUrl = new URL(bootstrap.art.releaseBaseUrl)
    const sessionUrl = new URL(bootstrap.business.apiBaseUrl)
    assert.equal(artUrl.origin, 'https://deployment.test')
    assert.equal(sessionUrl.origin, artUrl.origin)
    assert.match(artUrl.pathname.slice(publicPathPrefix.length), /^\/art\/[0-9a-f]{24}\/$/)
    assert.match(sessionUrl.pathname.slice(publicPathPrefix.length), /^\/session\/[0-9a-f-]{36}$/)
    assert.ok(artUrl.pathname.startsWith(`${publicPathPrefix}/art/`))
    assert.ok(sessionUrl.pathname.startsWith(`${publicPathPrefix}/session/`))
    const playerUrl = String(bootstrap.build.loaderUrl).replace('./unity-runtime', '')
    // 主页面经同源代理读取线程脚本时，脚本自身必须携带隔离策略，防止卡在引擎初始化。
    const frameworkResponse = await fetch(`${address}${playerUrl.replace('player.loader.js', 'player.framework.js')}`)
    assert.equal(frameworkResponse.headers.get('cross-origin-embedder-policy'), 'credentialless')
    assert.equal(bootstrap.build.codeUrl, String(bootstrap.build.loaderUrl).replace('player.loader.js', 'player.wasm'))
    assert.equal(bootstrap.build.streamingAssetsUrl, String(bootstrap.build.loaderUrl).replace('Build/player.loader.js', 'StreamingAssets'))
    assert.equal((await fetch(`${address}${playerUrl}`)).status, 200)

    // 配置接口必须校验身份和来源，不能因为播放器资源公开而顺带开放写配置能力。
    assert.equal((await fetch(`${address}/config/webgpu`)).status, 401)
    assert.equal((await fetch(`${address}/config/webgpu/directories`)).status, 401)
    assert.equal((await fetch(`${address}/config/webgpu`, { headers: { ...headers, 'X-Unity-Platform': 'tenant' } })).status, 403)
    assert.equal((await fetch(`${address}/config/webgpu`, { headers: { ...headers, Origin: 'https://untrusted.test' } })).status, 403)
    const initial = await (await fetch(`${address}/config/webgpu`, { headers })).json() as Record<string, unknown>
    // 从正常配置接口进入目录选择，再提交 player 层相对路径，验证整个选择和切换链路。
    const listed = await fetch(`${address}/config/webgpu/directories?path=unity-web%2Fplayer`, { headers })
    assert.equal(listed.status, 200)
    const directory = await listed.json() as { path: string; selection: { ready: boolean } }
    assert.equal(directory.path, 'unity-web/player')
    assert.equal(directory.selection.ready, true)
    assert.equal((await fetch(`${address}/config/webgpu/directories?path=..%2Fserver`, { headers })).status, 400)
    const configure = (method: string, body: unknown, suffix = '') => fetch(`${address}/config/webgpu${suffix}`, {
      method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    assert.equal((await configure('PUT', { oversized: 'x'.repeat(9000) })).status, 413)
    assert.equal((await configure('PUT', null)).status, 400)
    const broken = { ...initial, active: 'development', packages: { stable: 'unity-web', development: 'missing-package' } }
    assert.equal((await configure('PUT', broken)).status, 400)
    assert.equal((await configure('PUT', { ...initial, packages: { stable: '../outside', development: '' } })).status, 400)
    const checked = await (await configure('POST', broken, '/check')).json() as { checks: { development: { ready: boolean } } }
    assert.equal(checked.checks.development.ready, false)

    // 在另一个完整目录准备研发包，验证切换实际改变播放器和美术资源，而旧场景地址仍可用。
    const developmentRoot = path.join(root, path.dirname(layout), 'unity-web-development')
    await mkdir(path.join(developmentRoot, 'player/Build'), { recursive: true })
    await mkdir(path.join(developmentRoot, 'art/9tyf'), { recursive: true })
    const development = JSON.stringify({ ...identity, projectId: 'development' })
    await writeFile(path.join(developmentRoot, 'ArtStartupRelease.json'), development)
    await writeFile(path.join(developmentRoot, 'art/9tyf/ArtReleaseManifest.json'), development)
    // 网页与桌面共用脚本目录。实际放置未登记文件，确保拒绝响应来自访问限制。
    const hotfix = 'Windows/9tyf/CodeHotfix'
    const assets = path.join(developmentRoot, 'player/StreamingAssets')
    await mkdir(path.join(assets, hotfix, 'lua'), { recursive: true })
    await mkdir(path.join(assets, 'Config'))
    const manifest = { schema: 1, project: 'jtyf-dts-webgpu', entry: 'lua/main.lua', files: [{ path: 'lua/main.lua' }] }
    await writeFile(path.join(assets, hotfix, 'manifest.json'), JSON.stringify(manifest))
    const blocked = [hotfix + '/lua/other.lua', 'Windows/9tyf/other.json', 'Config/config.json']
    for (const file of [...blocked, hotfix + '/lua/main.lua']) await writeFile(path.join(assets, file), 'fixture')
    for (const suffix of ['loader.js', 'framework.js', 'data', 'wasm']) {
      await writeFile(path.join(developmentRoot, 'player/Build', `player.${suffix}`), 'development-fixture')
    }
    const next = { ...initial, active: 'development', packages: { stable: 'unity-web/player', development: 'unity-web-development/player' } }
    const saved = await configure('PUT', next)
    assert.equal(saved.status, 200)
    assert.equal((await configure('PUT', next)).status, 409, '过期修订号不能覆盖刚保存的配置')
    const changed = await (await fetch(`${address}/bootstrap`, { headers })).json() as {
      build: { loaderUrl: string; streamingAssetsUrl: string }; art: { releaseBaseUrl: string; descriptorBase64: string; projectId: string }
    }
    assert.equal(changed.art.projectId, 'development')
    const base = address + changed.build.streamingAssetsUrl.replace('./unity-runtime', '')
    assert.deepEqual(await (await fetch(base + '/' + hotfix + '/manifest.json')).json(), manifest)
    assert.equal(await (await fetch(base + '/' + hotfix + '/lua/main.lua')).text(), 'fixture')
    for (const file of blocked) assert.equal((await fetch(base + '/' + file)).status, 404)
    assert.notEqual(changed.build.loaderUrl, bootstrap.build.loaderUrl)
    assert.match(Buffer.from(changed.art.descriptorBase64, 'base64').toString(), /development/)
    assert.equal(await (await fetch(`${address}${changed.build.loaderUrl.replace('./unity-runtime', '')}`)).text(), 'development-fixture')
    assert.equal(await (await fetch(`${address}${playerUrl}`)).text(), 'fixture', '旧会话继续读取原资源')
    // 模拟站点代理剥离前缀后的请求路径，核对本机与共享站点形态可读取相同资源。
    const artPath = new URL(changed.art.releaseBaseUrl).pathname.slice(publicPathPrefix.length)
    assert.match(await (await fetch(`${address}${artPath}ArtReleaseManifest.json`)).text(), /development/)
    assert.equal((await fetch(`${address}${artPath}../../server/unityWebDevGateway.ts`)).status, 404)
    const persisted = JSON.parse(await readFile(path.join(root, 'config/webgpu-packages.json'), 'utf8'))
    assert.equal(persisted.active, 'development')
    // 已保存的包被移动或损坏时，返回明确原因且不回退稳定包；恢复文件后无需改会话配置。
    for (const relative of ['player/Build/player.wasm', 'ArtStartupRelease.json']) {
      const source = path.join(developmentRoot, relative)
      const moved = source + '.unavailable'
      await rename(source, moved)
      try {
        const unavailable = await fetch(`${address}/bootstrap`, { headers })
        assert.equal(unavailable.status, 503)
        const failure = await unavailable.json() as { code: string; error: string }
        assert.equal(failure.code, 'UNITY_WEB_DEPLOYMENT_UNAVAILABLE')
        assert.match(failure.error, /资源包不完整|资源包缺少播放器文件/)
        assert.ok(!failure.error.includes(root), '公开提示不得包含磁盘绝对路径')
        assert.equal((await fetch(`${address}/bootstrap`)).status, 401, '仍须先校验登录身份')
      } finally {
        await rename(moved, source)
      }
      assert.equal((await fetch(`${address}/bootstrap`, { headers })).status, 200)
    }
  })
}
