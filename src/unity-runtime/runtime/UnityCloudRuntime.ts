import type { SceneDefinition, SceneObject, SceneTransform } from '@/scene-core'
import type { UnityGizmoMode, UnityRuntimeCapabilities } from '@/unity-runtime/protocol/types'
import type { UnityInteractionActionDto } from '@/unity-runtime/protocol/types'
import type { SceneObjectInteractionEvent } from '@/scene-platform/runtime/sceneRuntime'

export interface UnityRuntimeEventMap {
  /** 经租约和顺序检查后的组件通知。 */
  componentEvent: import('@/scene-platform/core/pointRuntime').PointRuntimeNotification
  selectionChanged: { instanceId: string | null }
  objectInteraction: Omit<SceneObjectInteractionEvent, 'objectId'> & { instanceId: string }
  transformPreview: { instanceId: string; transform: SceneTransform }
  /** 手柄产生的提交，即使同一对象另有程序写入在途，也要写入前端历史。 */
  transformCommitted: { instanceId: string; transform: SceneTransform; source?: 'gizmo' }
  sceneProgress: { progress: number; stage?: string }
  sceneLoaded: { sceneId: string }
  /** 播放器本帧期望驻留的完整模型候选集合。 */
  streamingCandidates: { instanceIds: string[] }
  sceneFailed: { code: string; message: string }
  runtimeError: { code: string; message: string; fatal?: boolean }
}

export interface UnityCloudRuntime {
  readonly capabilities: UnityRuntimeCapabilities | null
  connect(): Promise<void>
  disconnect(): Promise<void>
  loadScene(scene: SceneDefinition): Promise<void>
  clearScene(): Promise<void>
  createObject(object: SceneObject): Promise<void>
  updateObject(object: SceneObject, options?: { runtimeOnly?: boolean }): Promise<void>
  deleteObject(instanceId: string): Promise<void>
  setSelection(instanceId: string | null): void
  setGizmoMode(mode: UnityGizmoMode): Promise<void>
  setMode(mode: 'edit' | 'preview'): Promise<void>
  /** 在 Unity 草稿模型上执行相机或临时高亮动作，结果确认后才继续动作序列。 */
  executeInteractionAction?(action: UnityInteractionActionDto): Promise<void>
  on<TKey extends keyof UnityRuntimeEventMap>(
    type: TKey,
    listener: (payload: UnityRuntimeEventMap[TKey]) => void,
  ): () => void
}
