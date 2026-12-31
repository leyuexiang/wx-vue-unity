import { ACTION_TYPE_ENUM } from '@/enums/scenePanelEnum'
import type { SceneObject, SceneStore, ViewportHost } from '@/scene-platform'
import type { SceneObjectInteractionEvent } from '@/scene-platform/runtime/sceneRuntime'
import type { ConditionBlokList, InteractionEvent } from '@/types/threeScene'
import type { ComponentDataConfig } from '@/types/data-config'
import { evaluateConditionBlock } from '@/utils/renderScene/conditionRuntime'
import {
  createInteractionLifecycleGuard,
  isActionPending,
  runInteractionSequence,
} from '@/utils/renderScene/interactionActionSequence'
import { appLogger } from '@/utils/logger'
import { createEditorSceneInteractionActionRuntimePort } from './editorSceneInteractionActionRuntime'
import {
  getEditorSceneObjectInteractiveEventList,
  getEditorSceneObjectStatusList,
} from './editorSceneInteractionConfigAdapter'

export interface EditorSceneObjectBehaviorRuntime {
  /** 预览切换前先接受引擎已切换模式后到达的首个点击通知。 */
  preparePreview: () => void
  /** 预览模式确认后，评估一次已有三维状态规则。 */
  startPreview: () => Promise<void>
  /** 数据刷新写回 Runtime 前叠加预览显隐，避免请求结果覆盖交互动作的临时状态。 */
  applyPreviewOverridesToSceneObject: (object: SceneObject) => SceneObject
  /** 记录已获引擎确认的临时显隐，二维来源和三维来源共享同一份规则快照。 */
  recordPreviewVisibility: (objectId: string, visible: boolean) => void
  /** 按稳定编号读取叠加了运行数据和临时显隐的对象，供二维联动条件求值。 */
  getSceneObject: SceneStore['getObject']
  /** 记录模型数据并评估状态；已有在途评估时合并最新快照后立即返回，避免请求回流等待自身。 */
  observeSceneObject: (object: SceneObject) => Promise<void>
  /** 流式实例卸载时停止其旧规则和实时数据，保留本次预览的显隐操作。 */
  suspendSceneObject: (objectId: string) => void
  /** 退出预览时取消后续动作并清空状态边沿缓存。 */
  exitPreview: () => void
  /** 释放运行时订阅、会话快照和在途动作。 */
  dispose: () => void
}

export interface EditorSceneObjectBehaviorRuntimeOptions {
  /** 编辑宿主和发布会话都只需提供当前引擎及其领域对象仓库。 */
  getViewportHost: () => Pick<ViewportHost, 'getRuntime' | 'getStore'> | null
}

interface PendingStatusEvaluation {
  latestObject: SceneObject
  rerun: boolean
  sceneGeneration: number
  objectGeneration: number
  promise: Promise<void>
}

interface StatusEvaluationWave {
  /** 同一对象的在途反馈链中每个规则块最多执行一次；跨对象回流仍合并到原对象的在途链。 */
  executedBlocks: Set<string>
  reportedCycle: boolean
}

const getConditionBlocks = (event: InteractionEvent): ConditionBlokList[] =>
  (event.conditionGroupList ?? []).flatMap((group) => group.conditionBlokList ?? [])

const hasDelayAction = (block: ConditionBlokList) =>
  block.actionList?.some((action) => action.actionType === ACTION_TYPE_ENUM.Delay)

/**
 * 三维对象的状态与点击事件运行服务，供编辑预览和固定发布共用。
 * 配置由 SceneObject 元数据持有；实时数据、临时显隐和规则边沿只保存在当前会话。
 */
