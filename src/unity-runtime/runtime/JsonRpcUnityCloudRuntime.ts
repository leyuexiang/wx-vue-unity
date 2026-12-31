import { isPointRuntimeState, type PointRuntimeNotification, type PointStateSnapshot } from '@/scene-platform/core/pointRuntime'
import { mapPointRows, type LuaInputs, type PointDelivery, type PointSource } from '@/scene-platform/core/pointData'
import { validLightingProfile, validLightingRequirements, sameLightingRequirements } from '@/scene-core/model/lightingTemplate'
import { WeatherSyncQueue } from './WeatherSyncQueue'
import type { VegetationSystemDefinition } from '@/scene-platform/core/types'
import type { CameraPath, GeoCameraPathWaypoint } from '@/scene-platform'
import type { UnityCameraConfig, UnityCameraState } from '../protocol/types'
import type { RuntimeWeatherConfig, WeatherDescription, WeatherState } from '../protocol/weather'
import type { SceneDefinition, SceneObject } from '@/scene-core'
import type { PickWorldPoint, ScreenPoint } from '@/scene-platform'
import type { UnityTransport } from '@/unity-runtime/connection/UnityTransport'
import {
  UNITY_EDITOR_CLIENT,
  UNITY_EDITOR_PROTOCOL_VERSION,
  type UnityGizmoMode,
  type UnityRuntimeCapabilities,
  type UnityInteractionActionDto,
  type UnitySessionInitializePayload,
  type UnitySessionInitializeResponse,
  type UnitySceneSnapshotDto,
  type UnityPublicationStreamingDelta,
  type UnityPublicationStreamingReceipt,
  type UnityModelPreviewAction,
  type UnityFirstPersonAction,
  type UnityThreeMapAction,
} from '@/unity-runtime/protocol/types'
import type { UnityCloudRuntime, UnityRuntimeEventMap } from './UnityCloudRuntime'
import { authContext } from '@/auth/authContext'
import { normalizeAccessToken } from '@/auth/accessToken'

