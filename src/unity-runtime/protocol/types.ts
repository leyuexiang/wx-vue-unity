import type { RuntimeWeatherConfig } from './weather'
import type { UnityThreeMapSnapshot } from '../runtime/projectThreeMapForUnity'
import type { SceneStreamingConfig, VegetationSystemDefinition } from '@/scene-platform/core/types'
import type { SceneObject, SceneResource, UnityCameraConfig, UnityGeospatialScene } from '@/scene-core'
export type { UnityCameraConfig } from '@/scene-core'

export const UNITY_EDITOR_PROTOCOL_VERSION = 1 as const
export const UNITY_EDITOR_CLIENT = 'web-unity' as const

export const UNITY_EDITOR_ERROR_CODES = {
  ProtocolVersionUnsupported: 'PROTOCOL_VERSION_UNSUPPORTED',
  InvalidEnvelope: 'INVALID_ENVELOPE',
  SessionNotReady: 'SESSION_NOT_READY',
  SceneGenerationMismatch: 'SCENE_GENERATION_MISMATCH',
  SceneNotFound: 'SCENE_NOT_FOUND',
  CapabilityUnsupported: 'CAPABILITY_UNSUPPORTED',
  RuntimeBusy: 'RUNTIME_BUSY',
  RuntimeTeardown: 'RUNTIME_TEARDOWN',
  InvalidPayload: 'INVALID_PAYLOAD',
  WeatherNotReady: 'WEATHER_NOT_READY',
} as const

export type UnityEditorErrorCode = typeof UNITY_EDITOR_ERROR_CODES[keyof typeof UNITY_EDITOR_ERROR_CODES]

export type UnityRuntimeMode = 'edit' | 'preview'
export type UnityGizmoMode = 'select' | 'translate' | 'rotate' | 'scale'
export type UnityTransformSpace = 'local' | 'wgs84'
export type UnityRotationKind = 'quaternion'

export interface UnityTransformDto {
  space: UnityTransformSpace
  position: [number, number, number]
  rotation: { kind: UnityRotationKind; value: [number, number, number, number] }
  scale: [number, number, number]
}

export interface UnitySessionInitializePayload {
  client: typeof UNITY_EDITOR_CLIENT
  supportedProtocolVersions: readonly [typeof UNITY_EDITOR_PROTOCOL_VERSION]
  /** 资源服务真实鉴权上下文，令 Unity 按 resourceId 查询当前发布并下载。 */
  resourceAuth?: {
    apiBaseUrl: string
    tenantId: string
    accessToken: string
    downloadOrigins: readonly string[]
  }
  /** 只读发布会话按资源键和固定修订签发，和编辑登录鉴权互斥。 */
  publicationResources?: {
    apiBaseUrl: string
    publicationId: string
    ticket: string
    downloadOrigins: readonly string[]
    catalog: Readonly<Record<string, {
      resourceId: string
      revision: string
      contentHash: string
      manifestSha256: string
      contentFormat: string
      platform: string
      appCompatibility: string
      manifestPath: string
    }>>
  }
}

export interface UnitySessionInitializeResponse {
  /** 新播放器握手返回真实构建平台；旧播放器仅能打开普通场景。 */
  platform?: import('@/scene-core/model/lightingTemplate').LightingPlatform
  protocolVersion: typeof UNITY_EDITOR_PROTOCOL_VERSION
  runtimeVersion: string
  capabilities: UnityRuntimeCapabilities
}

export interface UnitySceneSnapshotDto {
  lightingTemplate?: import('@/scene-core/model/lightingTemplate').ProjectedLighting
  vegetation?: VegetationSystemDefinition | null
  /** 固定发布以轻量模型外壳开启播放器驱动的驻留协商。 */
  publicationStreaming?: true
  sceneId: string
  revisionNo: number
  sceneType: 'local3d' | 'gis'
  objects: SceneObject[]
  resources: SceneResource[]
  environment?: { weather: RuntimeWeatherConfig | null; weatherRevision: number }
  geospatial?: UnityGeospatialScene
  streaming?: SceneStreamingConfig
  camera?: UnityCameraConfig
}

export interface UnityPublicationStreamingDelta {
  activateInstanceIds: string[]
  /** 相机范围外的实例退出显示。旧播放器仍将此字段解释为卸载。 */
  releaseInstanceIds: string[]
  /** 请求分别确认显隐和真实挂载，兼容只返回挂载、卸载回执的旧播放器。 */
  reportVisibilityChanges?: true
  pinInstanceIds?: string[]
  ticket: string
  catalog: NonNullable<UnitySessionInitializePayload['publicationResources']>['catalog']
}

export interface UnityPublicationStreamingReceipt {
  mountedInstanceIds: string[]
  unmountedInstanceIds: string[]
  /** 已有实例的显示状态变化，均无需重新安装业务依赖。 */
  shownInstanceIds?: string[]
  hiddenInstanceIds?: string[]
  failedInstanceIds?: string[]
  skippedInstanceIds?: string[]
}

