import { shallowRef, watch } from 'vue'
import { subscribeActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import type { LuaInputs } from '@/scene-platform/core/pointData'

/** 切换实例或视口时解除旧订阅。声明可能晚于属性面板挂载，实例就绪后重新读取。 */
export function useLuaComponentInputs(id: string | (() => string | undefined)) {
  const inputs = shallowRef<LuaInputs>()
  watch(typeof id === 'string' ? () => id : id, (objectId, _, onCleanup) => {
    inputs.value = undefined
    if (!objectId) return
    let stopEvents: (() => void) | undefined
    const stopHost = subscribeActiveSceneViewportHost(host => {
      stopEvents?.()
      const runtime = host?.getRuntime()
      inputs.value = runtime?.getComponentDescription?.(objectId)
      stopEvents = runtime?.subscribeObjectLifecycle?.(event => {
        if (event.objectId !== objectId) return
        inputs.value = event.type === 'mounted' ? runtime.getComponentDescription?.(objectId) : undefined
      })
    })
    onCleanup(() => { stopEvents?.(); stopHost() })
  }, { immediate: true, flush: 'sync' })
  return inputs
}
