import type { PointRuntimeNotification } from '@/scene-platform/core/pointRuntime'
import { getRuntimeEnviroWeatherConfig } from '@/integrations/scene/editorSceneWeatherAdapter'
import { getEditorGisBaseLayer, getEditorGisImageryCameraTarget } from '@/integrations/scene/editorSceneGisAdapter'
import { findFirstPersonStart } from '@/integrations/scene/sceneFirstPersonAction'
import type { FrameTarget, PickWorldPoint, SceneDefinition, SceneLayer, SceneObject, SceneSettings, ScreenPoint, ViewportHost } from '@/scene-platform'
import { createUpdateObjectTransformCommand } from '@/scene-platform'
import { BaseSceneRuntime } from '@/scene-platform/runtime/baseSceneRuntime'
import type { UnityTransport } from '../connection/UnityTransport'
import { LegacyUnityTransport, type LegacySessionConfig } from '../connection/LegacyUnityTransport'
import { waitForCloudRuntimeReady } from '../connection/waitForCloudRuntimeReady'
import { waitForCloudVideoFrame } from '../connection/waitForCloudVideoFrame'
import { WebUnityTransport } from '../connection/WebUnityTransport'
import { JsonRpcUnityCloudRuntime, type UnityCameraAction } from './JsonRpcUnityCloudRuntime'
import {
  fromUnityTransform,
  getUnityDeferredRenderWarnings,
  getUnityModelAssetId,
  isUnityDeferredObject,
  projectObjectForUnity,
  projectSceneForUnity,
  projectSceneForUnityLoadedInstances,
} from './projectSceneForUnity'
import type { UnityRenderMode } from '../renderMode'
import type { SceneObjectInteractionEvent } from '@/scene-platform/runtime/sceneRuntime'
import type {
  ObjectInteractionHighlightOptions,
  ObjectInteractionMoveCameraOptions,
  ObjectInteractionSwitchViewOptions,
} from '@/scene-platform/runtime/sceneRuntime'
import type { UnityCameraConfig, UnityFirstPersonAction, UnityInteractionActionDto, UnitySessionInitializePayload } from '../protocol/types'
import { getUnityCameraConfig } from './editorCameraConfig'
import type { VegetationSystemDefinition } from '@/scene-platform/core/types'
import { checkVegetationTilesForUnity, hasUnresolvedVegetationAssets } from './vegetationTilesPreflight'
import { pickLocalGroundPosition } from './pickLocalGroundPosition'
import { isThreeMapObject, projectThreeMapForUnity } from './projectThreeMapForUnity'
import { getDataConfigRequests, syncDataConfigRequestMirror, type ComponentDataConfig } from '@/types/data-config'
import { requestInputSignature } from '@/integrations/scene/widgetRuntime/requestInputSignature'

type VegetationSurfacePoint = [longitude: number, latitude: number, height: number]
type ViewportPoint = [x: number, y: number]

export interface UnityEditorSceneRuntimeOptions {
  mode: UnityRenderMode
  cloudConfig?: LegacySessionConfig
  webBootstrapUrl?: string
  /** 固定发布的资源授权按模型批次更新，票据始终绑定当前发布。 */
  publicationResources?: UnitySessionInitializePayload['publicationResources']
  publicationStreaming?: boolean
  /** 编辑保存会推进修订，每次重载草稿均从宿主读取最新值。 */
  getRevisionNo?: () => number | undefined
  getHost: () => ViewportHost | null
  /** 报告当前渲染提示，空字符串清除画布上的状态。 */
  onStatus: (message: string) => void
  /** 网页播放器构建阶段的真实进度，业务初始化与云渲染等待阶段不提供刻度。 */
  onBuildProgress?: (percentage: number | undefined) => void
  onWarnings?: (messages: string[]) => void
  /** 云渲染连接确认失败且通道清理完毕后通知编辑页；正常退出、短暂抖动及普通业务报错不会触发。 */
  onDisconnected?: (message: string) => void
}

/** One SceneRuntime boundary for the Web player and the cloud video stream. */
export class UnityEditorSceneRuntime extends BaseSceneRuntime {
  private transport: UnityTransport | null = null
  private unity: JsonRpcUnityCloudRuntime | null = null
  private readonly unsubscribe: Array<() => void> = []
  private video: HTMLVideoElement | null = null
  /** 新视频会话才等待场景首帧，后续编辑操作继续沿用当前已呈现的画面。 */
  private cloudVideoStartup: AbortController | null = null
  private operations = Promise.resolve()
  private focusSelectionVersion = 0
  private readonly programmaticUpdates = new Set<string>()
  private readonly missingModelAssetIds = new Set<string>()
  private readonly fixedModelIds = new Map<string, string>()
  // 缺失模型的子节点也暂缓表现，逻辑记录继续留在完整草稿。
  private deferredDescendants = new Set<string>()
  // 分片读取只改变 Unity 表现快照，完整 SceneStore 和 Runtime 对象缓存继续保留全部节点。
  private projectedInstanceIds: Set<string> | null = null
  /** 只用于把画布逻辑像素换成相机视口比例，不在 Runtime 保存临时拖放事件。 */
  private renderContainer: HTMLElement | null = null
  /** 三维事件订阅与场景同寿命；卸载时清空，避免旧编辑页继续执行动作。 */
  private readonly componentEventListeners = new Set<(event: PointRuntimeNotification) => void>()
  private readonly objectInteractionListeners = new Set<(event: SceneObjectInteractionEvent) => void>()
  private modeOperation = Promise.resolve()
  private remoteMode: 'edit' | 'preview' = 'edit'
  private reconnecting: Promise<void> | null = null
  private sceneEpoch = 0
  /** 相机期望集合与播放器实际驻留集合分开，以确认回执驱动业务生命周期。 */
  private publicationCandidates = new Set<string>()
  private readonly publicationMounted = new Set<string>()
  /** 已挂载但暂时移出相机加载范围的表现，保留实例绑定和业务状态。 */
  private readonly publicationHidden = new Set<string>()
  private readonly publicationPins = new Set<string>()
  private readonly publicationPinRequests = new Map<string, number>()
  private publicationStreamingReady = false
  private publicationReconcileRequested = false
  private publicationStreamingWork: Promise<void> | undefined
  private publicationRetryTimer: ReturnType<typeof setTimeout> | undefined
  private publicationRetryCount = 0
  private appliedCameraConfig = ''
  private appliedThreeMap: string | null = null
  private threeMapOperations = Promise.resolve()
  private cancelVegetationPick: (() => void) | null = null

  cancelVegetationPointPick(): void {
    this.cancelVegetationPick?.()
  }

  /** 按当前播放器美术版本取模型，避免把网页上传文件编号误传给 Lua。 */
  async listComponentModels() {
    const models = await this.listVegetationModels()
    return (models ?? []).flatMap(model => model.resourceKey ? [{ key: model.resourceKey, name: model.name }] : [])
  }

  async listVegetationModels() {
    return this.transport instanceof WebUnityTransport ? this.transport.listVegetationModels() : null
  }

