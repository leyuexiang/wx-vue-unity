import type { UnityTransport } from './UnityTransport'
import { authContext } from '@/auth/authContext'
import { decodeUnityRpcResponse } from './decodeUnityRpcResponse'
import { loadVegetationModelCatalog, type VegetationModelChoice } from '../runtime/vegetationModelCatalog'
import type { UnityEditorEventType, UnityEditorMethod, UnityEventEnvelope, UnityRequestEnvelope, UnityResponseEnvelope } from '../protocol/types'

type UnityPlayer = { SendMessage: (target: string, method: string, value: string) => void; Quit: () => Promise<void> }
type StartupStatus = { sessionId: string; status: string }
type StartupApi = {
  getStatus: () => StartupStatus
  submit: (context: object, trustedHost: object) => void
  configureBusiness: (config: object, trustedHost: object) => void
  cancel: () => void
}
type UnityCanvas = HTMLCanvasElement & { jtyfArtStartup?: StartupApi; jtyfBusinessChannelTarget?: string }
type Bootstrap = {
  build: { loaderUrl: string; dataUrl: string; frameworkUrl: string; codeUrl: string; streamingAssetsUrl?: string; threadsRequired?: boolean }
  art: { descriptorBase64: string; descriptorSha256: string; releaseBaseUrl: string; projectId: string; allowedOrigins: string[] }
  business: { projectName: string; apiBaseUrl: string; userId: string; allowedApiOrigins: string[] }
}
type UnityMessage = CustomEvent<{ canvas: HTMLCanvasElement; target: string; message: string }>
type WebUnityTransportOptions = {
  /** 构建完成后清除进度文案，并将后续业务启动状态留在内部处理。 */
  hideBusinessStartupStatus?: boolean
  /** 仅构建阶段有播放器提供的百分比，进入业务初始化后清除刻度。 */
  onBuildProgress?: (percentage: number | undefined) => void
}

declare global {
  interface Window {
    createUnityInstance?: (canvas: HTMLCanvasElement, config: object, progress?: (value: number) => void) => Promise<UnityPlayer>
  }
}

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
let nextCanvasId = 0
const withTimeout = <T>(work: Promise<T>, label: string, ms = 30000): Promise<T> => new Promise((resolve, reject) => {
  const timer = window.setTimeout(() => reject(new Error(`${label}超时`)), ms)
  work.then((value) => { window.clearTimeout(timer); resolve(value) }, (error) => { window.clearTimeout(timer); reject(error) })
})

const loadScript = (url: string): Promise<void> => new Promise((resolve, reject) => {
  const script = document.createElement('script')
  script.src = url
  // 全局加载函数已注册后移除脚本节点，多次打开预览不会在文档中积累节点。
  script.onload = () => { script.remove(); resolve() }
  script.onerror = () => { script.remove(); reject(new Error('Unity Web 加载脚本失败')) }
  document.head.append(script)
})

/** Unity Web uses the same editor.v1 JSON-RPC contract as the cloud DataChannel. */
export class WebUnityTransport implements UnityTransport {
  private readonly canvas: UnityCanvas
  private player: UnityPlayer | null = null
  // 关闭加载中的弹窗时也等待播放器退出，保证下一次预览不会与迟到实例同时占用显存。
  private loadingPlayer: Promise<UnityPlayer> | null = null
  private frameworkObjectUrl: string | null = null
  private target = ''
  private closed = false
  private connectPromise: Promise<void> | null = null
  private disconnectPromise: Promise<void> | null = null
  private readonly startupCleanups = new Set<() => void>()
  private artDeployment: Bootstrap['art'] | null = null
  private modelCatalog: Promise<VegetationModelChoice[]> | null = null
  private readonly pending = new Map<string, { resolve: (value: UnityResponseEnvelope<unknown>) => void; reject: (error: Error) => void; timer: number }>()
  private readonly subscribers = new Map<string, Set<(event: UnityEventEnvelope<unknown>) => void>>()

