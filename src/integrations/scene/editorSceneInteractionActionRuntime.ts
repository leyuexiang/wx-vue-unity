import { ACTION_TYPE_ENUM } from '@/enums/scenePanelEnum'
import type { SceneStore } from '@/scene-platform'
import type { SceneRuntime } from '@/scene-platform/runtime/sceneRuntime'
import type { ActionItem } from '@/types/threeScene'
import {
  executeInteractionActionList,
  type InteractionActionExecutionContext,
} from '@/utils/renderScene/interactionActionExecutors'
import { getSceneRuntimeBridge } from '@/utils/renderScene/sceneRuntimeBridge'
import {
  createInteractionLifecycleGuard,
  type ActionCompletion,
} from '@/utils/renderScene/interactionActionSequence'

export interface EditorSceneInteractionActionRuntimePort {
  /** 端口销毁或宿主被替换后返回 false，供等待中的动作及时结束。 */
  isActive?: () => boolean
  /** 二维规则用该入口读取当前会话的三维属性，包括事件改变的临时显隐。 */
  getSceneObject?: SceneStore['getObject']
  dispose?: () => void
  executeActionList: (
    actions: ActionItem[],
    context?: Omit<InteractionActionExecutionContext, 'sceneApi'>,
  ) => ActionCompletion
}

export interface EditorSceneInteractionActionRuntimeOptions {
  getRuntime?: () => SceneRuntime | null
  /** 计时动作按领域实例编号监听场景与配置变化。 */
  getSceneStore?: () => SceneStore | null
  getSceneApi?: () => InteractionActionExecutionContext['sceneApi']
  /** 条件求值可读取当前运行态对象，延时动作仍使用领域仓库校验配置。 */
  getSceneObject?: SceneStore['getObject']
  /** 当前会话可将引擎确认后的显隐同步给三维状态规则。 */
  onSceneObjectVisibilityChanged?: InteractionActionExecutionContext['onSceneObjectVisibilityChanged']
  isActive?: () => boolean
}

/**
 * 交互动作共用一个生命周期端口。
 * 三维对象目标使用当前 Runtime 的稳定编号；二维部件事件继续使用现有旧场景适配器。
 */
export const createEditorSceneInteractionActionRuntimePort = (
  options: EditorSceneInteractionActionRuntimeOptions = {},
): EditorSceneInteractionActionRuntimePort => {
  let disposed = false
  let delayController: AbortController | undefined
  const hasRuntimeGetter = options.getRuntime !== undefined
  const isPortActive = () => !disposed && (options.isActive?.() ?? true)

  return {
    isActive: isPortActive,
    getSceneObject: options.getSceneObject,
    dispose: () => {
      disposed = true
      delayController?.abort()
    },
    executeActionList: (actions, context) => {
      const runtime = options.getRuntime?.() ?? context?.sceneRuntime ?? null
      // 显式提供 Runtime 时禁止回退到旧三维场景；仅二维兼容调用读取旧 sceneApi。
      const sceneApi = options.getSceneApi?.() ??
        (hasRuntimeGetter ? null : getSceneRuntimeBridge().sceneApi)
      const isActive = createInteractionLifecycleGuard(
        () =>
          isPortActive() &&
          (context?.isActive?.() ?? true) &&
          (!options.getRuntime || options.getRuntime() === runtime),
      )

      // 仅在该端口接收计时任务时创建取消信号，普通动作保持原有同步路径。
      const hasDelay = actions?.some((action) => action.actionType === ACTION_TYPE_ENUM.Delay)
      if (hasDelay && !delayController) delayController = new AbortController()
      return executeInteractionActionList(actions ?? [], {
        ...context,
        ...(hasDelay && delayController ? {
          sceneStore: options.getSceneStore?.() ?? context?.sceneStore,
          delaySignals: [...(context?.delaySignals ?? []), delayController.signal],
        } : {}),
        onSceneObjectVisibilityChanged:
          context?.onSceneObjectVisibilityChanged ?? options.onSceneObjectVisibilityChanged,
        sceneApi,
        sceneRuntime: runtime,
        isActive,
      })
    },
  }
}

/** 历史入口继续复用同一端口，保证二维部件动作保留既有场景读取方式。 */
export const createLegacySceneInteractionActionRuntimePort =
  createEditorSceneInteractionActionRuntimePort