export const createEditorSceneObjectBehaviorRuntime = (
  options: EditorSceneObjectBehaviorRuntimeOptions,
): EditorSceneObjectBehaviorRuntime => {
  const host = options.getViewportHost()
  const store = host?.getStore() ?? null
  let disposed = false
  let previewActive = false
  let previewEntering = false
  let sceneGeneration = 0
  let previewDelayController = new AbortController()
  const objectGenerationById = new Map<string, number>()
  const objectDelayControllers = new Map<string, AbortController>()
  const runtimeObjects = new Map<string, SceneObject>()
  /** 预览显隐只写引擎；离开预览时按进入前的实时状态恢复，不改领域对象或命令历史。 */
  const previewVisibilitySnapshot = new Map<string, boolean>()
  /** 保存已由交互动作确认的预览显隐，供条件求值和后续数据回写共同读取。 */
  const previewVisibilityOverrides = new Map<string, boolean>()
  const previousStatusMatches = new Map<string, Map<string, boolean>>()
  const pendingStatusByObject = new Map<string, PendingStatusEvaluation>()
  let knownObjectIds = new Set(store?.getScene().objects.map((object) => object.id) ?? [])
  const invalidateObject = (objectId: string) => {
    objectGenerationById.set(objectId, (objectGenerationById.get(objectId) ?? 0) + 1)
    runtimeObjects.delete(objectId)
    previousStatusMatches.delete(objectId)
    pendingStatusByObject.delete(objectId)
    objectDelayControllers.get(objectId)?.abort()
    objectDelayControllers.delete(objectId)
    previewVisibilitySnapshot.delete(objectId)
    previewVisibilityOverrides.delete(objectId)
  }
  const stopRuntimeInteraction = host?.getRuntime().subscribeObjectInteraction?.((event) => {
    if (disposed || (!previewActive && !previewEntering)) return
    void handleObjectInteraction(event)
  })
  const stopStoreSubscription = store?.subscribe((event) => {
    if (event.type === 'sceneLoaded') {
      sceneGeneration += 1
      objectDelayControllers.forEach((controller) => controller.abort())
      objectDelayControllers.clear()
      runtimeObjects.clear()
      previousStatusMatches.clear()
      pendingStatusByObject.clear()
      objectGenerationById.clear()
      knownObjectIds = new Set(event.scene.objects.map((object) => object.id))
      previewVisibilitySnapshot.clear()
      previewVisibilityOverrides.clear()
    } else if (event.type === 'objectRemoved') {
      invalidateObject(event.objectId)
      knownObjectIds.delete(event.objectId)
    } else if (event.type === 'objectUpserted') {
      knownObjectIds.add(event.object.id)
    } else if (event.type === 'objectHierarchyChanged') {
      // 结构面板批次删除及撤销不发布单对象事件；只在批次最终状态比较编号，避免高频数据回写扫描场景。
      const currentIds = new Set(store?.getScene().objects.map((object) => object.id) ?? [])
      for (const id of knownObjectIds) if (!currentIds.has(id)) invalidateObject(id)
      knownObjectIds = currentIds
    }
  })

  const isObjectActive = (
    objectId: string,
    targetSceneGeneration = sceneGeneration,
    targetObjectGeneration = objectGenerationById.get(objectId) ?? 0,
  ) =>
    !disposed &&
    (previewActive || previewEntering) &&
    targetSceneGeneration === sceneGeneration &&
    targetObjectGeneration === (objectGenerationById.get(objectId) ?? 0) &&
    options.getViewportHost() === host &&
    Boolean(store?.getObject(objectId))

  /** 规则读 Store 最新配置，并把轮询器保留的数据集结果合并到当前领域对象快照。 */
  const getCurrentRuntimeObject = (objectId: string, fallback?: SceneObject) => {
    const current = store?.getObject(objectId) ?? fallback ?? null
    if (!current) return null
    const runtimeObject = runtimeObjects.get(objectId)
    const hasVisibilityOverride = previewVisibilityOverrides.has(objectId)
    const pointState = current.component?.componentId === 'point' ? host?.getRuntime().getComponentState?.(objectId) : undefined
    if (!runtimeObject && !hasVisibilityOverride && !pointState) return current
    const runtimeDataConfig = runtimeObject?.metadata?.dataConfig
    return {
      ...current,
      ...(runtimeObject ? { visible: runtimeObject.visible, transform: runtimeObject.transform } : {}),
      ...(hasVisibilityOverride ? { visible: previewVisibilityOverrides.get(objectId)! } : {}),
      metadata: {
        ...(current.metadata ?? {}),
        ...(runtimeDataConfig ? { dataConfig: runtimeDataConfig } : {}),
        ...(pointState ? { $pointState: { ...pointState.data, updatedAt: pointState.updatedAt } } : {}),
      },
    }
  }

  // 跨对象条件也读取当前运行数据，否则规则只能观察到来源对象自己的显隐变化。
  const conditionStore = { getObject: getCurrentRuntimeObject }

  const capturePreviewVisibility = (objectId: string, fallback?: SceneObject) => {
    if (previewVisibilitySnapshot.has(objectId)) return
    const object = store?.getObject(objectId) ?? fallback
    if (!object) return
    const visible = previewVisibilityOverrides.has(objectId)
      ? previewVisibilityOverrides.get(objectId)!
      : runtimeObjects.get(objectId)?.visible ?? object.visible
    previewVisibilitySnapshot.set(objectId, visible)
  }

  const recordPreviewVisibility = (objectId: string, visible: boolean) => {
    if (!previewActive && !previewEntering) return
    const object = getCurrentRuntimeObject(objectId)
    if (!object) return
    previewVisibilityOverrides.set(objectId, visible)
    runtimeObjects.set(objectId, { ...object, visible })
  }

  /** 三维规则复用二维动作执行器；引擎专属高亮和相机动作由三维 Runtime 原生处理。 */
  const executeSupportedActions = (
    objectId: string,
    object: SceneObject,
    actionList: ConditionBlokList['actionList'],
    targetSceneGeneration = sceneGeneration,
    targetObjectGeneration = objectGenerationById.get(objectId) ?? 0,
  ) => {
    if (!actionList?.length || !store || !host) return
    const actions = actionList ?? []
    if (!actions.length) return
    actions.forEach((action) => {
      if (typeof action.actionTargetUuid === 'string') {
        capturePreviewVisibility(action.actionTargetUuid)
      }
    })

    const actionRuntime = createEditorSceneInteractionActionRuntimePort({
      getRuntime: () => options.getViewportHost()?.getRuntime() ?? null,
      getSceneStore: () => store,
      isActive: () => isObjectActive(objectId, targetSceneGeneration, targetObjectGeneration),
    })
    if (actions.some((action) => action.actionType === ACTION_TYPE_ENUM.Delay) && !objectDelayControllers.has(objectId)) {
      objectDelayControllers.set(objectId, new AbortController())
    }
    const objectDelay = objectDelayControllers.get(objectId)
    const result = actionRuntime.executeActionList(actions, {
      sourceObjectId: objectId,
      delaySignals: objectDelay ? [previewDelayController.signal, objectDelay.signal] : [previewDelayController.signal],
      sourceDataConfig: object.metadata?.dataConfig as ComponentDataConfig | null | undefined,
      sourceRuntimeData: object.component?.componentId === 'point' ? {
        $pointState: object.metadata?.$pointState, $pointEvent: object.metadata?.$pointEvent,
      } : undefined,
      onSceneObjectVisibilityChanged: recordPreviewVisibility,
    })
    if (isActionPending(result)) {
      return result.finally(() => actionRuntime.dispose?.())
    }
    actionRuntime.dispose?.()
    return result
  }

  const evaluateBlock = (
    objectId: string,
    object: SceneObject,
    block: ConditionBlokList,
    targetSceneGeneration = sceneGeneration,
    targetObjectGeneration = objectGenerationById.get(objectId) ?? 0,
  ) => {
    if (!store || !evaluateConditionBlock(block, { kind: 'sceneObject', sceneObject: object, store: conditionStore })) return
    return executeSupportedActions(
      objectId,
      object,
      block.actionList,
      targetSceneGeneration,
      targetObjectGeneration,
    )
  }

  /** 只运行与引擎回传触发类型一致的已启用事件，编辑模式选择仍与业务事件隔离。 */
  const handleObjectInteraction = async ({ objectId, eventType, metadata }: SceneObjectInteractionEvent) => {
    const targetSceneGeneration = sceneGeneration
    const targetObjectGeneration = objectGenerationById.get(objectId) ?? 0
    const source = getCurrentRuntimeObject(objectId)
    if (!source || !store || !isObjectActive(objectId, targetSceneGeneration, targetObjectGeneration)) return
    const events = getEditorSceneObjectInteractiveEventList({ store, objectId, legacyEventList: [] })
      .filter((event) => event.isOpen && event.eventType === eventType)
    const isActive = createInteractionLifecycleGuard(() =>
      isObjectActive(objectId, targetSceneGeneration, targetObjectGeneration),
    )
    try {
      await runInteractionSequence(events, (event) => {
        const blocks = getConditionBlocks(event)
        if (blocks.some(hasDelayAction)) {
          // 含等待的事件一次性匹配各条件块，避免计时期间的数据改变同次触发结果。
          const current = getCurrentRuntimeObject(objectId, source)
          if (!current) return
          const context = metadata ? { ...current, metadata: { ...current.metadata, ...metadata } } : current
          const actions = blocks
            .filter((block) => evaluateConditionBlock(block, { kind: 'sceneObject', sceneObject: context, store: conditionStore }))
            .flatMap((block) => block.actionList ?? [])
          return executeSupportedActions(objectId, context, actions, targetSceneGeneration, targetObjectGeneration)
        }
        return runInteractionSequence(blocks, (block) => {
          const current = getCurrentRuntimeObject(objectId, source)
          if (!current) return
          // 省份和点击数据只参与本次规则求值，不能写入地图对象或影响轮询快照。
          const context = metadata ? { ...current, metadata: { ...current.metadata, ...metadata } } : current
          return evaluateBlock(objectId, context, block, targetSceneGeneration, targetObjectGeneration)
        }, isActive)
      }, isActive)
    } catch (error) {
      appLogger.error('EditorSceneObjectBehaviorRuntime', `执行三维${eventType}事件失败`, error)
    }
  }

  /**
   * 只在状态条件从不满足变为满足时执行动作，避免轮询周期内反复提交同一显隐命令。
   * 单对象在途时只保留最后一份数据快照；同一反馈链每个规则块最多执行一次，后续独立变化可重新触发。
   */
  const evaluateObjectStatuses = async (
    object: SceneObject,
    targetSceneGeneration: number,
    targetObjectGeneration: number,
    wave: StatusEvaluationWave,
  ) => {
    if (!store || !previewActive || !isObjectActive(object.id, targetSceneGeneration, targetObjectGeneration)) return
    const current = getCurrentRuntimeObject(object.id, object)
    if (!current) return
    const statusList = getEditorSceneObjectStatusList({ store, objectId: object.id, legacyEventList: [] })
    const previous = previousStatusMatches.get(object.id) ?? new Map<string, boolean>()
    const next = new Map<string, boolean>()
    const triggeredRules: Array<Array<{ block: ConditionBlokList; key: string }>> = []

    statusList.filter((status) => status.isOpen).forEach((status) => {
      const triggeredBlocks: Array<{ block: ConditionBlokList; key: string }> = []
      getConditionBlocks(status).forEach((block) => {
        const key = status.id + ':' + block.id
        const matched = Boolean(evaluateConditionBlock(block, { kind: 'sceneObject', sceneObject: current, store: conditionStore }))
        next.set(key, matched)
        if (matched && previous.get(key) !== true) triggeredBlocks.push({ block, key: JSON.stringify([object.id, status.id, block.id]) })
      })
      if (triggeredBlocks.length) triggeredRules.push(triggeredBlocks)
    })
    previousStatusMatches.set(object.id, next)

    const isActive = createInteractionLifecycleGuard(
      () => previewActive && isObjectActive(object.id, targetSceneGeneration, targetObjectGeneration),
    )
    const claimBlock = (key: string) => {
      if (!wave.executedBlocks.has(key)) {
        wave.executedBlocks.add(key)
        return true
      }
      if (!wave.reportedCycle) {
        wave.reportedCycle = true
        appLogger.warn('EditorSceneObjectBehaviorRuntime', '检测到状态反馈循环，同一反馈链的规则块仅执行一次')
      }
      return false
    }
    await runInteractionSequence(triggeredRules, (blocks) => {
      if (blocks.some(({ block }) => hasDelayAction(block))) {
        // 计时状态使用已提交的条件结果，后续动作参数在等待前统一读取。
        const actions = blocks.filter(({ key }) => claimBlock(key)).flatMap(({ block }) => block.actionList ?? [])
        return executeSupportedActions(object.id, current, actions, targetSceneGeneration, targetObjectGeneration)
      }
      return runInteractionSequence(blocks, ({ block, key }) => {
        if (claimBlock(key)) return evaluateBlock(object.id, current, block, targetSceneGeneration, targetObjectGeneration)
      }, isActive)
    }, isActive)
  }

  const evaluateSceneObjectStatus = (object: SceneObject): Promise<void> => {
    if (disposed || !previewActive) return Promise.resolve()
    const pending = pendingStatusByObject.get(object.id)
    if (pending) {
      pending.latestObject = object
      pending.rerun = true
      // 结果回流可能正被当前动作等待；只登记最新快照，不能再等待同一条状态链而形成相互等待。
      return Promise.resolve()
    }

    // 每个对象独立持有反馈集合，其他对象的慢请求不能阻止该对象下一次独立阈值边沿。
    const wave: StatusEvaluationWave = { executedBlocks: new Set<string>(), reportedCycle: false }
    const entry: PendingStatusEvaluation = {
      latestObject: object,
      rerun: false,
      sceneGeneration,
      objectGeneration: objectGenerationById.get(object.id) ?? 0,
      promise: Promise.resolve(),
    }
    // 先登记再执行，覆盖引擎或请求边界同步回流的情况。
    pendingStatusByObject.set(object.id, entry)
    entry.promise = (async () => {
      do {
        entry.rerun = false
        await evaluateObjectStatuses(entry.latestObject, entry.sceneGeneration, entry.objectGeneration, wave)
      } while (
        entry.rerun &&
        previewActive &&
        !disposed &&
        entry.sceneGeneration === sceneGeneration &&
        entry.objectGeneration === (objectGenerationById.get(object.id) ?? 0)
      )
    })().catch((error) => {
      appLogger.error('EditorSceneObjectBehaviorRuntime', '评估三维状态规则失败', error)
    }).finally(() => {
      if (pendingStatusByObject.get(object.id) === entry) pendingStatusByObject.delete(object.id)
    })
    return entry.promise
  }

  let stopPointState: (() => void) | undefined
  const subscribePointState = () => {
    if (stopPointState) return
    stopPointState = host?.getRuntime().subscribeComponentEvent?.(event => {
      if (event.eventType !== 'state.changed' || !previewActive) return
      const object = getCurrentRuntimeObject(event.instanceId)
      if (object?.component?.componentId === 'point') void evaluateSceneObjectStatus(object)
    })
  }

  return {
    preparePreview: () => {
      if (disposed) return
      if (previewActive || previewEntering) return
      // 首次预览交互可能早于引擎确认完成；在此开启新快照，保留其动作前状态供退出时恢复。
      previewVisibilitySnapshot.clear()
      previewVisibilityOverrides.clear()
      previewEntering = true
      subscribePointState()
    },
    startPreview: async () => {
      if (disposed || !store) return
      previewEntering = false
      previewActive = true
      subscribePointState()
      const objects = store.getScene().objects
      // 不清除进入预览阶段已捕获的目标快照，避免首个提前到达的点击改变恢复基线。
      objects.forEach((object) => capturePreviewVisibility(object.id, object))
      for (const object of objects) {
        // 查询补齐初始状态，后续订阅更新；不在预览进入队列中等待，避免与引擎模式切换互相等待。
        if (object.component?.componentId === 'point')
          void host?.getRuntime().queryComponentState?.(object.id).catch(error => {
            if (isObjectActive(object.id)) appLogger.warn('PointRuntime', '读取组件状态失败', error)
          })
        const statuses = getEditorSceneObjectStatusList({ store, objectId: object.id, legacyEventList: [] })
          .filter((status) => status.isOpen)
        if (!statuses.length) continue
        const work = evaluateSceneObjectStatus(object)
        // 有计时规则的对象独立续跑，进入预览及其余对象的首轮状态不等待计时。
        const hasDelay = statuses.some((status) => getConditionBlocks(status).some(hasDelayAction))
        if (!hasDelay) await work
      }
    },
    applyPreviewOverridesToSceneObject: (object) => {
      if ((!previewActive && !previewEntering) || !previewVisibilityOverrides.has(object.id)) {
        return object
      }
      return { ...object, visible: previewVisibilityOverrides.get(object.id)! }
    },
    recordPreviewVisibility,
    getSceneObject: getCurrentRuntimeObject,
    observeSceneObject: async (object) => {
      if (disposed) return
      runtimeObjects.set(object.id, object)
      if (previewEntering || previewActive) capturePreviewVisibility(object.id, object)
      await evaluateSceneObjectStatus(object)
    },
    suspendSceneObject: (objectId) => {
      const visible = previewVisibilityOverrides.get(objectId)
      const original = previewVisibilitySnapshot.get(objectId)
      invalidateObject(objectId)
      if (visible !== undefined) previewVisibilityOverrides.set(objectId, visible)
      if (original !== undefined) previewVisibilitySnapshot.set(objectId, original)
    },
    exitPreview: () => {
      stopPointState?.(); stopPointState = undefined
      previewActive = false
      previewEntering = false
      // 退出即开启新的状态代次；新预览不能排在旧确认后，也不能继承旧反馈链的执行集合。
      sceneGeneration += 1
      previewDelayController.abort()
      previewDelayController = new AbortController()
      objectDelayControllers.clear()
      pendingStatusByObject.clear()
      previousStatusMatches.clear()
      const visibility = [...previewVisibilitySnapshot]
      previewVisibilitySnapshot.clear()
      previewVisibilityOverrides.clear()
      const runtime = host?.getRuntime()
      visibility.forEach(([objectId, visible]) => {
        const sceneObject = store?.getObject(objectId)
        if (!sceneObject || !runtime) return
        const current = runtimeObjects.get(objectId) ?? sceneObject
        runtimeObjects.set(objectId, { ...current, visible })
        const restoration = runtime.setObjectVisibleAsync
          ? runtime.setObjectVisibleAsync(objectId, visible)
          : Promise.resolve(runtime.setObjectVisible(objectId, visible))
        void restoration.then((applied) => {
          if (!applied) throw new Error('当前三维运行时未接管预览显隐恢复')
        }).catch((error) => {
          appLogger.error('EditorSceneObjectBehaviorRuntime', '恢复预览前模型显隐失败', error)
        })
      })
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      previewActive = false
      previewEntering = false
      previewDelayController.abort()
      objectDelayControllers.clear()
      stopRuntimeInteraction?.()
      stopPointState?.(); stopPointState = undefined
      stopStoreSubscription?.()
      runtimeObjects.clear()
      previousStatusMatches.clear()
      pendingStatusByObject.clear()
      knownObjectIds.clear()
      objectGenerationById.clear()
      previewVisibilitySnapshot.clear()
      previewVisibilityOverrides.clear()
    },
  }
}
