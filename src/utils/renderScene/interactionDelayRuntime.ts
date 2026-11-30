import { getActivePinia } from 'pinia'
import { watch } from 'vue'
import { ACTION_TYPE_ENUM } from '@/enums/scenePanelEnum'
import { getWidgetInteractionSignal } from '@/integrations/scene/widgetRuntime/ports'
import type { SceneStore } from '@/scene-platform'
import { useSceneWidgetStore } from '@/stores/sceneEditStore'
import { getDataConfigRequests, type ComponentDataConfig } from '@/types/data-config'
import type { ActionItem } from '@/types/threeScene'
import { isInteractionDelayMs, MAX_INTERACTION_DELAY_MS } from './interactionDelayConfig'

export interface InteractionDelayContext {
  sceneStore?: SceneStore | null
  sourceObjectId?: string
  sourceWidgetId?: string
  delaySignals?: readonly AbortSignal[]
}

/** 对比绑定与提取配置，滤掉请求回包和交互刷新写入的临时参数。 */
const readBindingConfig = (data: ComponentDataConfig | null | undefined) =>
  getDataConfigRequests(data).map(({ id, request, extractor, bindings, filterFn }) => {
    const input = request.config
    return [
      id, request.type,
      'requestParams' in input ? { ...input, requestParams: undefined } : input,
      extractor, bindings, filterFn,
    ]
  })

/**
 * 只为包含等待的动作链装注册监听。依赖按稳定编号解析，在删除和撤销之间同步失效，
 * 避免后来恢复的同编号目标接收旧动作。未加载的目标由原有按需加载器处理。
 */
export const createInteractionDelayScope = (
  deferredActions: ActionItem[],
  context: InteractionDelayContext,
) => {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const signals = [getWidgetInteractionSignal(), ...(context.delaySignals ?? [])]
  const stop: Array<() => void> = []
  for (const signal of signals) {
    if (signal.aborted) cancel()
    signal.addEventListener('abort', cancel, { once: true })
    stop.push(() => signal.removeEventListener('abort', cancel))
  }

  const sourceObjects = new Set<string>()
  const sourceWidgets = new Set<string>()
  const targetObjects = new Set<string>()
  const targetWidgets = new Set<string>()
  const targetGroups = new Set<string>()
  if (context.sourceObjectId) sourceObjects.add(context.sourceObjectId)
  if (context.sourceWidgetId) sourceWidgets.add(context.sourceWidgetId)
  for (const action of deferredActions) {
    const { actionType, parameterSource, actionTargetUuid, observationTargetUuid } = action
    switch (actionType) {
      case ACTION_TYPE_ENUM.MoveCamera:
        if (observationTargetUuid) targetObjects.add(observationTargetUuid)
        break
      case ACTION_TYPE_ENUM.HighlightModel:
      case ACTION_TYPE_ENUM.ModelVisibility:
        if (actionTargetUuid) targetObjects.add(actionTargetUuid)
        break
      case ACTION_TYPE_ENUM.PassParameters:
      case ACTION_TYPE_ENUM.ModelVisibilityWithValue:
        if (parameterSource) {
          const sources = parameterSource.kind === 'widget' ? sourceWidgets : sourceObjects
          if (parameterSource.id) sources.add(parameterSource.id)
        }
        if (action.parameterTargetKind === 'widget') {
          if (action.actionTargetWidgetIds?.[0]) targetWidgets.add(action.actionTargetWidgetIds[0])
        } else if (actionTargetUuid) {
          targetObjects.add(actionTargetUuid)
        }
        break
      case ACTION_TYPE_ENUM.WidgetVisibility:
        action.actionTargetWidgetGroupIds?.forEach((id) => targetGroups.add(id))
        // 显隐还可同时包含独立部件。
      case ACTION_TYPE_ENUM.WidgetVisibilityWithValue:
      case ACTION_TYPE_ENUM.SetWidgetProperty:
        action.actionTargetWidgetIds?.forEach((id) => targetWidgets.add(id))
        break
    }
  }

  const sceneStore = context.sceneStore
  if (sceneStore) {
    const readObjectConfig = (id: string) => {
      const metadata = sceneStore.getObject(id)?.metadata
      return JSON.stringify([metadata?.interactiveEvent, metadata?.statusList, metadata?.dataConfig, metadata?.deviceId, metadata?.deviceBinding])
    }
    const relevantObjectIds = new Set([...sourceObjects, ...targetObjects])
    const configs = new Map(
      [...relevantObjectIds]
        .filter((id) => sceneStore.getObject(id))
        .map((id) => [id, readObjectConfig(id)]),
    )
    const existing = new Set([...relevantObjectIds].filter((id) => sceneStore.getObject(id)))
    stop.push(sceneStore.subscribe((event) => {
      switch (event.type) {
        case 'sceneLoaded':
          cancel()
          break
        case 'objectRemoved':
          if (existing.has(event.objectId)) cancel()
          break
        case 'objectHierarchyChanged':
          for (const id of existing) {
            if (sceneStore.getObject(id)) continue
            cancel()
            break
          }
          break
        case 'objectUpserted': {
          const config = configs.get(event.object.id)
          if (config !== undefined && config !== readObjectConfig(event.object.id)) cancel()
          break
        }
      }
    }))
  }

  if (getActivePinia() && (sourceWidgets.size || targetWidgets.size || targetGroups.size)) {
    const widgets = useSceneWidgetStore()
    const existing = [...new Set([...sourceWidgets, ...targetWidgets])]
      .filter((id) => widgets.getWidgetById(id))
    const groups = [...targetGroups]
      .filter((id) => widgets.widgetLayerTree.some((node) => node.type === 'group' && node.id === id))
    const readSources = () => JSON.stringify([...sourceWidgets].map((id) => {
      const widget = widgets.getWidgetById(id)?.component
      return widget && [widget.interactiveEvent, widget.statusList, readBindingConfig(widget.dataConfig)]
    }))
    // 同步观察删除，避免同一轮撤销把编号恢复后错过取消。
    stop.push(watch(() => existing.map((id) => widgets.getWidgetById(id)?.component),
      (next, previous) => { if (next.some((widget, index) => widget !== previous[index])) cancel() },
      { flush: 'sync' },
    ))
    stop.push(watch(readSources, cancel, { flush: 'sync' }))
    if (groups.length) {
      stop.push(watch(
        () => groups.some((id) => !widgets.widgetLayerTree.some((node) => node.type === 'group' && node.id === id)),
        (missing) => { if (missing) cancel() },
        { flush: 'sync' },
      ))
    }
  }

  const dispose = () => stop.splice(0).forEach((unsubscribe) => unsubscribe())
  controller.signal.addEventListener('abort', dispose, { once: true })
  if (controller.signal.aborted) dispose()
  return { signal: controller.signal, cancel, dispose }
}

export const waitInteractionDelay = (
  duration: unknown,
  scope: ReturnType<typeof createInteractionDelayScope>,
) => {
  if (!isInteractionDelayMs(duration)) {
    scope.cancel()
    throw new Error('等待动作的时长无效')
  }
  if (scope.signal.aborted) return

  const deadline = Date.now() + duration
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      scope.signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(() => {
      // 页面长时间挂起时撤销过期动作，恢复前台时不补发旧交互。
      if (Date.now() - deadline > MAX_INTERACTION_DELAY_MS) scope.cancel()
      else finish()
    }, duration)
    scope.signal.addEventListener('abort', finish, { once: true })
  })
}