export interface UnityCameraState extends UnityCameraConfig {
  position: [number, number, number]
  orientation: { heading: number; pitch: number; roll: number }
  fov: number
  near: number
  far: number
  automaticClipping: boolean
}

export interface UnityRequestEnvelope<T = unknown> {
  protocolVersion: typeof UNITY_EDITOR_PROTOCOL_VERSION
  sessionId: string
  sceneId: string
  sceneGeneration: number
  requestId: string
  clientSequence: number
  payload: T
}

export interface UnityResponseEnvelope<T = unknown> {
  protocolVersion: number
  requestId: string
  success: boolean
  payload?: T
  error?: { code: string; message: string; details?: unknown }
}

export interface UnityEventEnvelope<T = unknown> {
  protocolVersion: number
  sessionId: string
  sceneId: string
  sceneGeneration: number
  eventId: string
  type: UnityEditorEventType
  payload: T
}

export type UnityEditorMethod =
  | 'editor.v1.model.preview'
  | 'editor.v1.component.control'
  | 'editor.v1.vegetation.control'
  | 'editor.v1.camera.control'
  | 'editor.v1.firstPerson.control'
  | 'editor.v1.threeMap.control'
  | 'editor.v1.weather.describe'
  | 'editor.v1.weather.apply'
  | 'editor.v1.weather.getState'
  | 'editor.v1.session.initialize'
  | 'editor.v1.scene.loadDraft'
  | 'editor.v1.scene.applyStreamingDelta'
  | 'editor.v1.scene.pickWorldPosition'
  | 'editor.v1.scene.clear'
  | 'editor.v1.object.create'
  | 'editor.v1.object.update'
  | 'editor.v1.object.transform.set'
  | 'editor.v1.transform.flush'
  | 'editor.v1.object.delete'
  | 'editor.v1.selection.set'
  | 'editor.v1.gizmo.mode.set'
  | 'editor.v1.runtime.mode.set'
  | 'editor.v1.interaction.action'

/** 模型管理仅通过业务通道发送离散操作，旋转、缩放和平移由播放器原生输入处理。 */
export type UnityModelPreviewAction =
  | { action: 'load'; url: string; background: string }
  | { action: 'load'; resourceId: string; background: string }
  | { action: 'background'; background: string }
  | { action: 'reset' }
  | { action: 'clear' }

/** 只在进入和退出时发送命令，按键与鼠标继续使用播放器已有输入通道。 */
export type UnityFirstPersonAction = { action: 'enter'; instanceId: string } | { action: 'exit' }

/** 两端播放器共用地图表现快照，动态数据已由现有前端映射转换为可绘制值。 */
export type UnityThreeMapAction =
  | ({ action: 'apply' } & UnityThreeMapSnapshot)
  | { action: 'clear' }
  | { action: 'resetCamera' }

/** 只传递可序列化动作参数；Unity 运行时根据稳定实例编号解析草稿对象。 */
export type UnityInteractionActionDto =
  | { actionType: 'highlightModel'; instanceId: string; enabled: boolean; color?: string }
  | {
      actionType: 'moveCamera'
      instanceId: string
      transitionTime?: number
      smoothFactor?: number
    }
  | {
      actionType: 'switchView'
      viewType?: 'front' | 'side' | 'top'
      transitionTime?: number
    }

export type UnityEditorEventType =
  | 'editor.v1.weather.state.changed'
  | 'editor.v1.runtime.ready'
  | 'editor.v1.scene.progress'
  | 'editor.v1.scene.loaded'
  | 'editor.v1.scene.streamingCandidates'
  | 'editor.v1.scene.failed'
  | 'editor.v1.selection.changed'
  | 'editor.v1.object.interaction'
  | 'editor.v1.component.event'
  | 'editor.v1.transform.preview'
  | 'editor.v1.transform.committed'
  | 'editor.v1.runtime.warning'
  | 'editor.v1.runtime.error'
  | 'editor.v1.runtime.metrics'

export interface UnityRuntimeCapabilities {
  /** 旧播放器可缺失；只有插件版本、光照模式和所需能力均匹配才允许加载烘焙模板。 */
  lighting?: {
    pluginVersion: number
    lightmapsModes: string[]
    supportedCapabilities: string[]
    /** 旧版汇总角度，不能单独用于授权。 */
    geoHeadingDegrees?: number[]
    supportedProfiles?: import('@/scene-core/model/lightingTemplate').LightingProfile[]
  }
  sceneTypes: Array<'local3d' | 'gis'>
  objectTypes: string[]
  gizmoModes: Array<'translate' | 'rotate' | 'scale'>
  features: Record<string, boolean>
}