  pickVegetationPoint(): Promise<VegetationSurfacePoint> {
    const container = this.container
    if (!container || !this.vegetationAvailable) return Promise.reject(new Error('原生植被运行时尚未就绪'))
    this.cancelVegetationPick?.()
    return new Promise((resolve, reject) => {
      const epoch = this.sceneEpoch
      const overlay = document.createElement('button')
      overlay.type = 'button'
      overlay.setAttribute('aria-label', '在地表单击添加植被控制点，Escape 取消')
      Object.assign(overlay.style, {
        position: 'absolute', inset: '0', zIndex: '30', background: 'transparent',
        border: '1px solid #5ab2a5', cursor: 'crosshair', touchAction: 'none',
      })
      const cleanup = () => {
        overlay.remove()
        document.removeEventListener('keydown', onKey, true)
        if (this.cancelVegetationPick === cancel) this.cancelVegetationPick = null
      }
      const cancel = () => { cleanup(); reject(new Error('已取消地表拾取')) }
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
      }
      const toViewportPoint = (event: PointerEvent): ViewportPoint | null => {
        const video = this.video
        const bounds = (video ?? overlay).getBoundingClientRect()
        let { left, top, width, height } = bounds
        if (video?.videoWidth && video.videoHeight) {
          const scale = Math.min(width / video.videoWidth, height / video.videoHeight)
          left += (width - video.videoWidth * scale) / 2
          top += (height - video.videoHeight * scale) / 2
          width = video.videoWidth * scale
          height = video.videoHeight * scale
        }
        const x = (event.clientX - left) / width
        const y = (event.clientY - top) / height
        return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null
      }
      const readPosition = async (point: ViewportPoint): Promise<VegetationSurfacePoint> => {
        const { position } = await this.controlVegetation({ action: 'pick', point })
        if (epoch !== this.sceneEpoch) throw new Error('场景已切换')
        if (!Array.isArray(position) || position.length !== 3 || !position.every(value => typeof value === 'number' && Number.isFinite(value))) {
          throw new Error('Unity 未返回有效地表坐标')
        }
        return position as VegetationSurfacePoint
      }
      overlay.addEventListener('pointerdown', async event => {
        event.preventDefault()
        event.stopPropagation()
        if (event.button !== 0) { cancel(); return }
        if (overlay.disabled) return
        const point = toViewportPoint(event)
        if (!point) return
        overlay.disabled = true
        try {
          const position = await readPosition(point)
          cleanup()
          resolve(position)
        } catch (error) { cleanup(); reject(error) }
      })
      this.cancelVegetationPick = cancel
      document.addEventListener('keydown', onKey, true)
      container.append(overlay)
    })
  }

  async applyPointRows(id: string, delivery: import('@/scene-platform/core/pointData').PointDelivery) {
    const connection = this.unity
    const epoch = this.sceneEpoch
    // 数据和创建、删除共享操作队列，避免初始数据先于组件到达。
    const work = this.operations.then(async () => {
      if (!connection || this.unity !== connection || epoch !== this.sceneEpoch || this.disposed ||
          delivery.isCurrent?.() === false) return
      await connection.applyPointRows(id, delivery)
    })
    this.operations = work.catch(() => undefined)
    await work
  }

  /** 面板动态声明来自当前播放器，场景包不缓存这些运行时字段。 */
  getComponentDescription(instanceId: string) { return this.unity?.getComponentDescription(instanceId) }

  getComponentState(id: string) { return this.unity?.getComponentState(id) }
  async queryComponentState(id: string) {
    const connection = this.unity, epoch = this.sceneEpoch
    await this.operations
    if (!connection || connection !== this.unity || epoch !== this.sceneEpoch || this.disposed) return
    const state = await connection.queryComponentState(id)
    if (connection === this.unity && epoch === this.sceneEpoch && !this.disposed) return state
  }
  subscribeComponentEvent(listener: (event: PointRuntimeNotification) => void) {
    this.componentEventListeners.add(listener)
    return () => { this.componentEventListeners.delete(listener) }
  }

  get cameraAvailable(): boolean { return this.unity?.capabilities?.features['camera.control'] === true }
  get vegetationAvailable(): boolean { return this.unity?.capabilities?.features['vegetation.instanced'] === true }
  get isThreeMapActive(): boolean { return this.appliedThreeMap !== null }

  private syncThreeMap(objects: readonly SceneObject[], reloaded = false): Promise<void> {
    const unity = this.unity
    if (!unity || !this.capabilities.effects.threeMapTakeover) return Promise.resolve()
    const epoch = this.sceneEpoch
    const isCurrent = () => unity === this.unity && epoch === this.sceneEpoch && !this.disposed
    // 显示与隐藏可能连续发生。待前一次回执落定后比较签名，避免应用中的地图漏发隐藏命令。
    const operation = this.threeMapOperations.then(async () => {
      if (!isCurrent()) return
      if (reloaded) this.appliedThreeMap = null
      const snapshot = projectThreeMapForUnity(objects)
      const signature = snapshot ? JSON.stringify(snapshot) : null
      if (signature === this.appliedThreeMap) return
      await unity.controlThreeMap(snapshot ? { action: 'apply', ...snapshot } : { action: 'clear' })
      if (isCurrent()) this.appliedThreeMap = signature
    })
    this.threeMapOperations = operation.catch(() => undefined)
    return operation
  }

  async resetThreeMapCamera(): Promise<void> {
    await this.operations
    await this.threeMapOperations
    if (this.isThreeMapActive) await this.unity?.controlThreeMap({ action: 'resetCamera' })
  }

  /** 等待本场景和预览切换就绪，再将键鼠焦点交给真实播放器。 */
  async controlFirstPerson(action: UnityFirstPersonAction): Promise<void> {
    const unity = this.unity
    const epoch = this.sceneEpoch
    const isCurrent = () => unity === this.unity && epoch === this.sceneEpoch && !this.disposed
    await this.operations
    await this.modeOperation
    if (!unity || !this.scene || !isCurrent()) throw new Error('第一人称所在场景已切换')
    if (action.action === 'enter' && this.remoteMode !== 'preview') throw new Error('请在场景预览就绪后进入第一人称')
    if (this.transport instanceof LegacyUnityTransport) this.transport.sendReleaseInput()
    await unity.controlFirstPerson(action)
    if (!isCurrent()) throw new Error('第一人称所在场景已切换')
    if (action.action === 'enter' && this.remoteMode === 'preview') {
      const surface = this.video ?? this.renderContainer?.querySelector('canvas')
      surface?.focus({ preventScroll: true })
    }
  }

  async controlVegetation(payload: Record<string, unknown>) {
    await this.operations
    if (!this.unity || !this.scene) throw new Error('Unity 场景尚未就绪')
    const unity = this.unity
    const epoch = this.sceneEpoch
    if (payload.action === 'apply') {
      await checkVegetationTilesForUnity(payload.config as VegetationSystemDefinition | null, this.options.mode,
        unity.capabilities?.features['vegetation.publishedInstancing.v3'] === true)
    }
    if (unity !== this.unity || epoch !== this.sceneEpoch || this.disposed) throw new Error('植被所在场景已切换')
    return unity.controlVegetation(payload)
  }

  async applyVegetationDraft(scene: SceneDefinition, vegetation: VegetationSystemDefinition): Promise<void> {
    // A saved legacy count can fail the first strict-capacity load. Let a corrected
    // draft retry that load before committing it, even when no scene is ready yet.
    if (this.scene?.id !== scene.id) {
      await this.loadScene({ ...scene, vegetation })
      return
    }
    await this.controlVegetation({ action: 'apply', config: vegetation })
  }

  async updateVegetation(vegetation: VegetationSystemDefinition | undefined): Promise<void> {
    if (!this.scene) return
    const epoch = this.sceneEpoch
    await this.controlVegetation({ action: 'apply', config: vegetation ?? null })
    if (epoch === this.sceneEpoch && this.scene) this.scene = { ...this.scene, vegetation }
  }

  async updateVegetationPreview(vegetation: VegetationSystemDefinition | undefined): Promise<void> {
    await this.updateVegetation(vegetation)
  }

  async controlCamera(action: UnityCameraAction) {
    const unity = this.unity
    if (!unity || !this.scene) throw new Error('Unity 场景尚未就绪')
    const epoch = this.sceneEpoch
    const isCurrentScene = () => unity === this.unity && epoch === this.sceneEpoch && !this.disposed
    await this.operations
    if (!isCurrentScene()) throw new Error('Unity 相机所在场景已切换')
    const camera = await unity.controlCamera(action)
    // 同一个播放器也能切换草稿，旧场景的迟到读数不能参与新场景保存。
    if (!isCurrentScene()) throw new Error('Unity 相机所在场景已切换')
    return camera
  }

  /** 保存依赖本会话的变换提交。清场、替换和重连时丢弃迟到的同步回执。 */
  async flushTransformCommitsForSave(): Promise<void> {
    const unity = this.unity
    // 旧播放器仍可保存，能确认输入结算的播放器通过能力协商启用这一等待。
    if (!unity || unity.capabilities?.features['transform.flush'] !== true) return
    const epoch = this.sceneEpoch
    await this.operations
    if (unity !== this.unity || epoch !== this.sceneEpoch || this.disposed)
      throw new Error('对象变换所在场景已切换')
    await unity.flushTransformCommits()
    if (unity !== this.unity || epoch !== this.sceneEpoch || this.disposed)
      throw new Error('对象变换所在场景已切换')
  }

  async updateSceneSettings(settings: SceneSettings): Promise<void> {
    if (!this.scene) return
    const config = this.withDefaultCameraAntialiasing(getUnityCameraConfig(settings, this.type))
    this.scene = { ...this.scene, settings }
    const signature = JSON.stringify(config)
    if (this.cameraAvailable && this.appliedCameraConfig !== signature) {
      try {
        await this.controlCamera({ action: 'apply', config })
        this.appliedCameraConfig = signature
      } catch (error) {
        this.options.onStatus(error instanceof Error ? error.message : 'Unity 相机同步失败')
        throw error
      }
    }
  }

  /**
   * 网页编辑画布用 1.25 倍超采样覆盖播放器的低分辨率默认值，兼顾全屏开销。
   * 装载与实时同步共用此默认值，明确保存的设置优先；公开发布继续使用发布快照的配置。
   */
  private withDefaultCameraAntialiasing(config: UnityCameraConfig): UnityCameraConfig {
    if (this.options.mode !== 'webgpu' || this.options.publicationResources || config.antialiasing) return config
    return { ...config, antialiasing: { mode: 'ssaa', supersampleScale: 1.25 } }
  }

  constructor(type: SceneDefinition['type'], private readonly options: UnityEditorSceneRuntimeOptions) {
    super(type, `unity-${options.mode}-${type}`)
    this.capabilities.editing.objectPick = true
    this.capabilities.editing.gizmo = true
    this.capabilities.transform.local = type === 'local3d'
    this.capabilities.transform.geo = type === 'gis'
    this.capabilities.transform.terrainClamp = false
    this.capabilities.rendering.imagery = false
    this.capabilities.rendering.terrain = false
    this.capabilities.rendering.tileset = false
    // 云端与网页端统一关闭前端灯光编辑，系统资源面板据此省略灯具创建入口。
    this.capabilities.rendering.indoorLocalLights = false
    this.capabilities.editing.annotation = false
    this.capabilities.assets.glb = false
    this.capabilities.assets.particles = false
    for (const key of Object.keys(this.capabilities.effects) as Array<keyof typeof this.capabilities.effects>) {
      this.capabilities.effects[key] = false
    }
  }

  override async mount(container: HTMLElement): Promise<void> {
    await super.mount(container)
    this.renderContainer = container
    if (this.options.mode === 'cloud') {
      if (!this.options.cloudConfig) throw new Error('云渲染信令尚未配置')
      const video = document.createElement('video')
      video.className = 'unity-cloud-video'
      video.style.cssText = 'width:100%;height:100%;display:block;object-fit:contain;outline:none'
      video.autoplay = true
      video.playsInline = true
      video.muted = true
      video.tabIndex = 0
      video.addEventListener('playing', () => (this.transport as LegacyUnityTransport | null)?.markVideoPlaying())
      video.addEventListener('mousedown', () => video.focus())
      // 视口右键用于Unity旋转：只取消浏览器默认菜单，保留按下、移动和松开的原有输入转发。
      video.addEventListener('contextmenu', (event) => event.preventDefault())
      for (const name of ['mousedown', 'mouseup', 'mousemove', 'wheel'] as const) {
        video.addEventListener(name, (event) => {
          if (name === 'wheel') event.preventDefault()
          ;(this.transport as LegacyUnityTransport | null)?.sendPointerInput(event, video.getBoundingClientRect())
        }, { passive: false })
      }
      for (const name of ['keydown', 'keyup'] as const) {
        video.addEventListener(name, (event) => {
          event.preventDefault()
          ;(this.transport as LegacyUnityTransport | null)?.sendKeyboardInput(event)
        })
      }
      video.addEventListener('blur', () => (this.transport as LegacyUnityTransport | null)?.sendReleaseInput())
      // 鼠标在视频内按下后可以移出视频再释放，沿用现有输入通道提交最终按钮状态。
      const onReleaseOutsideVideo = (event: MouseEvent) => {
        if (document.activeElement === video && !video.contains(event.target as Node)) {
          (this.transport as LegacyUnityTransport | null)?.sendPointerInput(event, video.getBoundingClientRect())
        }
      }
      window.addEventListener('mouseup', onReleaseOutsideVideo, true)
      this.unsubscribe.push(() => window.removeEventListener('mouseup', onReleaseOutsideVideo, true))
      container.append(video)
      this.video = video
      this.cloudVideoStartup = new AbortController()
      const transport = new LegacyUnityTransport(this.options.cloudConfig, video)
      this.transport = transport
      this.unsubscribe.push(transport.onSnapshot((snapshot) => {
        this.options.onStatus(snapshot.message)
        // 使用结构化终态，避免依赖提示文案；销毁时已移除订阅，不会把主动退出误认为异常断开。
        if (!this.disposed && snapshot.state === 'failed') this.options.onDisconnected?.(snapshot.message)
      }))
      await transport.connect()
      await waitForCloudRuntimeReady(transport)
    } else {
      if (!this.options.webBootstrapUrl) throw new Error('Unity Web 部署配置尚未提供')
      this.transport = new WebUnityTransport(container, this.options.webBootstrapUrl, this.options.onStatus, {
        onBuildProgress: this.options.onBuildProgress,
      })
      await this.transport.connect()
    }
    await this.connectProtocol()
  }

  private async connectProtocol(): Promise<void> {
    if (this.disposed || !this.transport) throw new Error('Unity 视口已关闭')
    const unity = new JsonRpcUnityCloudRuntime(this.transport, this.options.publicationResources)
    this.unity = unity
    await unity.connect()
    if (this.options.publicationStreaming && unity.capabilities?.features['scene.publicationStreaming'] !== true) {
      throw new Error('当前 Unity 播放器尚未支持固定发布按需加载，请更新播放器')
    }
    // 发布凭证在握手阶段直接启用只读预览，装载前没有草稿可发送模式命令。
    this.remoteMode = this.options.publicationResources ? 'preview' : 'edit'
    if (!unity.capabilities?.sceneTypes.includes(this.type)) throw new Error(`当前 Unity 播放器不支持 ${this.type === 'gis' ? 'GIS' : '普通三维'} 场景，请更新对应端的播放器`)
    this.capabilities.rendering.imagery = this.type === 'gis' && unity.capabilities.features['gis.imagery'] === true
    this.capabilities.rendering.terrain = this.type === 'gis' && unity.capabilities.features['gis.terrain'] === true
    this.capabilities.rendering.tileset = this.type === 'gis' && unity.capabilities.features['gis.tileset'] === true
    // 资源面板根据真实协商结果开放模型入口；这里表示可加载已发布模型，不表示按网页地址直接导入文件。
    this.capabilities.assets.glb = unity.capabilities.objectTypes.includes('model') && unity.capabilities.features['scene.loadDraft'] !== false
    this.capabilities.editing.firstPerson = unity.capabilities.objectTypes.includes('camera') && unity.capabilities.features['firstPerson.control'] === true
    this.capabilities.editing.component = unity.capabilities.features['component.control'] === true &&
      unity.capabilities.features['component.root'] === true
    this.capabilities.editing.billboard = unity.capabilities.objectTypes.includes('billboard')
    this.capabilities.effects.threeMapTakeover = unity.capabilities.features['threeMap.control'] === true
    this.capabilities.effects.weather = unity.capabilities.features['weather.enviro3'] === true
    this.capabilities.effects.weatherRuntime = this.capabilities.effects.weather
    this.capabilities.effects.atmosphere = this.capabilities.effects.weather
    this.capabilities.effects.clouds = unity.capabilities.features['weather.clouds'] === true
    this.capabilities.effects.fog = this.type !== 'gis' && unity.capabilities.features['weather.fog'] === true
    this.capabilities.streaming.nativeTileStreaming = this.type === 'gis'
    this.capabilities.culling.nativeTileFrustum = this.type === 'gis'
    this.unsubscribe.push(unity.on('runtimeError', ({ message }) => this.options.onStatus(`Unity 渲染异常：${message}`)))
    this.unsubscribe.push(unity.on('selectionChanged', ({ instanceId }) => {
      this.options.getHost()?.getStore().setSelectedObjectId(instanceId)
    }))
    this.unsubscribe.push(unity.on('componentEvent', event => {
      if (this.objectMap.get(event.instanceId)?.component?.componentId !== 'point') return
      this.componentEventListeners.forEach(listener => listener(event))
      // 编辑态仅供诊断展示，业务动作只能在预览态执行。
      if (event.eventType !== 'state.changed' && !this.editingEnabled)
        this.objectInteractionListeners.forEach(listener => listener({
          objectId: event.instanceId, eventType: event.eventType as Exclude<typeof event.eventType, 'state.changed'>,
          metadata: { $pointEvent: structuredClone(event.data) },
        }))
    }))
    this.unsubscribe.push(unity.on('objectInteraction', ({ instanceId, eventType, metadata }) => {
      const object = this.objectMap.get(instanceId)
      if (!object || (this.options.publicationStreaming && object.type === 'model' && !this.isPublicationModelShown(instanceId))) return
      // 省面点击在编辑态选中地图，预览态向既有业务动作交付省份数据。
      if (this.editingEnabled && isThreeMapObject(object) && eventType === 'click') {
        this.options.getHost()?.getStore().setSelectedObjectId(instanceId)
        return
      }
      this.objectInteractionListeners.forEach((listener) =>
        listener({ objectId: instanceId, eventType, ...(metadata ? { metadata } : {}) }))
    }))
    this.unsubscribe.push(unity.on('streamingCandidates', ({ instanceIds }) => {
      if (!this.options.publicationStreaming) return
      const candidates = new Set(instanceIds.filter((id) => typeof id === 'string' && id))
      if (this.publicationCandidates.size === candidates.size &&
        [...this.publicationCandidates].every((id) => candidates.has(id))) return
      this.publicationCandidates = candidates
      for (const id of this.publicationPins) {
        if (!this.publicationPinRequests.has(id)) this.publicationPins.delete(id)
      }
      this.publicationRetryCount = 0
      this.cancelPublicationRetry()
      this.requestPublicationReconcile()
    }))
    this.unsubscribe.push(unity.on('transformCommitted', ({ instanceId, transform, source }) => {
      // 程序写入的回声仍去重。新版播放器标出手柄提交，避免同一对象的并发回声掩盖刚完成的拖拽。
      if (source !== 'gizmo' && this.programmaticUpdates.has(instanceId)) return
      const host = this.options.getHost()
      const current = host?.getStore().getObject(instanceId)
      if (!host || !current || (current.transform.kind === 'geo') !== (transform.space === 'wgs84')) return
      const next = fromUnityTransform(transform, current.transform)
      if (JSON.stringify(current.transform) === JSON.stringify(next)) return
      try { host.getCommandBus().execute(createUpdateObjectTransformCommand(instanceId, next)) }
      catch (error) { this.options.onStatus(error instanceof Error ? error.message : 'Unity 变换提交失败') }
    }))
    this.options.onStatus('Unity 运行时已连接')
  }

  override async loadScene(scene: SceneDefinition, options?: { preserveComponentRows?: boolean }): Promise<void> {
    this.cancelVegetationPick?.()
    if (!this.unity) throw new Error('Unity 运行时尚未连接')
    this.resetPublicationStreaming()
    this.projectedInstanceIds = null
    this.focusSelectionVersion++
    const openingScene = this.scene?.id !== scene.id
    const previousImagery = this.scene && getEditorGisBaseLayer(this.scene, 'imagery')
    const nextImagery = getEditorGisBaseLayer(scene, 'imagery')
    const imageryTarget = !openingScene && previousImagery?.url !== nextImagery?.url
      ? getEditorGisImageryCameraTarget(nextImagery) : null
    const connection = this.unity
    const epoch = ++this.sceneEpoch
    this.options.onStatus('正在加载 Unity 场景')
    // 复制和删除重建全部组件根。原件请求未变化，轮询器不会主动重发已接收的集合。
    await this.loadUnityDraft(scene, false, !openingScene && options?.preserveComponentRows === true)
    if (this.disposed || this.unity !== connection || epoch !== this.sceneEpoch) return
    await super.loadScene(scene)
    // 编辑态的副本可能先选中再完成创建。新租约就绪后通知属性和状态面板重新读取声明。
    for (const object of scene.objects) {
      if ((object.type === 'component' || (this.options.publicationStreaming && object.type !== 'model')) &&
          !this.isDeferredInUnity(object)) {
        this.notifyObjectMounted(object.id)
      }
    }
    await this.unity.describeWeather?.()
    if (this.disposed || this.unity !== connection || epoch !== this.sceneEpoch) return
    if (imageryTarget && this.cameraAvailable && !this.isThreeMapActive) {
      await this.controlCamera({ action: 'visit', waypoint: imageryTarget })
      if (this.disposed || this.unity !== connection || epoch !== this.sceneEpoch) return
    }
    const startup = this.cloudVideoStartup
    if (startup && this.video) {
      // 遮罩由宿主的加载状态控制，视频在遮罩下继续解码，收到场景新帧后再向宿主报告完成。
      this.options.onStatus('正在等待云渲染画面')
      await waitForCloudVideoFrame(this.video, startup.signal)
      if (this.disposed || this.unity !== connection || epoch !== this.sceneEpoch) return
      this.cloudVideoStartup = null
    }
    this.reportDeferredObjects()
    // 场景已可操作，清除加载提示。资源告警由独立回调继续显示。
    this.options.onStatus('')
    const hasFirstPersonPreview = !this.editingEnabled && this.capabilities.editing.firstPerson && findFirstPersonStart(scene.objects)
    const autoPlayPath = openingScene && !this.isThreeMapActive && !hasFirstPersonPreview && scene.type === 'gis' && scene.cameraPaths?.find(path => path.enabled && path.autoPlay)
    if (autoPlayPath && this.cameraAvailable) {
      void this.controlCamera({ action: 'play', path: autoPlayPath }).catch(error => {
        if (epoch === this.sceneEpoch) this.options.onStatus(error instanceof Error ? error.message : '自动播放相机路径失败')
      })
    }
  }

  override clearScene(): void {
    this.sceneEpoch++
    this.resetPublicationStreaming()
    this.appliedThreeMap = null
    super.clearScene()
    const unity = this.unity
    this.operations = this.operations.then(async () => { await unity?.clearScene() })
      .catch(error => this.options.onStatus(error instanceof Error ? error.message : 'Unity 清场失败'))
  }

  override async upsertObject(object: SceneObject, options?: { runtimeOnly?: boolean }): Promise<void> {
    const previous = this.objectMap.get(object.id)
    if (object.type === 'component' && (!previous || previous.type === 'component')) {
      if (!this.unity || !this.scene) throw new Error('组件所在场景尚未就绪')
      const connection = this.unity
      const epoch = this.sceneEpoch
      const operation = this.operations.then(async () => {
        if (connection !== this.unity || this.disposed || epoch !== this.sceneEpoch) throw new Error('组件所在场景已切换')
        const projected = this.projectCurrentObject(object)
        const mounted = this.objectMap.has(object.id)
        if (mounted) await connection.updateObject(projected, options)
        else if (!options?.runtimeOnly) await connection.createObject(projected)
        else return
        if (connection === this.unity && epoch === this.sceneEpoch && !this.disposed) {
          await super.upsertObject(object)
          // 结构树可能已经选中该对象，收到实例声明后通知两个页签刷新。
          if (!mounted) this.notifyObjectMounted(object.id)
        }
      })
      this.operations = operation.catch(() => undefined)
      return operation
    }
    if (isThreeMapObject(object)) {
      if (options?.runtimeOnly && !isThreeMapObject(previous)) return
      if (isThreeMapObject(previous)) {
        const dataConfig = object.metadata?.dataConfig as ComponentDataConfig | undefined
        const previousConfig = previous.metadata?.dataConfig as ComponentDataConfig | undefined
        if (options?.runtimeOnly) {
          if (!dataConfig || !previousConfig || !sameThreeMapRequests(dataConfig, previousConfig, true)) return
          // 交互动作可临时修改请求参数。只接收行数据，新参数由调度器管理，渲染器沿用已保存的字段映射。
          const results = getDataConfigRequests(dataConfig)
          const current = syncDataConfigRequestMirror({
            ...previousConfig,
            requests: getDataConfigRequests(previousConfig).map((request, index) =>
              ({ ...request, dataset: results[index]!.dataset })),
          })
          object = { ...previous, metadata: { ...previous.metadata, dataConfig: current } }
        } else if (previousConfig && sameThreeMapRequests(dataConfig, previousConfig)) {
          // 只改显隐和样式时保留最新接口结果，恢复显示无需等待下一轮请求。
          object = { ...object, metadata: { ...object.metadata, dataConfig: previousConfig } }
        }
      }
    }
    const existedInUnity = previous !== undefined && !this.isDeferredInUnity(previous)
    await super.upsertObject(object)
    this.reportDeferredObjects()
    if (!this.unity || !this.scene) return
    if (isThreeMapObject(object) && (!previous || isThreeMapObject(previous))) {
      // 地图是独立的画面接管效果，属性和数据变更不重载业务模型或地形。
      await this.operations
      await this.syncThreeMap(this.scene.objects)
      return
    }
    if (this.options.publicationStreaming) {
      const unity = this.unity
      const epoch = this.sceneEpoch
      const operation = this.operations.then(async () => {
        // 轮询响应可以晚于卸载。发布只更新仍驻留的表现，迟到值不得重新发起全场景载入。
        if (this.disposed || this.unity !== unity || this.sceneEpoch !== epoch || this.isDeferredInUnity(object)) return
        await unity.updateObject(this.projectCurrentObject(object), { runtimeOnly: true })
      })
      this.operations = operation.catch(() => undefined)
      await operation
      return
    }
    await this.operations
    // SceneStore also holds deferred objects. A type change can enter or leave the Unity projection.
    // 层级和同级顺序由完整快照提交，避免单对象更新留下旧父级。
    const representationChanged = previous !== undefined && (
      previous.type !== object.type || Boolean(previous.billboard) !== Boolean(object.billboard)
      || (!object.billboard && (getUnityModelAssetId(previous) !== getUnityModelAssetId(object) ||
        previous.asset?.id !== object.asset?.id || previous.placementKey !== object.placementKey))
      || previous.parentInstanceId !== object.parentInstanceId || previous.order !== object.order
    )
    if (this.isDeferredInUnity(object) && !existedInUnity && !representationChanged) return
    if (!existedInUnity || this.isDeferredInUnity(object) || representationChanged) {
      await this.loadUnityDraft(this.scene)
      this.reportDeferredObjects()
      return
    }
    this.programmaticUpdates.add(object.id)
    try { await this.unity.updateObject(this.projectCurrentObject(object), options) }
    finally { this.programmaticUpdates.delete(object.id) }
  }

  /**
   * 只更新 Unity 的表现投影，不替换完整场景快照。
   *
   * 分片会话可以反复调用该入口完成卸载和恢复。未包含在投影中的对象仍留在
   * `objectMap` 与 Web 完整草稿中，因此不会被误判为业务删除，也不会改变保存脏状态。
   */
  async applyLoadedInstanceProjection(loadedInstanceIds: ReadonlySet<string>): Promise<void> {
    if (!this.unity) throw new Error('Unity 运行时尚未连接')
    if (!this.scene) throw new Error('Unity 场景尚未加载')
    const previous = this.projectedInstanceIds
    const projected = projectSceneForUnityLoadedInstances(this.scene, loadedInstanceIds,
      this.capabilities.editing.firstPerson === true, this.capabilities.editing.billboard === true,
      this.projectionContext(this.unity))
    // 将父级链纳入驻留集合，避免父节点虽被投影却被交互层误判为未加载。
    const next = new Set(projected.objects.map((object) => object.instanceId))
    const operation = this.operations.then(async () => {
      if (this.disposed || !this.scene || !this.unity) throw new Error('Unity 运行时已关闭')
      this.projectedInstanceIds = next
      try {
        await this.loadUnityDraft(this.scene)
        this.reportDeferredObjects()
        this.options.onStatus('Unity 分片表现已更新')
      } catch (error) {
        this.projectedInstanceIds = previous
        throw error
      }
    })
    this.operations = operation.then(() => undefined, () => undefined)
    return operation
  }

  async updateSceneLayers(layers: SceneLayer[]): Promise<void> {
    if (!this.scene || this.type !== 'gis') return
    await this.operations
    const selection = this.selectedObjectId
    // 图层更新也属于同一草稿的重建。
    await this.loadScene({ ...this.scene, layers, effects: [...this.effectMap.values()] }, { preserveComponentRows: true })
    this.setSelectedObject(selection)
  }

  override removeObject(objectId: string): void | Promise<void> {
    const previous = this.objectMap.get(objectId)
    if (previous?.type === 'component' && this.unity) {
      const connection = this.unity
      const epoch = this.sceneEpoch
      const operation = this.operations.then(async () => {
        if (connection !== this.unity || this.disposed || epoch !== this.sceneEpoch) throw new Error('组件所在场景已切换')
        await connection.deleteComponent(objectId)
        if (connection === this.unity && epoch === this.sceneEpoch && !this.disposed) {
          super.removeObject(objectId)
          this.notifyObjectUnmounted(objectId)
        }
      })
      this.operations = operation.catch(() => undefined)
      return operation
    }
    super.removeObject(objectId)
    this.reportDeferredObjects()
    if (isThreeMapObject(previous) && this.scene && this.unity) {
      const operation = this.operations.then(() => this.scene && !this.disposed ? this.syncThreeMap(this.scene.objects) : undefined)
      this.operations = operation.catch(() => undefined)
      return operation
    }
    if (!previous || this.isDeferredInUnity(previous)) return
    if (!this.scene || !this.unity) return
    const scene = this.scene, connection = this.unity
    this.operations = this.operations.then(() => this.unity === connection && !this.disposed ? this.loadUnityDraft(scene) : undefined)
      .catch((error) => { this.options.onStatus(error instanceof Error ? error.message : 'Unity 对象删除同步失败') })
    // 桥接层需等待实际删除完成，保证撤销、创建失败补偿与随后重做不会交叉重载旧草稿。
    return this.operations
  }

  override setSelectedObject(objectId: string | null): void {
    const previous = this.selectedObjectId
    super.setSelectedObject(objectId)
    if (previous !== this.selectedObjectId) this.focusSelectionVersion++
    const selected = objectId ? this.objectMap.get(objectId) : null
    this.unity?.setSelection(selected && this.isDeferredInUnity(selected) ? null : this.selectedObjectId)
  }

  /** 地理场景交给引擎拾取地形，普通场景读取当前相机并定位到本地地面。 */
  override async pickWorldPosition(point: ScreenPoint): Promise<PickWorldPoint | null> {
    const container = this.renderContainer
    const unity = this.unity
    if (!container || !unity || this.isDisposed) return null
    const width = container.clientWidth
    const height = container.clientHeight
    if (this.type === 'gis') return unity.pickWorldPosition(point, { width, height })
    if (this.type !== 'local3d' || width <= 0 || height <= 0) return null

    let frame = { width, height }
    let viewport = frame
    let framePoint = point
    const video = this.video
    if (video?.videoWidth && video.videoHeight) {
      // 云视频等比居中，先剔除画面两侧或上下的留白，以实际显示区域计算视线。
      frame = { width: video.videoWidth, height: video.videoHeight }
      const scale = Math.min(width / frame.width, height / frame.height)
      viewport = { width: frame.width * scale, height: frame.height * scale }
      framePoint = { x: point.x - (width - viewport.width) / 2, y: point.y - (height - viewport.height) / 2 }
    } else {
      // 网页画布拉伸铺满舞台，射线的宽高比取实际渲染缓冲，输入仍按显示区域归一化。
      const canvas = container.querySelector('canvas')
      if (canvas?.width && canvas.height) frame = { width: canvas.width, height: canvas.height }
    }
    if (!(framePoint.x >= 0 && framePoint.x <= viewport.width &&
      framePoint.y >= 0 && framePoint.y <= viewport.height)) return null
    const camera = await unity.controlCamera({ action: 'get' })
    if (this.isDisposed || this.unity !== unity) return null
    return pickLocalGroundPosition(framePoint, viewport, frame, camera)
  }

  /** 编辑预览切换必须等待 Unity 确认，保证业务点击与编辑拾取不会同时生效。 */
  override setEditingEnabled(enabled: boolean): Promise<void> {
    super.setEditingEnabled(enabled)
    const nextMode = enabled ? 'edit' : 'preview'
    const unity = this.unity
    if (!unity || !this.scene) return Promise.resolve()

    const operation = this.modeOperation.then(async () => {
      if (this.unity !== unity || this.remoteMode === nextMode) return
      await unity.setMode(nextMode)
      if (this.unity === unity) this.remoteMode = nextMode
    })
    // 队列内部恢复后续切换能力；当前调用仍返回原始拒绝，让进入预览的调用方能回滚。
    this.modeOperation = operation.catch((error) => {
      this.options.onStatus(error instanceof Error ? error.message : 'Unity 预览模式切换失败')
    })
    return operation
  }

  /** 注册三维对象预览交互；返回的释放函数可重复调用。 */
  subscribeObjectInteraction(listener: (event: SceneObjectInteractionEvent) => void): () => void {
    this.objectInteractionListeners.add(listener)
    return () => this.objectInteractionListeners.delete(listener)
  }

  /** 将显隐作为临时运行态提交给播放器，避免预览动作进入编辑变换提交流程。 */
  setObjectVisibleAsync(objectId: string, visible: boolean): Promise<boolean> {
    const unity = this.unity
    if (!unity) return Promise.resolve(false)
    const operation = this.operations.then(async () => {
      const current = this.objectMap.get(objectId)
      const isMap = isThreeMapObject(current) && this.capabilities.effects.threeMapTakeover
      if (!current || (!isMap && this.isDeferredInUnity(current))) return false
      if (current.visible === visible) return true

      const next = { ...current, visible }
      await super.upsertObject(next)
      if (isMap) {
        try { await this.syncThreeMap(this.scene?.objects ?? []); return true }
        catch (error) { await super.upsertObject(current); throw error }
      }
      this.programmaticUpdates.add(objectId)
      try {
        await unity.updateObject(this.projectCurrentObject(next), { runtimeOnly: true })
        return true
      } catch (error) {
        // 引擎拒绝显隐时还原 Runtime 快照，避免后续动作读到未生效的可见状态。
        await super.upsertObject(current)
        throw error
      } finally {
        this.programmaticUpdates.delete(objectId)
      }
    })
    this.operations = operation.then(() => undefined, (error) => {
      this.options.onStatus(error instanceof Error ? error.message : 'Unity 模型显隐同步失败')
    })
    return operation
  }

  /** 临时高亮只进入引擎运行态，不写回对象元数据或命令历史。 */
  setObjectInteractionHighlight(
    objectId: string,
    options: ObjectInteractionHighlightOptions,
  ): Promise<boolean> {
    return this.executeInteractionAction({
      actionType: 'highlightModel',
      instanceId: objectId,
      enabled: options.enabled,
      ...(options.color ? { color: options.color } : {}),
    })
  }

  /** 结构树使用统一聚焦入口，必须转交引擎，不能沿用基类的空实现。 */
  override async frame(target?: FrameTarget): Promise<void> {
    if (!target || !('objectId' in target)) return
    if (!await this.moveCameraToObject(target.objectId)) throw new Error('当前 Unity 对象无法聚焦')
  }

  /** 相机聚焦由 Unity 使用当前场景坐标体系完成，前端不推算局部坐标或地理位置。 */
  moveCameraToObject(
    objectId: string,
    options: ObjectInteractionMoveCameraOptions = {},
  ): Promise<boolean> {
    return this.executeInteractionAction({
      actionType: 'moveCamera',
      instanceId: objectId,
      ...(typeof options.transitionTime === 'number' ? { transitionTime: options.transitionTime } : {}),
      ...(typeof options.smoothFactor === 'number' ? { smoothFactor: options.smoothFactor } : {}),
    })
  }

  /** 正视、侧视、顶视由引擎结合普通三维或地理坐标计算相机姿态。 */
  switchCameraView(options: ObjectInteractionSwitchViewOptions = {}): Promise<boolean> {
    return this.executeInteractionAction({
      actionType: 'switchView',
      ...(options.viewType ? { viewType: options.viewType } : {}),
      ...(typeof options.transitionTime === 'number' ? { transitionTime: options.transitionTime } : {}),
    })
  }

  /** 以单一队列维持高亮、聚焦和视图动作的提交顺序，并等待引擎响应。 */
  private executeInteractionAction(action: UnityInteractionActionDto): Promise<boolean> {
    const unity = this.unity
    if (!unity?.executeInteractionAction || unity.capabilities?.features['interaction.action'] !== true) {
      return Promise.resolve(false)
    }
    const focusVersion = this.focusSelectionVersion
    const operation = this.operations.then(async () => {
      if (this.unity !== unity || this.isDisposed) return false
      // 排队中的旧聚焦不能在改选或重载后才发往引擎。
      if (action.actionType === 'moveCamera' && focusVersion !== this.focusSelectionVersion) return false
      if (
        'instanceId' in action &&
        (!this.objectMap.has(action.instanceId) || this.isDeferredInUnity(this.objectMap.get(action.instanceId)!))
      ) return false
      await unity.executeInteractionAction!(action)
      return true
    })
    this.operations = operation.then(() => undefined, (error) => {
      this.options.onStatus(error instanceof Error ? error.message : 'Unity 三维交互动作执行失败')
    })
    return operation
  }

  override async upsertEffect(effect: SceneDefinition['effects'][number]): Promise<void> {
    await super.upsertEffect(effect)
    this.syncWeather()
    this.reportDeferredObjects()
  }

  override removeEffect(effectId: string): void {
    super.removeEffect(effectId)
    this.syncWeather()
    this.reportDeferredObjects()
  }

  canEditWeather(): boolean { return this.editingEnabled && this.scene?.settings.readOnly !== true }
  get weatherRuntime() { return this.unity }
  flushWeather(): void { this.unity?.weather.flush() }
  retryWeather(): void { this.unity?.weather.retry() }
  reconnectWeather(): Promise<void> {
    if (this.reconnecting) return this.reconnecting
    const container = this.container
    const scene = this.options.getHost()?.getStore().getScene() ?? this.scene
    if (!container || !scene || this.disposed) return Promise.reject(new Error('场景已关闭'))
    this.reconnecting = (async () => {
      this.unsubscribe.splice(0).forEach(stop => stop())
      const previous = this.unity; this.unity = null
      const keepPlayer = this.transport instanceof WebUnityTransport && previous !== null
      if (previous) { try { await previous.disconnect({ keepTransport: keepPlayer }) } catch { /* A broken channel may not acknowledge clear. */ } }
      else await this.transport?.disconnect()
      if (this.disposed) return
      if (keepPlayer) await this.connectProtocol()
      else {
        this.cloudVideoStartup?.abort()
        this.transport = null; this.video?.remove(); this.video = null
        await this.mount(container)
      }
      if (this.disposed) return
      // Read after connection: edits during reconnection must replay the latest Store snapshot.
      await this.loadScene(this.options.getHost()?.getStore().getScene() ?? scene)
    })().finally(() => { this.reconnecting = null })
    return this.reconnecting
  }
  private syncWeather(): void {
    if (!this.scene || !this.unity?.capabilities?.features['weather.enviro3']) return
    this.unity.weather.set(getRuntimeEnviroWeatherConfig({ ...this.scene, effects: [...this.effectMap.values()] }))
  }
  private reportDeferredObjects(): void {
    if (!this.scene) return
    const warnings = getUnityDeferredRenderWarnings({ ...this.scene, effects: [...this.effectMap.values()] },
      this.capabilities.effects.weather, this.capabilities.editing.firstPerson === true, this.capabilities.effects.threeMapTakeover,
      this.capabilities.editing.billboard === true)
    if (this.scene.vegetation?.enabled && !this.vegetationAvailable)
      warnings.push('当前播放器需要更新后才能显示植被，种植配置已保存在场景中。')
    else if (hasUnresolvedVegetationAssets(this.scene.vegetation))
      warnings.push('部分植被资源地址暂不可用，当前仅恢复种植配置。')
    if (this.type === 'gis' && (this.scene.settings.three as Record<string, unknown> | undefined)?.gis &&
      this.unity?.capabilities?.features['gis.surfaceSettings'] !== true)
      warnings.push('当前 Unity 播放器需更新后才能应用高程夸张、影像调色和场景原点；配置已保留。')
    const missing = this.scene.objects.filter((object) => object.type === 'model' && this.missingModelAssetIds.has(getUnityModelAssetId(object)))
    if (missing.length) {
      warnings.push(`以下模型资源当前不可用，暂未显示，配置仍保留：${missing.slice(0, 6).map((object) => `${object.name}（资源 ${getUnityModelAssetId(object)}）`).join('、')}${missing.length > 6 ? `等 ${missing.length} 项` : ''}。请恢复资源或访问权限后重新进入场景。`)
    }
    this.options.onWarnings?.(warnings)
  }

  private isDeferredInUnity(object: SceneObject): boolean {
    const staysResident = object.type === 'component' || this.capabilities.editing.firstPerson && object.type === 'camera' && object.firstPerson
    return (this.projectedInstanceIds !== null && !this.projectedInstanceIds.has(object.id) && !staysResident) ||
      this.deferredDescendants.has(object.id) || isUnityDeferredObject(object,
        this.capabilities.editing.firstPerson === true, this.capabilities.editing.billboard === true) ||
      (this.options.publicationStreaming === true && object.type === 'model' && !this.publicationMounted.has(object.id)) ||
      (object.type === 'model' && this.missingModelAssetIds.has(getUnityModelAssetId(object)))
  }

  private projectCurrentObject(object: SceneObject) {
    const fixedId = object.type === 'model' && object.asset ? this.fixedModelIds.get(object.asset.id) : undefined
    return projectObjectForUnity(object, this.scene?.id, fixedId)
  }

  private projectionContext(unity: JsonRpcUnityCloudRuntime) {
    return { platform: unity.platform, revisionNo: this.options.getRevisionNo?.(), preview: !!this.options.publicationResources }
  }

  private async loadUnityDraft(scene: SceneDefinition, useCurrentEffects = true, preserveComponentRows = useCurrentEffects): Promise<void> {
    if (!this.unity) throw new Error('Unity 运行时尚未连接')
    const unity = this.unity
    const epoch = this.sceneEpoch
    // 只从发给播放器的快照排除未解析植被，保留完整草稿供编辑、保存和后续重试。
    const vegetation = hasUnresolvedVegetationAssets(scene.vegetation) ? undefined : scene.vegetation
    await checkVegetationTilesForUnity(vegetation, this.options.mode,
      unity.capabilities?.features['vegetation.publishedInstancing.v3'] === true)
    if (unity !== this.unity || epoch !== this.sceneEpoch || this.disposed) throw new Error('植被所在场景已切换')
    const storeScene = this.options.getHost()?.getStore().getScene()
    const effects = storeScene?.id === scene.id ? storeScene.effects : [...this.effectMap.values()]
    const current = storeScene?.id === scene.id ? storeScene : scene
    const projectionScene = useCurrentEffects && scene.id === this.scene?.id
      ? { ...scene, effects, settings: current.settings, vegetation }
      : vegetation === scene.vegetation ? scene : { ...scene, vegetation }
    const supportsFirstPerson = this.capabilities.editing.firstPerson === true
    const supportsBillboard = this.capabilities.editing.billboard === true
    const draft = this.projectedInstanceIds === null
      ? projectSceneForUnity(projectionScene, supportsFirstPerson, supportsBillboard, this.projectionContext(unity))
      : projectSceneForUnityLoadedInstances(projectionScene, this.projectedInstanceIds, supportsFirstPerson, supportsBillboard, this.projectionContext(unity))
    const camera = this.withDefaultCameraAntialiasing(draft.camera ?? {})
    const childrenByParent = new Map<string, string[]>()
    for (const object of draft.objects) {
      if (!object.parentInstanceId) continue
      const siblings = childrenByParent.get(object.parentInstanceId)
      if (siblings) siblings.push(object.instanceId)
      else childrenByParent.set(object.parentInstanceId, [object.instanceId])
    }
    const unavailableAncestors = new Set<string>()
    if (!supportsBillboard && this.projectedInstanceIds === null) {
      const projectedIds = new Set(draft.objects.map(object => object.instanceId))
      for (const object of projectionScene.objects) {
        // 旧播放器遗漏的后代也不能收到后续单实例更新。
        if (!projectedIds.has(object.id) && !isUnityDeferredObject(object, supportsFirstPerson, false)) {
          unavailableAncestors.add(object.id)
        }
      }
    }
    // 仅目录缺项或当前指针明确不可见时暂缓模型表现；网络、鉴权和完整性失败继续向上抛出。
    // 每次重试至少移除一个临时投影资源，逻辑存档和其未知字段始终保留，循环次数受资源数约束。
    while (true) {
      const resources = draft.resources.filter((resource) => !this.missingModelAssetIds.has(resource.assetId))
      const resourceKeys = new Set(resources.map((resource) => resource.resourceKey))
      const missingRoots = draft.objects.filter((object) =>
        object.objectType === 'model' && object.resourceRefKeys.some((key) => !resourceKeys.has(key)),
      ).map((object) => object.instanceId)
      const omitted = new Set(missingRoots)
      const descendants = new Set(unavailableAncestors)
      // 缺父节点时不能把局部变换直接用在场景根，按子树暂缓提交。
      for (let i = 0; i < missingRoots.length; i++) {
        for (const child of childrenByParent.get(missingRoots[i]!) ?? []) {
          descendants.add(child)
          if (omitted.has(child)) continue
          omitted.add(child)
          missingRoots.push(child)
        }
      }
      const objects = omitted.size ? draft.objects.filter((object) => !omitted.has(object.instanceId)) : draft.objects
      try {
        const snapshot = { ...draft, objects, resources, camera }
        if (this.options.publicationStreaming) {
          await unity.loadScene(snapshot, { publicationStreaming: true })
        } else if (preserveComponentRows && snapshot.objects.some(item => item.objectType === 'component')) {
          await unity.loadScene(snapshot, { preserveComponentRows: true })
        } else await unity.loadScene(snapshot)
        this.fixedModelIds.clear()
        for (const entry of resources) {
          if (entry.kind === 'unity-model' && entry.revision) this.fixedModelIds.set(entry.resourceKey, entry.assetId)
        }
        await this.syncThreeMap(projectionScene.objects, true)
        this.deferredDescendants = descendants
        this.appliedCameraConfig = JSON.stringify(camera)
        return
      }
      catch (error) {
        const match = error instanceof Error ? /^(?:当前美术版本不存在资源键|当前资源不可用)[:：]\s*(\S+)\s*$/u.exec(error.message) : null
        const missing = match ? resources.find((resource) => resource.assetId === match[1] || `model/${resource.assetId}` === match[1]) : undefined
        // 固定资源失败必须中止，不能把缺失的烘焙依赖当作普通资源跳过。
        if (!missing || missing.revision) throw error
        this.missingModelAssetIds.add(missing.assetId)
        this.options.onStatus(`模型资源 ${missing.assetId} 当前不可用，正在加载其余场景`)
      }
    }
  }

  /** 首屏候选先缓冲，页面设置完成默认或第一人称相机后再启动模型下载。 */
  startPublishedObjectStreaming(): void {
    if (!this.options.publicationStreaming || !this.scene || this.disposed) return
    this.publicationStreamingReady = true
    void this.requestPublicationReconcile()
  }

  /** 相机隐藏与实例卸载分开；隐藏模型仍能接收变换和数据更新。 */
  private isPublicationModelShown(id: string): boolean {
    return this.publicationMounted.has(id) && !this.publicationHidden.has(id)
  }

  /** 指定业务动作允许暂时激活镜头外目标，直到下一次相机候选变化。 */
  async preparePublishedObjects(objectIds: readonly string[]): Promise<void> {
    if (!this.options.publicationStreaming) return
    const models = [...new Set(objectIds.filter((id) => this.objectMap.get(id)?.type === 'model'))]
    if (!models.some((id) => !this.isPublicationModelShown(id))) return
    const epoch = this.sceneEpoch
    for (const id of models) {
      this.publicationPins.add(id)
      this.publicationPinRequests.set(id, (this.publicationPinRequests.get(id) ?? 0) + 1)
    }
    try {
      this.cancelPublicationRetry()
      await this.requestPublicationReconcile()
      if (!this.disposed && epoch === this.sceneEpoch && models.some((id) => !this.isPublicationModelShown(id))) {
        throw new Error('动作目标尚未在 Unity 激活')
      }
    } finally {
      if (epoch === this.sceneEpoch) {
        for (const id of models) {
          const count = this.publicationPinRequests.get(id) ?? 0
          if (count > 1) this.publicationPinRequests.set(id, count - 1)
          else this.publicationPinRequests.delete(id)
        }
      }
    }
  }

  private requestPublicationReconcile(): Promise<void> | undefined {
    if (!this.publicationStreamingReady || this.disposed) return
    this.publicationReconcileRequested = true
    if (this.publicationStreamingWork) return this.publicationStreamingWork
    const epoch = this.sceneEpoch
    const shouldRetry = () => this.publicationStreamingReady && !this.disposed &&
      epoch === this.sceneEpoch && this.publicationRetryCount < 3
    const work = (async () => {
      while (this.publicationReconcileRequested && !this.disposed && epoch === this.sceneEpoch) {
        this.publicationReconcileRequested = false
        try {
          const retry = await this.applyPublicationCandidates(epoch)
          if (retry) {
            if (shouldRetry()) this.schedulePublicationRetry()
            else if (!this.disposed && epoch === this.sceneEpoch) this.options.onStatus('Unity 发布模型按需加载失败，重试后仍有未确认实例')
          } else if (epoch === this.sceneEpoch) this.publicationRetryCount = 0
        } catch (error) {
          if (this.disposed || epoch !== this.sceneEpoch) return
          this.options.onStatus(error instanceof Error ? error.message : 'Unity 发布模型按需加载失败')
          if (shouldRetry()) this.schedulePublicationRetry()
        }
      }
    })()
    this.publicationStreamingWork = work
    void work.finally(() => {
      if (this.publicationStreamingWork === work) this.publicationStreamingWork = undefined
    })
    return work
  }

  private async applyPublicationCandidates(epoch: number): Promise<boolean> {
    const { publicationResources } = this.options
    const unity = this.unity
    if (!publicationResources || !unity) return false
    const wantModel = (id: string) => this.publicationCandidates.has(id) || this.publicationPins.has(id)
    const pending = [...new Set([...this.publicationCandidates, ...this.publicationPins])]
      .filter((id) => this.objectMap.get(id)?.type === 'model' && !this.isPublicationModelShown(id))
    const release = [...this.publicationMounted].filter((id) => !this.publicationHidden.has(id) && !wantModel(id))
    if (!pending.length && !release.length) return false

    // 只为首次挂载补齐依赖。返回原区块时已有实例和冻结资源目录，只需要恢复显示。
    const missing = pending.filter((id) => !this.publicationMounted.has(id))
    const resolved = missing.length ? await this.resolveObjectsForActivation(missing) : []
    if (this.disposed || this.sceneEpoch !== epoch || this.unity !== unity) return false
    const entries = Object.create(null) as Record<string, typeof publicationResources.catalog[string]>
    // 等待首批依赖时相机还可以移动，只提交仍被相机或业务动作需要的模型。
    const activate = pending.filter((id) => this.publicationHidden.has(id) && wantModel(id))
    for (const object of resolved) {
      if (!wantModel(object.id)) continue
      const key = object.asset?.id
      const entry = key ? publicationResources.catalog[key] : undefined
      if (!key || !entry) throw new Error(`固定发布模型 ${object.id} 缺少冻结后的资源描述`)
      entries[key] = entry
      activate.push(object.id)
    }
    const releasing = release.filter((id) => !wantModel(id))
    if (!activate.length && !releasing.length) return false

    // 控制单次播放器消息规模；串行应用回执，避免同一对象的挂载与卸载产生竞态。
    let failed = false
    const batchSize = 128
    for (let offset = 0; offset < Math.max(activate.length, releasing.length); offset += batchSize) {
      const activateInstanceIds = activate.slice(offset, offset + batchSize).filter(wantModel)
      const releaseInstanceIds = releasing.slice(offset, offset + batchSize).filter((id) => !wantModel(id))
      if (!activateInstanceIds.length && !releaseInstanceIds.length) continue
      const catalog = Object.create(null) as typeof entries
      for (const id of activateInstanceIds) {
        const key = this.objectMap.get(id)?.asset?.id
        if (key && entries[key]) catalog[key] = entries[key]
      }
      const pendingChange = this.operations.then(async () => {
        if (this.disposed || this.sceneEpoch !== epoch || this.unity !== unity) return
        return unity.applyPublicationStreamingDelta({
          activateInstanceIds,
          releaseInstanceIds,
          reportVisibilityChanges: true,
          pinInstanceIds: activateInstanceIds.filter((id) => this.publicationPins.has(id)),
          catalog,
          ticket: publicationResources.ticket,
        })
      })
      // 与运行态对象更新和焦点操作共用队列，以回执同步表现显隐，避免覆盖业务显隐。
      this.operations = pendingChange.then(() => undefined, () => undefined)
      const receipt = await pendingChange
      if (this.disposed || this.sceneEpoch !== epoch || this.unity !== unity) return false
      if (!receipt) return false
      const activated = new Set(activateInstanceIds)
      const released = new Set(releaseInstanceIds)
      for (const id of receipt.hiddenInstanceIds ?? []) {
        if (released.has(id) && this.publicationMounted.has(id)) this.publicationHidden.add(id)
      }
      for (const id of receipt.shownInstanceIds ?? []) {
        if (activated.has(id)) this.publicationHidden.delete(id)
      }
      for (const id of receipt.unmountedInstanceIds) {
        // 旧播放器可能仍真实卸载，按实际回执清理业务实例。
        if (released.has(id) && this.publicationMounted.delete(id)) {
          this.publicationHidden.delete(id)
          this.notifyObjectUnmounted(id)
        }
      }
      for (const id of receipt.mountedInstanceIds) {
        if (!activated.has(id)) continue
        this.publicationHidden.delete(id)
        if (!this.publicationMounted.has(id)) {
          this.publicationMounted.add(id)
          this.notifyObjectMounted(id)
        }
      }
      failed ||= activateInstanceIds.some((id) => wantModel(id) && !this.isPublicationModelShown(id)) ||
        releaseInstanceIds.some((id) => !wantModel(id) && this.isPublicationModelShown(id))
    }
    return failed
  }

  private schedulePublicationRetry(): void {
    if (this.publicationRetryTimer !== undefined) return
    this.publicationRetryCount += 1
    this.publicationRetryTimer = setTimeout(() => {
      this.publicationRetryTimer = undefined
      this.requestPublicationReconcile()
    }, this.publicationRetryCount * 500)
  }

  private cancelPublicationRetry(): void {
    if (this.publicationRetryTimer !== undefined) clearTimeout(this.publicationRetryTimer)
    this.publicationRetryTimer = undefined
  }

  private resetPublicationStreaming(): void {
    this.cancelPublicationRetry()
    this.publicationRetryCount = 0
    this.publicationStreamingReady = false
    this.publicationReconcileRequested = false
    this.publicationStreamingWork = undefined
    this.publicationCandidates.clear()
    this.publicationMounted.clear()
    this.publicationHidden.clear()
    this.publicationPins.clear()
    this.publicationPinRequests.clear()
  }

  async setGizmoMode(mode: 'translate' | 'rotate' | 'scale'): Promise<void> {
    if (!this.unity) throw new Error('Unity 运行时尚未连接')
    await this.unity.setGizmoMode(mode)
  }

  override dispose(): void {
    this.cancelVegetationPick?.()
    this.sceneEpoch++
    this.resetPublicationStreaming()
    this.unsubscribe.splice(0).forEach((stop) => stop())
    const unity = this.unity
    const transport = this.transport
    this.unity = null
    this.transport = null
    this.missingModelAssetIds.clear()
    this.fixedModelIds.clear()
    this.deferredDescendants.clear()
    this.projectedInstanceIds = null
    this.objectInteractionListeners.clear()
    this.componentEventListeners.clear()
    this.cloudVideoStartup?.abort()
    this.cloudVideoStartup = null
    this.video?.remove()
    this.video = null
    this.renderContainer = null
    if (unity) void unity.disconnect().catch(() => undefined)
    else void transport?.disconnect().catch(() => undefined)
    super.dispose()
  }
}

/** 比对请求标识和映射。接收轮询结果时兼容临时请求参数，并过滤已更改映射的旧响应。 */
function sameThreeMapRequests(
  left?: ComponentDataConfig,
  right?: ComponentDataConfig,
  allowRuntimeParameters = false,
): boolean {
  if (left === right) return true
  const leftRequests = getDataConfigRequests(left)
  const rightRequests = getDataConfigRequests(right)
  return leftRequests.length === rightRequests.length && leftRequests.every((request, index) => {
    const previous = rightRequests[index]!
    if (request.id !== previous.id || request.request.type !== previous.request.type) return false
    const source = allowRuntimeParameters ? { ...request, request: previous.request, dataset: previous.dataset } : request
    return requestInputSignature(source) === requestInputSignature(previous)
  })
}