  constructor(
    private readonly container: HTMLElement,
    private readonly bootstrapUrl: string,
    private readonly onStatus?: (message: string) => void,
    private readonly options: WebUnityTransportOptions = {},
  ) {
    this.canvas = document.createElement('canvas') as UnityCanvas
    // Unity WebGPU resolves its canvas with document.querySelector(`#${canvas.id}`).
    this.canvas.id = `unity-web-canvas-${++nextCanvasId}`
    this.canvas.className = 'unity-web-canvas'
    this.canvas.tabIndex = 0
    this.canvas.addEventListener('pointerdown', () => this.canvas.focus({ preventScroll: true }))
    this.canvas.style.cssText = 'width:100%;height:100%;display:block;outline:none'
    // 与云端视频保持一致，仅禁用当前画布的默认右键菜单，不阻断Unity接收右键旋转事件。
    this.canvas.addEventListener('contextmenu', (event) => event.preventDefault())
  }

  connect(): Promise<void> {
    if (this.connectPromise) return this.connectPromise
    this.closed = false
    this.disconnectPromise = null
    this.connectPromise = this.start().catch((error) => { this.connectPromise = null; throw error })
    return this.connectPromise
  }

  async listVegetationModels(): Promise<VegetationModelChoice[]> {
    if (this.closed || !this.artDeployment) throw new Error('Unity 模型资源尚未就绪')
    if (!this.modelCatalog) this.modelCatalog = loadVegetationModelCatalog(this.artDeployment).catch(error => {
      this.modelCatalog = null
      throw error
    })
    return this.modelCatalog
  }

