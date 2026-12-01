import { execFileSync, fork } from 'node:child_process'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { Agent as HttpsAgent } from 'node:https'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'
import * as tls from 'node:tls'
import type { ProxyOptions } from 'vite'

/** 发布接口和播放器都依赖站点根来源，路径前缀由代理规则单独处理。 */
export function readUnityWebOrigin(value: string, name: string, secure = true): URL {
  const url = URL.parse(value)
  if (!url || (url.protocol !== 'https:' && (secure || url.protocol !== 'http:')) ||
      url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} 必须填写 ${secure ? 'HTTPS' : 'HTTP 或 HTTPS'} 站点根地址`)
  }
  return url
}

/** 优先使用现有证书。Windows 默认材料不可用时复用项目证书脚本，仅补齐文件。 */
export function readUnityWebDevTls(root: string, origin: URL, env: Record<string, string>) {
  const { UNITY_WEB_DEV_TLS_KEY: key, UNITY_WEB_DEV_TLS_CERT: cert } = env
  if (Boolean(key) !== Boolean(cert)) throw new Error('开发证书和私钥路径需要一同配置')
  const hostname = origin.hostname.replace(/^\[|\]$/g, '')
  const local = hostname === 'localhost'
  const windows = process.platform === 'win32'
  const localAppData = process.env.LOCALAPPDATA || (windows ? path.join(homedir(), 'AppData', 'Local') : root)
  const localCertificateDirectory = path.join(root, '.tmp', 'unity-web-dev')
  const certificateDirectory = local ? localCertificateDirectory
    : path.join(localAppData, 'wx-vue-unity', 'lan-webgpu', hostname)
  const keyPath = key ? path.resolve(root, key) : path.join(certificateDirectory, local ? 'localhost-key.pem' : 'server-key.pem')
  const certPath = cert ? path.resolve(root, cert) : path.join(certificateDirectory, local ? 'localhost-cert.pem' : 'server-cert.pem')
  const readFiles = () => {
    const files = { key: readFileSync(keyPath), cert: readFileSync(certPath) }
    const certificate = new X509Certificate(files.cert)
    const match = isIP(hostname) ? certificate.checkIP(hostname) : certificate.checkHost(hostname)
    const now = Date.now()
    // 启动前核对名称、有效期与证书私钥的配对，避免网页监听后才暴露配置错误。
    if (!match || now < certificate.validFromDate.getTime() || now >= certificate.validToDate.getTime() ||
        !certificate.checkPrivateKey(createPrivateKey(files.key))) {
      throw new Error('证书的地址、有效期或配对私钥不符合当前入口')
    }
    return files
  }
  try {
    return readFiles()
  } catch (error) {
    if (key || !windows || (!local && isIP(hostname) !== 4)) {
      throw new Error(`无法使用 ${origin.host} 的开发证书，请核对证书地址、有效期和私钥配置`, { cause: error })
    }
  }

  const script = path.join(root, 'scripts', local ? 'createUnityWebDevCertificate.ps1' : 'startUnityWebLan.ps1')
  const args = ['-NoProfile', '-NonInteractive', '-File', script,
    ...(local ? ['-RefreshFiles'] : ['-Address', hostname, '-CertificateOnly'])]
  const options = { timeout: 30000, windowsHide: true, env: { ...process.env, LOCALAPPDATA: localAppData } }
  try {
    try {
      execFileSync('pwsh.exe', args, options)
    } catch (error) {
      // 兼容资源管理器启动的终端未把 PowerShell 7 放到搜索路径的情况。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const marker = path.join(localCertificateDirectory, 'powershell-path.txt')
      const runtime = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : ''
      if (!path.isAbsolute(runtime) || path.basename(runtime).toLowerCase() !== 'pwsh.exe' || !existsSync(runtime)) throw error
      execFileSync(runtime, args, options)
    }
    return readFiles()
  } catch (error) {
    throw new Error(`无法自动准备 ${origin.host} 的开发证书，请检查 PowerShell 7 和本机网卡，或配置证书与私钥路径`, { cause: error })
  }
}

/** 让热更新开发页和局域网构建使用同一套业务、资源与信令代理。 */
export function createUnityWebSameOrigin(root: string, origin: URL, base: string, env: Record<string, string>) {
  const backend = readUnityWebOrigin(env.VITE_DIM3D_SERVER_URL, 'VITE_DIM3D_SERVER_URL', false)
  // Vite 为应用根路径补齐末尾斜杠，代理使用相同规则，兼容省略斜杠的环境配置。
  const runtimePrefix = new URL('unity-runtime', new URL(base.replace(/\/?$/, '/'), origin)).pathname
  const gis = new URL(env.VITE_GIS_SOURCE_URL || '/gis-source', backend)
  const gisPath = gis.pathname.replace(/\/$/, '')
  const dataPrefix = env.VITE_DATA_MIDDLEWARE_PREFIX?.replace(/\/$/, '')
  const signal = env.VITE_UNITY_CLOUD_SIGNAL_URL ? new URL(env.VITE_UNITY_CLOUD_SIGNAL_URL) : undefined
  const signalPath = '/unity-cloud-signal'
  const iotAdmin = env.UNITY_WEB_DEV_IOT_ADMIN_URL ? new URL(env.UNITY_WEB_DEV_IOT_ADMIN_URL) : undefined
  if (iotAdmin && (!['http:', 'https:'].includes(iotAdmin.protocol) || iotAdmin.username || iotAdmin.password || iotAdmin.search || iotAdmin.hash)) {
    throw new Error('物联网管理上游须填写站点地址及代理前缀，不含凭据、查询参数或片段')
  }
  const iotAdminPrefix = iotAdmin?.pathname.replace(/\/+$/, '') || ''
  // 内网站点的证书可由操作系统信任，同时保留运行库原有证书配置和主机名校验。
  const iotAdminAgent = iotAdmin?.protocol === 'https:' && tls.getCACertificates
    ? new HttpsAgent({ ca: [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] }) : undefined
  // 浏览器只访问加密站点，原有服务地址继续由服务器侧持有和转发。
  const clientEnv = {
    VITE_DIM3D_SERVER_URL: '',
    VITE_DIM3D_AMM_SERVER_URL: '',
    VITE_UNITY_RESOURCE_API_ORIGIN: origin.origin,
    VITE_UNITY_PUBLICATION_API_ORIGIN: origin.origin,
    VITE_UNITY_WEB_BOOTSTRAP_URL: './unity-runtime/bootstrap',
    VITE_GIS_SOURCE_URL: '/gis-source',
    ...(signal ? { VITE_UNITY_CLOUD_SIGNAL_URL: `wss://${origin.host}${signalPath}${signal.search}` } : {}),
  }

  /** 精确的本机播放器和资源路由优先于通用业务代理，保留签发请求的正文、请求头与查询参数。 */
  function proxy(gatewayPort: number): Record<string, ProxyOptions> {
    const target = `http://127.0.0.1:${gatewayPort}`
    return {
      [`${runtimePrefix}/`]: { target, rewrite: url => url.slice(runtimePrefix.length) },
      '^/(?:art|session)/': { target },
      '^/admin-api/dim3d/resources/[1-9]\\d{0,18}/(?:current|file)(?:[?]|$)': { target },
      // 三类管理接口复用部署站点的专用路由；场景测点与订阅仍按各自场景环境转发。
      ...(iotAdmin ? {
        '^/admin-api/iot/(?:connector|device-binding|message-inbox)/[A-Za-z0-9_-]+(?:[?]|$)': {
          target: iotAdmin.origin, changeOrigin: true, agent: iotAdminAgent, rewrite: url => iotAdminPrefix + url,
        },
      } : {}),
      '^/(?:admin-api|api)(?:/|[?]|$)': { target: backend.origin, changeOrigin: true },
      '^/dimensions/ws(?:/|[?]|$)': { target: backend.origin, changeOrigin: true, ws: true },
      '/gis-source/': { target: gis.origin, changeOrigin: true, rewrite: url => gisPath + url.slice('/gis-source'.length) },
      ...(env.VITE_DIM3D_AMM_SERVER_URL ? { '/amm/': { target: env.VITE_DIM3D_AMM_SERVER_URL, changeOrigin: true } } : {}),
      ...(env.VITE_DATA_MIDDLEWARE_URL && dataPrefix ? {
        [`${dataPrefix}/`]: { target: env.VITE_DATA_MIDDLEWARE_URL, changeOrigin: true, rewrite: url => url.slice(dataPrefix.length) },
      } : {}),
      ...(signal ? {
        [`^${signalPath}(?:[?]|$)`]: { target: signal.origin, changeOrigin: true, ws: true,
          rewrite: url => signal.pathname + url.slice(signalPath.length) },
      } : {}),
    }
  }

  /** 由系统分配环回端口，网关就绪后才开放网页。启动失败和超时均回收子进程。 */
  async function startGateway() {
    const gateway = fork(path.join(root, 'server', 'unityWebDevGateway.ts'), [], {
      execArgv: ['--experimental-strip-types'],
      env: {
        ...process.env,
        UNITY_WEB_DEV_BACKEND: backend.origin,
        UNITY_WEB_DEV_PORT: '0',
        UNITY_WEB_DEV_API_MODE: env.VITE_DIM3D_API_MODE === 'admin' ? 'admin' : 'reference',
        UNITY_WEB_DEV_PAGE_ORIGIN: origin.origin,
        UNITY_WEB_DEV_PUBLIC_ORIGIN: origin.origin,
        UNITY_WEB_DEV_PUBLIC_PATH_PREFIX: '',
      },
    })
    const waiting = new AbortController()
    const signal = AbortSignal.any([waiting.signal, AbortSignal.timeout(10000)])
    try {
      const [port] = await Promise.race([
        once(gateway, 'message', { signal }),
        once(gateway, 'exit', { signal }).then(() => { throw new Error('网页渲染网关在就绪前退出') }),
      ])
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('网页渲染网关返回了无效的监听端口')
      }
      return { gateway, port }
    } catch (error) {
      gateway.kill()
      throw error
    } finally {
      // 就绪或失败后解除另一条监听，后续运行期由启动方负责。
      waiting.abort()
    }
  }

  return { clientEnv, proxy, startGateway }
}
