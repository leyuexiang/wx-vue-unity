import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, loadEnv, preview } from 'vite'
import { createUnityWebSameOrigin } from '../server/unityWebSameOrigin.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
process.chdir(root)
const [originArgument, keyPath, certPath] = process.argv.slice(2)
const origin = new URL(originArgument)
const https = { key: readFileSync(keyPath), cert: readFileSync(certPath) }
// 独立构建入口与开发入口读取相同的物联网转发地址。
const env = loadEnv('development', root, ['VITE_', 'UNITY_WEB_DEV_IOT_ADMIN_URL'])
const base = env.VITE_BASE_URL || '/dts/'
const sameOrigin = createUnityWebSameOrigin(root, origin, base, env)

// 浏览器从加密入口同源访问业务、对象存储和 Unity 资源。源站地址仅用于服务端转发。
Object.assign(process.env, sameOrigin.clientEnv)

/** 网关先绑定空闲的环回端口，网页服务随后开放。两者共用生命周期。 */
async function serve(output) {
  const { gateway, port } = await sameOrigin.startGateway()
  try {
    // 配置和构建文件按应用根路径转发。启动接口返回的资源与业务会话地址位于站点根路径。
    const { httpServer } = await preview({
      configFile: false, base, build: { outDir: output },
      preview: {
        host: origin.hostname, port: Number(origin.port || 443), strictPort: true, https,
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'credentialless',
        },
        proxy: sameOrigin.proxy(port),
      },
    })
    const upgraded = new Set()
    httpServer.on('upgrade', (_request, socket) => {
      upgraded.add(socket)
      socket.once('close', () => upgraded.delete(socket))
    })
    const closed = once(httpServer, 'close')
    const stop = () => {
      httpServer.close()
      httpServer.closeAllConnections()
      // 升级后的长连接由网页服务单独管理，停止时一并关闭。
      for (const socket of upgraded) socket.destroy()
    }
    const gatewayExit = () => {
      console.error('局域网渲染网关提前退出')
      process.exitCode = 1
      stop()
    }
    gateway.once('exit', gatewayExit)
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (gateway.exitCode !== null || gateway.signalCode !== null) gatewayExit()
    else console.log(`局域网网页渲染入口：${origin.origin}${base}sceneManage`)
    await closed
    gateway.off('exit', gatewayExit)
  } finally {
    gateway.kill()
  }
}

// 每次启动从固定构建目录创建独立的站点目录，重建时无需覆盖仍在运行的网页文件。
const buildRoot = path.join(root, 'dist', 'web-unity-lan')
mkdirSync(buildRoot, { recursive: true })
const output = mkdtempSync(path.join(buildRoot, 'site-'))
try {
  // 保留对公共图片的构建期解析，只复制网页所需的静态文件。播放器由网关按版本直接读取。
  await build({ mode: 'development', logLevel: 'warn', build: {
    outDir: output, copyPublicDir: false, reportCompressedSize: false,
  } })
  for (const directory of ['config', 'images']) {
    cpSync(path.join(root, 'public', directory), path.join(output, directory), { recursive: true })
  }
  await serve(output)
} finally {
  rmSync(output, { recursive: true, force: true })
}