const randomId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`

export type UnityCameraAction =
  | { action: 'get' }
  | { action: 'apply'; config: UnityCameraConfig }
  | { action: 'play'; path: CameraPath }
  | { action: 'stop'; rewind?: boolean }
  | { action: 'visit'; waypoint: GeoCameraPathWaypoint }

/** 实例描述和租约仅归当前连接持有，不能进入 SceneStore。 */
interface ComponentDescription extends LuaInputs {
  instanceId: string
  componentId: string
  name: string
  lease: string
}

interface PendingScene {
  sceneId: string
  sceneGeneration: number
  candidates?: UnityRuntimeEventMap['streamingCandidates']
  loaded?: UnityRuntimeEventMap['sceneLoaded']
}

export class JsonRpcUnityCloudRuntime implements UnityCloudRuntime {
  /** 只使用当次握手结果，禁止按浏览器环境猜测远端构建平台。 */
  platform?: UnitySessionInitializeResponse['platform']
  /** 预览加载允许被后续清空或新模型取消，沿用当前场景的会话及代次校验。 */
  async controlModelPreview(action: UnityModelPreviewAction): Promise<void> {
    if (!this.capabilities?.features['model.preview']) throw new Error('当前网页播放器需要更新后才能预览模型')
    const response = await this.send<UnityModelPreviewAction, unknown>('editor.v1.model.preview', action)
    this.assertSuccess(response)
  }

  async controlVegetation(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.schedule(async () => {
      if (!this.capabilities?.features['vegetation.instanced']) throw new Error('当前播放器需要更新后才能使用原生植被')
      const response = await this.send<Record<string, unknown>, Record<string, unknown>>('editor.v1.vegetation.control', payload)
      this.assertSuccess(response)
      return response.payload ?? {}
    })
  }
  capabilities: UnityRuntimeCapabilities | null = null
  weatherDescription: WeatherDescription | null = null
  private lifecycle: Promise<unknown> = Promise.resolve()
  readonly weather = new WeatherSyncQueue((config, weatherRevision) => this.schedule(async () => {
    if (!this.capabilities?.features['weather.enviro3']) throw new Error('当前播放器缺少 Enviro 天气能力')
    const response = await this.send<{ config: RuntimeWeatherConfig | null; weatherRevision: number; reason: string }, WeatherState>(
      'editor.v1.weather.apply', { config, weatherRevision, reason: 'edit' })
    this.assertSuccess(response)
    if (response.payload?.acceptedRevision !== weatherRevision || response.payload.weatherRevision !== weatherRevision) throw new Error('天气回执版本与当前请求不一致')
    return response.payload!
  }))
  private schedule<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.lifecycle.then(operation)
    this.lifecycle = task.catch(() => undefined)
    return task
  }
  controlCamera(action: UnityCameraAction): Promise<UnityCameraState> {
    const operation = async () => {
      if (!this.capabilities?.features['camera.control']) throw new Error('当前 Unity 播放器需要更新后才能操控相机')
      const response = await this.send<UnityCameraAction, UnityCameraState>('editor.v1.camera.control', action)
      this.assertSuccess(response)
      if (!response.payload) throw new Error('Unity 未返回相机状态')
      return response.payload
    }
    // Reads wait for queued writes. A stalled camera sample must never delay the next edit or scene load.
    return action.action === 'get' ? this.lifecycle.then(operation) : this.schedule(operation)
  }

  controlFirstPerson(action: UnityFirstPersonAction): Promise<void> {
    return this.schedule(async () => {
      if (this.capabilities?.features['firstPerson.control'] !== true) throw new Error('当前播放器需要更新后才能进入第一人称')
      this.assertSuccess(await this.send<UnityFirstPersonAction, { active: boolean }>('editor.v1.firstPerson.control', action))
    })
  }

  /** 地图接管和草稿装载共用同一业务队列，旧代次不能回写当前画面。 */
  controlThreeMap(action: UnityThreeMapAction): Promise<void> {
    return this.schedule(async () => {
      if (this.capabilities?.features['threeMap.control'] !== true) throw new Error('请更新播放器以使用中国3D地图')
      this.assertSuccess(await this.send<UnityThreeMapAction, unknown>('editor.v1.threeMap.control', action))
    })
  }
  /** 等待播放器处理已送达的鼠标输入及其提交事件。只确认时序，不读取或替换三维对象。 */
  flushTransformCommits(): Promise<void> {
    if (this.capabilities?.features['transform.flush'] !== true) return Promise.resolve()
    return this.schedule(async () => {
      const inputMarker = this.transport.sendTransformInputMarker?.()
      const response = await this.send<{ inputMarker?: number }, unknown>(
        'editor.v1.transform.flush', inputMarker === undefined ? {} : { inputMarker },
      )
      this.assertSuccess(response)
    })
  }
  async describeWeather(): Promise<WeatherDescription | null> {
    if (!this.capabilities?.features['weather.enviro3']) return null
    return this.schedule(async () => {
      const response = await this.send<Record<string, never>, WeatherDescription>('editor.v1.weather.describe', {})
      this.assertSuccess(response); this.weatherDescription = response.payload!; return this.weatherDescription
    })
  }
  async getWeatherState(): Promise<WeatherState | null> {
    if (!this.capabilities?.features['weather.enviro3']) return null
    return this.schedule(async () => {
      const response = await this.send<Record<string, never>, WeatherState>('editor.v1.weather.getState', {})
      this.assertSuccess(response); this.weather.acceptEvent(response.payload!); return response.payload!
    })
  }

  private sceneId = ''
  private readonly components = new Map<string, {
    description: ComponentDescription
    overrides: Record<string, unknown>
    acceptedRows?: PointSource
    sequence?: number
    stateSequence?: number
    state?: PointStateSnapshot
  }>()
  private sceneGeneration = 0
  private latestGeneration = 0
  private pendingScene?: PendingScene
  private sequence = 0
  private weatherRetryEnvelope: ReturnType<JsonRpcUnityCloudRuntime['envelope']> | null = null
  private readonly sessionId = randomId()
  private readonly listeners = new Map<keyof UnityRuntimeEventMap, Set<(payload: never) => void>>()
  private unsubscribeEvents: Array<() => void> = []

  constructor(private readonly transport: UnityTransport,
    private readonly publicationResources?: UnitySessionInitializePayload['publicationResources']) {}

  async connect(): Promise<void> {
    await this.transport.connect()
    this.bindEvents()
    try {
      const response = await this.send<UnitySessionInitializePayload, UnitySessionInitializeResponse>(
        'editor.v1.session.initialize',
        {
          client: UNITY_EDITOR_CLIENT,
          supportedProtocolVersions: [UNITY_EDITOR_PROTOCOL_VERSION],
          ...(this.publicationResources ? { publicationResources: this.publicationResources } : this.resourceAuth()),
        },
      )
      if (!response.success || !response.payload) throw new Error(response.error?.message ?? 'Unity 能力协商失败')
      if (response.payload.protocolVersion !== UNITY_EDITOR_PROTOCOL_VERSION) {
        throw new Error(`Unity 协议版本不兼容：${response.payload.protocolVersion}`)
      }
      // 旧播放器会忽略新增字段，必须在加载任何模型前确认支持固定发布资源。
      if (this.publicationResources && !response.payload.capabilities.features['scene.publicationResources']) {
        throw new Error('当前 Unity 播放器不支持固定发布模型，请更新播放器')
      }
      this.capabilities = response.payload.capabilities
      this.platform = response.payload.platform
      const transportWithSnapshot = this.transport as UnityTransport & { markRuntimeReady?: () => void }
      transportWithSnapshot.markRuntimeReady?.()
    } catch (error) {
      this.components.clear()
      this.unsubscribeEvents.splice(0).forEach((unsubscribe) => unsubscribe())
      this.capabilities = null
      try {
        await this.transport.disconnect()
      } catch {
        // 保留能力协商的原始错误，断开失败由 Transport 自身记录。
      }
      throw error
    }
  }

  /** 将当前登录态传给 Unity，避免资源请求退回匿名或旧的固定地址。 */
  private resourceAuth(): Pick<UnitySessionInitializePayload, 'resourceAuth'> {
    const context = authContext.get()
    const apiOrigin = String(import.meta.env.VITE_UNITY_RESOURCE_API_ORIGIN || '').trim()
    const downloads = String(import.meta.env.VITE_UNITY_RESOURCE_DOWNLOAD_ORIGINS || '').trim()
    if (!apiOrigin && !downloads) return {}
    if (!context || !authContext.hasValidContext()) throw new Error('资源服务需要有效登录身份')
    const tenantId = context.tenantId
    const accessToken = normalizeAccessToken(context.accessToken)
    if (!tenantId || !/^[1-9]\d{0,18}$/.test(tenantId) || !accessToken || /\s/.test(accessToken)) throw new Error('资源认证缺少有效租户或令牌')
    // 资源客户端只接受HTTPS根来源，业务/api路径和存储/amm路径不能作为资源服务地址。
    const origin = (value: string) => {
      const url = new URL(value)
      if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) throw new Error('资源服务必须配置HTTPS根来源')
      return url.origin
    }
    const downloadOrigins = [...new Set(downloads.split(',').map(value => value.trim()).filter(Boolean).map(origin))]
    if (!downloadOrigins.length) throw new Error('缺少资源下载来源')
    return { resourceAuth: {
      apiBaseUrl: origin(apiOrigin),
      tenantId,
      accessToken,
      downloadOrigins,
    } }
  }

  async disconnect(options: { keepTransport?: boolean } = {}): Promise<void> {
    this.weather.dispose()
    await this.lifecycle
    if (this.sceneId) { try { await this.clearScene() } catch { /* Transport may already be closed. */ } }
    this.components.clear()
    this.unsubscribeEvents.splice(0).forEach((unsubscribe) => unsubscribe())
    this.capabilities = null
    this.platform = undefined
    if (!options.keepTransport) await this.transport.disconnect()
  }

  async loadScene(scene: SceneDefinition, options?: { publicationStreaming?: true; preserveComponentRows?: boolean }): Promise<void> {
    this.weather.suspend()
    const queuedRevision = this.weather.currentRevision
    return this.schedule(async () => {
      this.weather.suspend()
      try { await this.loadSceneCore(scene, queuedRevision, options) }
      finally { if (this.sceneId && this.capabilities?.features['weather.enviro3']) this.weather.resume() }
    })
  }
  private async loadSceneCore(scene: SceneDefinition, queuedRevision: number, options?: { publicationStreaming?: true; preserveComponentRows?: boolean }): Promise<void> {
    // 必须在切换场景代次、天气和发送草稿之前校验，避免旧端忽略光照后显示错误画面。
    const lighting = scene.lightingTemplate
    if (lighting) {
      const platform = this.platform
      if (!platform || platform !== lighting.platform) {
        throw new Error(`光照模板要求平台 ${lighting.platform}，播放器返回 ${platform || '未知平台'}，已停止加载`)
      }
      const capability = this.capabilities?.lighting
      if (capability?.pluginVersion !== 1) {
        throw new Error(`${platform} 播放器光照插件版本不兼容（${capability?.pluginVersion ?? '未提供'}），需要版本 1，请更新播放器`)
      }
      if (!Array.isArray(capability.lightmapsModes) || !capability.lightmapsModes.includes(lighting.lightmapsMode)) {
        throw new Error(`${platform} 播放器不支持光照模式 ${lighting.lightmapsMode}`)
      }
      if (!validLightingRequirements(lighting)) throw new Error('光照模式与能力组合无效')
      const missing = lighting.requiredCapabilities.find(key =>
        !Array.isArray(capability.supportedCapabilities) || !capability.supportedCapabilities.includes(key))
      if (missing) throw new Error(`${platform} 播放器缺少光照能力 ${missing}，请更新播放器`)
      const profiles = capability.supportedProfiles
      const geo = scene.type === 'gis'
      const supported = profiles === undefined
        ? !geo && lighting.requiredCapabilities.length === 1
        : Array.isArray(profiles) && profiles.some(profile =>
          validLightingProfile(profile) && sameLightingRequirements(profile, lighting) &&
          (geo ? !!lighting.geoAnchor && lighting.headingDegrees !== undefined &&
            profile.geoHeadingDegrees.includes(lighting.headingDegrees) : profile.local))
      if (!supported) {
        const scope = geo ? `地理光照朝向 ${lighting.headingDegrees ?? '未知'}°` : '本地光照'
        throw new Error(`${platform} 播放器未验证${scope}与能力组合 ${lighting.requiredCapabilities.join('、')}，已停止加载，请更新播放器`)
      }
    }
    if (this.capabilities?.features['scene.loadDraft'] === false) throw new Error('当前 Unity 播放器尚未支持网页场景对象加载，请更新播放器')
    if (this.capabilities && !this.capabilities.sceneTypes.includes(scene.type)) {
      throw new Error(`当前 Unity 播放器不支持 ${scene.type} 场景，请更新对应端的播放器`)
    }
    // 组件需要已提交的场景代次，不能混入模型快照或先于 loadDraft 创建。
    const components = scene.objects.filter(object => object.objectType === 'component')
    for (const component of components) this.checkComponent(component)
    const changedScene = this.sceneId !== scene.id
    const proposed = this.weather.prepare((scene.settings.weather as RuntimeWeatherConfig | null) ?? null,
      changedScene, queuedRevision)
    const { weather, weatherRevision } = proposed
    // Unity 只接收三维投影；二维组件和业务设置继续由 Web 保存，减少通道负载。
    const snapshot: UnitySceneSnapshotDto = {
      sceneId: scene.id,
      revisionNo: scene.revisionNo,
      sceneType: scene.type,
      objects: components.length ? scene.objects.filter(object => object.objectType !== 'component') : scene.objects,
      resources: scene.resources,
      ...(scene.lightingTemplate ? { lightingTemplate: scene.lightingTemplate } : {}),
      ...(options?.publicationStreaming ? { publicationStreaming: true } : {}),
      ...(this.capabilities?.features['vegetation.instanced']
        ? { vegetation: (scene.settings.vegetation as VegetationSystemDefinition | null) ?? null } : {}),
      ...(this.capabilities?.features['weather.enviro3'] ? { environment: { weather, weatherRevision } } : {}),
      ...(scene.geospatial ? { geospatial: scene.geospatial } : {}),
      ...(scene.streaming ? { streaming: scene.streaming } : {}),
      ...(scene.camera && this.capabilities?.features['camera.control'] ? { camera: scene.camera } : {}),
    }
    // 只提交得到播放器确认的身份。失败的代次也已消费，下一次请求不能复用。
    const candidate: PendingScene = { sceneId: scene.id, sceneGeneration: ++this.latestGeneration }
    this.pendingScene = candidate
    try {
      const response = await this.send<UnitySceneSnapshotDto, { weatherState?: WeatherState; streamingCandidates?: string[] }>(
        'editor.v1.scene.loadDraft', snapshot, candidate,
      )
      this.assertSuccess(response)
      // 仅同一次编辑会话内部的整场重投影复用已确认集合，手动重开场景必须重新取数。
      const replay = new Map<string, PointSource>()
      if (!changedScene && options?.preserveComponentRows) {
        for (const [id, component] of this.components)
          if (component.acceptedRows?.length) replay.set(id, component.acceptedRows)
      }
      this.sceneId = candidate.sceneId
      this.sceneGeneration = candidate.sceneGeneration
      this.components.clear()
      this.weatherRetryEnvelope = null
      // 同一场景重投影也会在 Unity 释放旧根。失败时清除本轮已挂载实例，交给场景事务恢复。
      try {
        for (const component of components) {
          await this.createComponentCore(component)
          const rows = replay.get(component.instanceId)
          if (rows && component.component?.componentId === 'point') await this.sendPointRows(component.instanceId, rows)
        }
      } catch (error) {
        await this.clearSceneCore().catch(() => this.components.clear())
        throw error
      }
      proposed.commit()
      if (this.capabilities?.features['weather.enviro3'] && response.payload?.weatherState?.acceptedRevision === weatherRevision)
        this.weather.acknowledge(weatherRevision, response.payload.weatherState)
      if (candidate.loaded) this.emit('sceneLoaded', candidate.loaded)
      if (options?.publicationStreaming) {
        const ids = candidate.candidates?.instanceIds ?? response.payload?.streamingCandidates
        if (Array.isArray(ids)) this.emit('streamingCandidates', { instanceIds: ids })
      }
    } finally {
      this.pendingScene = undefined
    }
  }

  /** 仅在当前只读发布代次提交模型授权增量，以播放器实际挂载回执为准。 */
  async applyPublicationStreamingDelta(delta: UnityPublicationStreamingDelta): Promise<UnityPublicationStreamingReceipt> {
    const response = await this.send<UnityPublicationStreamingDelta, UnityPublicationStreamingReceipt>(
      'editor.v1.scene.applyStreamingDelta', delta,
    )
    this.assertSuccess(response)
    const receipt = response.payload
    if (!Array.isArray(receipt?.mountedInstanceIds) || !Array.isArray(receipt?.unmountedInstanceIds) ||
      (receipt.shownInstanceIds !== undefined && !Array.isArray(receipt.shownInstanceIds)) ||
      (receipt.hiddenInstanceIds !== undefined && !Array.isArray(receipt.hiddenInstanceIds))) {
      throw new Error('Unity 发布区块缺少实际挂载回执')
    }
    return receipt
  }

  /** 将画布逻辑像素归一化后交给 Unity 相机射线，读取 GIS 拖放点的地理落点。 */
  async pickWorldPosition(point: ScreenPoint, viewportSize: { width: number; height: number }): Promise<PickWorldPoint | null> {
    if (this.capabilities?.features['scene.pickWorldPosition'] !== true) return null
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return null
    const x = point.x / viewportSize.width
    const y = point.y / viewportSize.height
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null

    const response = await this.send<{ x: number; y: number }, PickWorldPoint>(
      'editor.v1.scene.pickWorldPosition', { x, y },
    )
    this.assertSuccess(response)
    return response.payload?.kind === 'geo' ? response.payload : null
  }

  async clearScene(): Promise<void> {
    this.weather.suspend()
    return this.schedule(() => this.clearSceneCore())
  }
  private async clearSceneCore(): Promise<void> {
    this.weather.suspend()
    const candidate = { sceneId: this.sceneId, sceneGeneration: ++this.latestGeneration }
    this.pendingScene = candidate
    try {
      const response = await this.send<Record<string, never>, unknown>('editor.v1.scene.clear', {}, candidate)
      this.assertSuccess(response)
      this.sceneGeneration = candidate.sceneGeneration
      this.components.clear()
      this.weatherRetryEnvelope = null
      this.weather.reset()
    } catch (error) {
      if (this.capabilities?.features['weather.enviro3']) this.weather.resume()
      throw error
    } finally {
      this.pendingScene = undefined
    }
  }

  /** 面板只读查询，重建后旧描述与租约一起失效。 */
  getComponentDescription(id: string) {
    const cached = this.components.get(id)
    return cached && structuredClone(cached.description)
  }

  getComponentState(id: string): PointStateSnapshot | undefined {
    const state = this.components.get(id)?.state
    return state && structuredClone(state)
  }

  /** 查询等待已有写入，但不占用写队列；迟到查询不得覆盖较新的状态通知。 */
  async queryComponentState(id: string): Promise<PointStateSnapshot | undefined> {
    const current = this.components.get(id)
    const generation = this.sceneGeneration
    if (!this.capabilities?.features['component.events']) throw new Error('当前播放器或脚本包尚未支持组件状态和事件，请更新后重试')
    await this.lifecycle
    if (!current || current !== this.components.get(id) || generation !== this.sceneGeneration) return
    const value = await this.componentRequest<PointRuntimeNotification>({ action: 'status', instanceId: id, lease: current.description.lease })
    if (current !== this.components.get(id)) return
    // 查询回执也必须属于请求的实例和租约，不能把另一组件的状态写入缓存。
    if (value?.eventType === 'state.changed' && value.instanceId === id && value.lease === current.description.lease)
      this.acceptComponentNotification(value, true)
    if (!current.state) throw new Error('播放器未返回有效的点位状态')
    return this.getComponentState(id)
  }

  private acceptComponentNotification(value: PointRuntimeNotification, query = false): void {
    if (!value || value.componentId !== 'point' || !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
        !Number.isFinite(value.updatedAt) || !value.data || typeof value.data !== 'object' || Array.isArray(value.data)) return
    const current = this.components.get(value.instanceId)
    if (!current || current.description.componentId !== value.componentId || current.description.lease !== value.lease) return
    if (!['state.changed', 'click', 'alarmEntered', 'alarmCleared', 'error'].includes(value.eventType)) return
    if (value.sequence <= (query ? current.stateSequence ?? 0 : current.sequence ?? 0)) return
    if (value.eventType === 'state.changed') {
      if (!isPointRuntimeState(value.data) || value.sequence <= (current.stateSequence ?? 0)) return
      current.stateSequence = value.sequence
      current.state = { data: structuredClone(value.data), updatedAt: value.updatedAt }
    }
    current.sequence = Math.max(current.sequence ?? 0, value.sequence)
    this.emit('componentEvent', structuredClone(value))
  }

  private checkComponent(object: SceneObject) {
    const features = this.capabilities?.features
    if (!features?.['component.control'] || !features['component.root'])
      throw new Error('当前 Unity 播放器或 Lua 包不支持业务组件根节点')
    if (!object.component || !/^[a-zA-Z0-9_-]{1,128}$/.test(object.instanceId) || object.parentInstanceId)
      throw new Error('组件需要有效的独立场景根节点和实例编号')
    return object.component
  }

  private componentRoot(object: SceneObject) {
    return { name: object.name, transform: object.transform, visible: object.visible, locked: object.locked,
      pickable: object.properties.pickable !== false }
  }

  private async componentRequest<T = unknown>(payload: Record<string, unknown>) {
    const response = await this.send<typeof payload, T>('editor.v1.component.control', payload)
    if (!response.success) throw new Error(`${response.error?.code ?? 'COMPONENT_UNAVAILABLE'} · ${response.error?.message ?? '组件操作失败'}`)
    return response.payload
  }

  private async createComponentCore(object: SceneObject) {
    const { componentId, properties, resourceIds } = this.checkComponent(object)
    const instanceId = object.instanceId
    const description = await this.componentRequest<ComponentDescription>({ action: 'create', componentId, instanceId,
      properties, resourceIds, root: this.componentRoot(object) })
    if (!description?.lease || description.instanceId !== instanceId || description.componentId !== componentId ||
        !Array.isArray(description.properties) || !Array.isArray(description.dataInputs) || !Array.isArray(description.boundResources)) {
      if (description?.lease && description.instanceId === instanceId)
        await this.componentRequest({ action: 'remove', instanceId, lease: description.lease })
      throw new Error('Unity 返回的业务组件描述不完整')
    }
    this.components.set(instanceId, { description, overrides: { ...properties } })
  }

  private async sendPointRows(instanceId: string, rows: PointSource) {
    const current = this.components.get(instanceId)
    if (current?.description.componentId !== 'point') throw new Error('COMPONENT_NOT_FOUND · 点位图层不存在')
    await this.componentRequest({ action: 'apply', instanceId, lease: current.description.lease, inputId: 'points', rows })
    // 只有播放器确认整批成功后，才覆盖最近一次成功快照。
    current.acceptedRows = rows
  }

  async applyPointRows(instanceId: string, delivery: PointDelivery) {
    const current = this.components.get(instanceId)
    const input = current?.description.dataInputs.find(item => item.id === 'points')
    if (!input) throw new Error('COMPONENT_NOT_FOUND · 当前实例没有点位集合声明')
    const rows = mapPointRows(input, delivery)
    await this.componentOperation(async () => {
      if (current !== this.components.get(instanceId)) throw new Error('COMPONENT_EXPIRED · 点位图层已重建')
      if (delivery.isCurrent?.() !== false) await this.sendPointRows(instanceId, rows)
    })
  }

  /** 在入队时固定代次，迟到的操作不能借用重载后的同名实例。 */
  private componentOperation(operation: () => Promise<void>) {
    const generation = this.sceneGeneration
    return this.schedule(async () => {
      if (!this.sceneId || this.sceneGeneration !== generation) throw new Error('SCENE_GENERATION_MISMATCH · 组件所在场景已切换')
      await operation()
    })
  }

  async createObject(object: SceneObject): Promise<void> {
    if (object.objectType === 'component') return this.componentOperation(() => this.createComponentCore(object))
    const response = await this.send<SceneObject, unknown>('editor.v1.object.create', object)
    this.assertSuccess(response)
  }

  async updateObject(object: SceneObject, options?: { runtimeOnly?: boolean }): Promise<void> {
    if (object.objectType === 'component') {
      const instanceId = object.instanceId
      const current = this.components.get(instanceId)
      const config = this.checkComponent(object)
      return this.componentOperation(async () => {
        if (!current || current.description.componentId !== config.componentId || current !== this.components.get(instanceId))
          throw new Error('COMPONENT_EXPIRED · 组件实例已失效')
        // 只比较用户覆盖值。根节点变换不能覆盖 Lua 注入的场景编号或触发资源重绑。
        const { description, overrides } = current
        const changed: Record<string, unknown> = Object.create(null)
        for (const [key, value] of Object.entries(config.properties))
          if (value !== overrides[key]) changed[key] = value
        for (const field of description.properties) {
          const key = String(field.id)
          if (Object.prototype.hasOwnProperty.call(overrides, key) && !Object.prototype.hasOwnProperty.call(config.properties, key))
            changed[key] = field.default
        }
        const resourcesChanged = description.boundResources.length !== config.resourceIds.length ||
          config.resourceIds.some((id, index) => id !== description.boundResources[index])
        await this.componentRequest({ action: 'configure', instanceId, lease: description.lease,
          root: this.componentRoot(object), properties: changed,
          ...(resourcesChanged ? { resourceIds: config.resourceIds } : {}) })
        if (Object.keys(changed).length) {
          current.overrides = { ...config.properties }
          for (const field of description.properties)
            if (String(field.id) in changed) field.value = changed[String(field.id)] as typeof field.value
        }
        if (resourcesChanged) description.boundResources = [...config.resourceIds]
      })
    }
    // 可选标记兼容旧运行时，未设置时保持原编辑报文。
    const payload = options?.runtimeOnly ? { ...object, runtimeOnly: true } : object
    const response = await this.send<typeof payload, unknown>('editor.v1.object.update', payload)
    this.assertSuccess(response)
  }

  async deleteComponent(instanceId: string): Promise<void> {
    const current = this.components.get(instanceId)
    return this.componentOperation(async () => {
      if (!current || this.components.get(instanceId) !== current) throw new Error('COMPONENT_EXPIRED · 待删除组件已失效')
      await this.componentRequest({ action: 'remove', instanceId, lease: current.description.lease })
      this.components.delete(instanceId)
    })
  }

  async deleteObject(instanceId: string): Promise<void> {
    const response = await this.send<{ instanceId: string }, unknown>('editor.v1.object.delete', { instanceId })
    this.assertSuccess(response)
  }

  setSelection(instanceId: string | null): void {
    this.transport.notify('editor.v1.selection.set', this.envelope({ instanceId }))
  }

  async setGizmoMode(mode: UnityGizmoMode): Promise<void> {
    if (mode === 'select') return
    if (this.capabilities?.features['gizmo.mode.set'] === false) throw new Error('Unity 尚未接入 Gizmo 编辑协议')
    if (this.capabilities && !this.capabilities.gizmoModes.includes(mode)) {
      throw new Error(`Unity 不支持 Gizmo 模式：${mode}`)
    }
    const response = await this.send<{ mode: UnityGizmoMode }, unknown>('editor.v1.gizmo.mode.set', { mode })
    this.assertSuccess(response)
  }

  async setMode(mode: 'edit' | 'preview'): Promise<void> {
    if (this.capabilities?.features['runtime.mode.set'] === false) {
      throw new Error('当前 Unity 播放器尚未支持编辑与预览模式切换')
    }
    const response = await this.send<{ mode: 'edit' | 'preview' }, unknown>('editor.v1.runtime.mode.set', { mode })
    this.assertSuccess(response)
  }

  /** 交互动作使用请求确认，避免事件动作未到达引擎就开始执行下一步。 */
  async executeInteractionAction(action: UnityInteractionActionDto): Promise<void> {
    if (this.capabilities?.features['interaction.action'] !== true) {
      throw new Error('当前 Unity 播放器尚未支持三维交互动作')
    }
    const response = await this.send<UnityInteractionActionDto, unknown>(
      'editor.v1.interaction.action',
      action,
    )
    this.assertSuccess(response)
  }

  on<TKey extends keyof UnityRuntimeEventMap>(
    type: TKey,
    listener: (payload: UnityRuntimeEventMap[TKey]) => void,
  ): () => void {
    let group = this.listeners.get(type)
    if (!group) {
      group = new Set()
      this.listeners.set(type, group)
    }
    group.add(listener as (payload: never) => void)
    return () => group?.delete(listener as (payload: never) => void)
  }

  private emit<TKey extends keyof UnityRuntimeEventMap>(type: TKey, payload: UnityRuntimeEventMap[TKey]): void {
    this.listeners.get(type)?.forEach((listener) => listener(payload as never))
  }

  private bindEvents(): void {
    if (this.unsubscribeEvents.length) return
    this.unsubscribeEvents.push(
      this.transport.subscribe<PointRuntimeNotification>('editor.v1.component.event', event => {
        if (this.acceptEvent(event)) this.acceptComponentNotification(event.payload)
      }),
      this.transport.subscribe<WeatherState>('editor.v1.weather.state.changed', (event) => {
        if (this.acceptEvent(event)) this.weather.acceptEvent(event.payload)
      }),
      this.transport.subscribe<{ instanceId: string | null }>('editor.v1.selection.changed', (event) => {
        if (this.acceptEvent(event)) this.emit('selectionChanged', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['objectInteraction']>('editor.v1.object.interaction', (event) => {
        if (this.acceptEvent(event)) this.emit('objectInteraction', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['transformPreview']>('editor.v1.transform.preview', (event) => {
        if (this.acceptEvent(event)) this.emit('transformPreview', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['transformCommitted']>('editor.v1.transform.committed', (event) => {
        if (this.acceptEvent(event)) this.emit('transformCommitted', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['sceneProgress']>('editor.v1.scene.progress', (event) => {
        if (this.acceptEvent(event) || (this.pendingScene && this.acceptEvent(event, this.pendingScene)))
          this.emit('sceneProgress', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['sceneLoaded']>('editor.v1.scene.loaded', (event) => {
        if (this.pendingScene && this.acceptEvent(event, this.pendingScene)) this.pendingScene.loaded = event.payload
        else if (this.acceptEvent(event)) this.emit('sceneLoaded', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['streamingCandidates']>('editor.v1.scene.streamingCandidates', (event) => {
        if (!Array.isArray(event.payload?.instanceIds)) return
        if (this.pendingScene && this.acceptEvent(event, this.pendingScene)) this.pendingScene.candidates = event.payload
        else if (this.acceptEvent(event)) this.emit('streamingCandidates', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['sceneFailed']>('editor.v1.scene.failed', (event) => {
        if (this.acceptEvent(event) || (this.pendingScene && this.acceptEvent(event, this.pendingScene)))
          this.emit('sceneFailed', event.payload)
      }),
      this.transport.subscribe<UnityRuntimeEventMap['runtimeError']>('editor.v1.runtime.error', (event) => {
        if (this.acceptEvent(event) || (this.pendingScene && this.acceptEvent(event, this.pendingScene)))
          this.emit('runtimeError', event.payload)
      }),
    )
  }

  private acceptEvent(event: { protocolVersion: number; sessionId: string; sceneId: string; sceneGeneration: number },
    scene?: { sceneId: string; sceneGeneration: number }): boolean {
    return event.protocolVersion === UNITY_EDITOR_PROTOCOL_VERSION &&
      event.sessionId === this.sessionId &&
      event.sceneId === (scene?.sceneId ?? this.sceneId) &&
      event.sceneGeneration === (scene?.sceneGeneration ?? this.sceneGeneration)
  }

  private envelope<T>(payload: T, scene?: { sceneId: string; sceneGeneration: number }) {
    return {
      protocolVersion: UNITY_EDITOR_PROTOCOL_VERSION,
      sessionId: this.sessionId,
      sceneId: scene?.sceneId ?? this.sceneId,
      sceneGeneration: scene?.sceneGeneration ?? this.sceneGeneration,
      requestId: randomId(),
      clientSequence: ++this.sequence,
      payload,
    }
  }

  private async send<TRequest, TResponse>(
    method: Parameters<UnityTransport['request']>[0],
    payload: TRequest,
    candidate?: { sceneId: string; sceneGeneration: number },
  ) {
    const isWeather = method === 'editor.v1.weather.apply'
    const retry = this.weatherRetryEnvelope
    const envelope = isWeather && retry && this.acceptEvent(retry) && JSON.stringify(retry.payload) === JSON.stringify(payload)
      ? retry as ReturnType<typeof this.envelope<TRequest>> : this.envelope(payload, candidate)
    if (isWeather) this.weatherRetryEnvelope = envelope
    const response = await this.transport.request<TRequest, TResponse>(method, envelope)
    if (isWeather && this.weatherRetryEnvelope === envelope) this.weatherRetryEnvelope = null
    if (method !== 'editor.v1.session.initialize' && (candidate && this.pendingScene !== candidate || !this.acceptEvent(envelope, candidate)))
      throw new Error('Unity 响应已属于过期场景')
    if (response.protocolVersion !== UNITY_EDITOR_PROTOCOL_VERSION) {
      throw new Error(`Unity 响应协议版本不兼容：${response.protocolVersion}`)
    }
    if (response.requestId !== envelope.requestId) {
      throw new Error('Unity 响应 requestId 与请求不匹配')
    }
    return response
  }

  private assertSuccess(response: { success: boolean; error?: { message: string } }): void {
    if (!response.success) throw new Error(response.error?.message ?? 'Unity 命令执行失败')
  }
}