  private async start(): Promise<void> {
    this.options.onBuildProgress?.(undefined)
    this.onStatus?.('读取 Unity Web 部署配置')
    const token = authContext.getAccessToken()
    const clientId = authContext.getClientId()
    const platform = authContext.getPlatformType()
    const tenantId = authContext.get()?.tenantId
    // 相对入口和播放器地址统一基于应用根路径，避免编辑器路由层级改变资源位置。
    // 现有独立部署提供的完整地址仍可按浏览器标准地址解析规则使用。
    const applicationUrl = new URL(import.meta.env.BASE_URL, document.baseURI)
    const response = await fetch(new URL(this.bootstrapUrl, applicationUrl).href, {
      credentials: 'same-origin', cache: 'no-store',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(clientId ? { ClientId: clientId } : {}),
        ...(tenantId ? { 'tenant-id': tenantId } : {}),
        ...(platform ? { 'X-Unity-Platform': platform } : {}) },
    })
    if (!response.ok) {
      // 网关的已知部署错误包含可操作原因；其他代理响应保留状态码，避免显示错误页正文。
      const failure = await response.json().catch(() => null) as { code?: unknown; error?: unknown } | null
      const detail = failure?.code === 'UNITY_WEB_DEPLOYMENT_UNAVAILABLE' && typeof failure.error === 'string'
        ? failure.error.trim() : ''
      throw new Error(`Unity Web 部署配置读取失败：${response.status}${detail ? `（${detail}）。请在系统配置中重新选择完整的 Unity Web 资源包` : ''}`)
    }
    const bootstrap = await response.json() as Bootstrap
    if (this.closed) throw new Error('Unity Web 页面已关闭')
    if (!bootstrap?.build?.loaderUrl || !bootstrap.build.dataUrl || !bootstrap.build.frameworkUrl || !bootstrap.build.codeUrl ||
        !bootstrap.art?.descriptorBase64 || !bootstrap.art.descriptorSha256 || !bootstrap.art.releaseBaseUrl || !bootstrap.art.projectId ||
        !bootstrap.business?.projectName || !bootstrap.business.apiBaseUrl || !bootstrap.business.userId) {
      throw new Error('Unity Web 部署配置缺少构建或启动字段')
    }
    // 在交给加载器和原生线程前一次性解析，确保所有构建文件使用相同的部署基准。
    bootstrap.build = {
      ...bootstrap.build,
      loaderUrl: new URL(bootstrap.build.loaderUrl, applicationUrl).href,
      dataUrl: new URL(bootstrap.build.dataUrl, applicationUrl).href,
      frameworkUrl: new URL(bootstrap.build.frameworkUrl, applicationUrl).href,
      codeUrl: new URL(bootstrap.build.codeUrl, applicationUrl).href,
      streamingAssetsUrl: bootstrap.build.streamingAssetsUrl ? new URL(bootstrap.build.streamingAssetsUrl, applicationUrl).href : undefined,
    }
    if (bootstrap.build.threadsRequired && (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')) {
      throw new Error('Unity WebGPU 原生线程需要网页启用跨源隔离（COOP: same-origin；COEP: credentialless 或 require-corp），配置后请完整刷新页面')
    }
    this.artDeployment = bootstrap.art
    let frameworkUrl = bootstrap.build.frameworkUrl
    if (bootstrap.build.threadsRequired) {
      // 网关不缓存脚本，线程池并发请求同一入口时，任一线程未就绪都会卡在 90%。
      // 主线程与所有工作线程共用本页的一份脚本，跨源请求仍不携带凭据。
      const sameOrigin = new URL(frameworkUrl).origin === window.location.origin
      const framework = await fetch(frameworkUrl, { credentials: sameOrigin ? 'same-origin' : 'omit', cache: 'no-store' })
      if (!framework.ok) throw new Error(`Unity Web 线程框架读取失败：${framework.status}`)
      const source = await framework.text()
      if (this.closed) throw new Error('Unity Web 页面已关闭')
      this.frameworkObjectUrl = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }))
      frameworkUrl = this.frameworkObjectUrl
    }
    this.container.append(this.canvas)
    window.addEventListener('jtyf-message', this.onMessage as EventListener)
    await loadScript(bootstrap.build.loaderUrl)
    if (this.closed) throw new Error('Unity Web 页面已关闭')
    if (!window.createUnityInstance) throw new Error('Unity Web 加载器没有 createUnityInstance')
    this.onStatus?.('加载 Unity Web 构建')
    let lastPercentage = -1
    const loadingPlayer = window.createUnityInstance(this.canvas, {
      dataUrl: bootstrap.build.dataUrl,
      frameworkUrl,
      // 对象地址必须保留到播放器退出，运行中新增的工作线程也会使用该入口。
      ...(bootstrap.build.threadsRequired ? { mainScriptUrlOrBlob: frameworkUrl } : {}),
      codeUrl: bootstrap.build.codeUrl,
      streamingAssetsUrl: bootstrap.build.streamingAssetsUrl,
    }, (progress) => {
      // 播放器创建完成或关闭后忽略迟到的进度，避免重新显示已清除的加载提示。
      if (this.closed || this.player || !Number.isFinite(progress)) return
      const percentage = Math.round(Math.min(1, Math.max(0, progress)) * 100)
      // 合并同一刻度的重复回调，播放器阶段内的进度条只向前推进。
      if (percentage <= lastPercentage) return
      lastPercentage = percentage
      this.options.onBuildProgress?.(percentage)
      this.onStatus?.(`加载 Unity Web 构建 ${percentage}%`)
    })
    this.loadingPlayer = loadingPlayer
    const player = await withTimeout(loadingPlayer, 'Unity Web 构建加载', 180000)
    if (this.closed) throw new Error('Unity Web 页面已关闭')
    this.player = player
    this.options.onBuildProgress?.(undefined)
    await this.startBusiness(bootstrap)
  }

  private async startBusiness(bootstrap: Bootstrap): Promise<void> {
    // 进入此阶段时播放器已创建。预览此时清空构建提示，业务通道仍按原流程等待就绪或报错。
    const showStartupStatus = !this.options.hideBusinessStartupStatus
    if (!showStartupStatus) this.onStatus?.('')
    const api = await withTimeout(new Promise<StartupApi>((resolve, reject) => {
      if (this.canvas.jtyfArtStartup) { resolve(this.canvas.jtyfArtStartup); return }
      const cleanup = () => {
        this.canvas.removeEventListener('jtyf-art-startup-status', onReady)
        this.startupCleanups.delete(cancel)
      }
      const onReady = () => {
        if (!this.canvas.jtyfArtStartup) return
        cleanup()
        resolve(this.canvas.jtyfArtStartup)
      }
      const cancel = () => { cleanup(); reject(new Error('Unity Web 页面已关闭')) }
      this.startupCleanups.add(cancel)
      this.canvas.addEventListener('jtyf-art-startup-status', onReady)
    }), 'Unity Web 资源启动桥', 30000)
    if (this.closed) throw new Error('Unity Web 页面已关闭')
    const sessionId = api.getStatus().sessionId
    if (showStartupStatus) this.onStatus?.('准备 Unity Web 资源与业务')
    api.submit({ schemaVersion: 1, sessionId, descriptorBase64: bootstrap.art.descriptorBase64,
      descriptorSha256: bootstrap.art.descriptorSha256, releaseBaseUrl: bootstrap.art.releaseBaseUrl,
      policy: 'RequireTarget' }, { projectId: bootstrap.art.projectId, allowedOrigins: bootstrap.art.allowedOrigins })
    await withTimeout(new Promise<void>((resolve, reject) => {
      let businessSent = false
      const inspect = () => {
        const status = api.getStatus().status
        if (status === 'business-ready' && this.canvas.jtyfBusinessChannelTarget) { cleanup(); resolve() }
        else if (status.includes('failed') || status.includes('rejected') || status === 'session-closed') {
          // 业务启动失败是终止状态，保留原始状态码供诊断，并提示用户重建页面。
          const reason = status === 'business-failed-reload-required'
            ? `请检查网络和业务脚本包后刷新页面。（${status}）`
            : status
          cleanup()
          reject(new Error(`Unity Web 启动失败：${reason}`))
        } else {
          if (showStartupStatus) this.onStatus?.(`Unity Web 启动：${status}`)
          // 资源目标被接受后再提交业务配置，避免后续拒绝覆盖首个错误。桥接可能同步回调，先标记再发送。
          if (businessSent || status === 'waiting-context') return
          businessSent = true
          try {
            api.configureBusiness({ schemaVersion: 1, sessionId, projectId: bootstrap.art.projectId,
              projectName: bootstrap.business.projectName, apiBaseUrl: bootstrap.business.apiBaseUrl,
              userId: bootstrap.business.userId }, { allowedApiOrigins: bootstrap.business.allowedApiOrigins })
          } catch (error) { cleanup(); reject(error) }
        }
      }
      const cleanup = () => {
        this.canvas.removeEventListener('jtyf-art-startup-status', inspect)
        this.canvas.removeEventListener('jtyf-business-ready', inspect)
        this.startupCleanups.delete(cancel)
      }
      const cancel = () => { cleanup(); reject(new Error('Unity Web 页面已关闭')) }
      this.startupCleanups.add(cancel)
      this.canvas.addEventListener('jtyf-art-startup-status', inspect)
      this.canvas.addEventListener('jtyf-business-ready', inspect)
      inspect()
    }), 'Unity Web 业务启动', 90000)
    this.target = this.canvas.jtyfBusinessChannelTarget || ''
    if (!this.target) throw new Error('Unity Web 业务通道未就绪')
  }

  disconnect(): Promise<void> {
    // 初始化异常和弹窗关闭可能同时触发断开，统一使用同一个退出任务。
    if (!this.disconnectPromise) this.disconnectPromise = this.disconnectPlayer()
    return this.disconnectPromise
  }

  private async disconnectPlayer(): Promise<void> {
    this.closed = true
    this.connectPromise = null
    this.target = ''
    this.artDeployment = null
    this.modelCatalog = null
    for (const cleanup of this.startupCleanups) cleanup()
    this.startupCleanups.clear()
    window.removeEventListener('jtyf-message', this.onMessage as EventListener)
    for (const pending of this.pending.values()) { window.clearTimeout(pending.timer); pending.reject(new Error('Unity Web 会话已结束')) }
    this.pending.clear()
    this.subscribers.clear()
    this.canvas.jtyfArtStartup?.cancel()
    // 创建中的实例尚未写入 player，仍由本次断开统一回收，避免关闭后继续在后台渲染。
    const player = this.player ?? await this.loadingPlayer?.catch(() => null)
    this.player = null
    this.loadingPlayer = null
    const frameworkObjectUrl = this.frameworkObjectUrl
    this.frameworkObjectUrl = null
    try { if (player) await player.Quit() }
    finally {
      if (frameworkObjectUrl) URL.revokeObjectURL(frameworkObjectUrl)
      this.canvas.remove()
    }
  }

  private readonly onMessage = (event: UnityMessage) => {
    if (this.closed || event.detail?.canvas !== this.canvas || event.detail.target !== this.target) return
    let value: Record<string, unknown>
    try { value = JSON.parse(event.detail.message) as Record<string, unknown> } catch { return }
    const id = value.id === undefined || value.id === null ? '' : String(value.id)
    const pending = this.pending.get(id)
    if (pending) {
      this.pending.delete(id)
      window.clearTimeout(pending.timer)
      pending.resolve(decodeUnityRpcResponse(value, id))
      return
    }
    const method = String(value.method ?? '')
    if (!method.startsWith('editor.v1.')) return
    const params = asRecord(value.params)
    const envelope = asRecord(params.envelope ?? params)
    const message: UnityEventEnvelope<unknown> = {
      protocolVersion: Number(envelope.protocolVersion ?? 1), sessionId: String(envelope.sessionId ?? ''),
      sceneId: String(envelope.sceneId ?? ''), sceneGeneration: Number(envelope.sceneGeneration ?? 0),
      eventId: String(envelope.eventId ?? ''), type: method as UnityEditorEventType,
      payload: envelope.payload ?? params.payload ?? params,
    }
    this.subscribers.get(method)?.forEach((listener) => listener(message))
  }

  request<TRequest, TResponse>(method: UnityEditorMethod, envelope: UnityRequestEnvelope<TRequest>): Promise<UnityResponseEnvelope<TResponse>> {
    if (!this.player || !this.target || this.closed) return Promise.reject(new Error('Unity Web 业务通道未就绪'))
    const body = JSON.stringify({ jsonrpc: '2.0', method, params: { envelope }, id: envelope.requestId })
    return new Promise((resolve, reject) => {
      // 模型预览同样包含下载、解码和纹理上传，使用与草稿加载一致的超时时间。
      // 模型分批落地包含签名、资源下载与实例化，使用与整场景载入相同的等待预算。
      const timeoutMs = method === 'editor.v1.scene.loadDraft' || method === 'editor.v1.scene.applyStreamingDelta' ||
        method === 'editor.v1.model.preview' ? 120000 : 30000
      const timer = window.setTimeout(() => { this.pending.delete(envelope.requestId); reject(new Error(`Unity Web RPC 超时：${method}`)) }, timeoutMs)
      this.pending.set(envelope.requestId, { resolve: resolve as (value: UnityResponseEnvelope<unknown>) => void, reject, timer })
      try { this.player!.SendMessage(this.target, 'ReceiveMessage', body) }
      catch (error) { window.clearTimeout(timer); this.pending.delete(envelope.requestId); reject(error) }
    })
  }

  notify<TRequest>(method: UnityEditorMethod, envelope: UnityRequestEnvelope<TRequest>): void {
    if (!this.player || !this.target || this.closed) return
    this.player.SendMessage(this.target, 'ReceiveMessage', JSON.stringify({ jsonrpc: '2.0', method, params: { envelope } }))
  }

  subscribe<TPayload>(type: UnityEditorEventType, listener: (event: UnityEventEnvelope<TPayload>) => void): () => void {
    let group = this.subscribers.get(type)
    if (!group) { group = new Set(); this.subscribers.set(type, group) }
    group.add(listener as (event: UnityEventEnvelope<unknown>) => void)
    return () => group?.delete(listener as (event: UnityEventEnvelope<unknown>) => void)
  }
}
