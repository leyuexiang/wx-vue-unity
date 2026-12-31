<template>
  <section class="point-runtime-state" aria-label="点位运行状态">
    <div class="point-runtime-state__header"><strong>组件运行状态</strong>
      <!-- 使用属性面板的标准按钮，避免文本按钮悬停时的浅色背景遮住文字。 -->
      <ScenePropertyButton :disabled="loading" @click="refresh">刷新</ScenePropertyButton></div>
    <p v-if="error" role="status">{{ error }}</p>
    <p v-else-if="!state">{{ loading ? '正在读取状态…' : '等待点位组件就绪' }}</p>
    <template v-if="state">
      <ScenePropertyRow label="点位总数">{{ state.data.total }}</ScenePropertyRow>
      <ScenePropertyRow label="告警数">{{ state.data.alarmCount }}</ScenePropertyRow>
      <p class="point-runtime-state__caption">点位运行诊断</p>
      <dl><template v-for="key in diagnosticKeys" :key="key">
        <dt>{{ pointStateFields[key] }}</dt><dd>{{ state.data[key] }}</dd>
      </template></dl>
      <p>最近错误：{{ state.data.lastError || '无' }}</p>
      <p>最近更新时间：{{ new Date(state.updatedAt).toLocaleString() }}</p>
    </template>
    <p class="point-runtime-state__caption">实时状态仅用于当前会话；点位编号与告警详情可在事件规则中取值。</p>
  </section>
</template>
<script setup lang="ts">
import { onBeforeUnmount, shallowRef, ref } from 'vue'
import { subscribeActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import { pointStateFields, type PointStateSnapshot } from '@/scene-platform/core/pointRuntime'
import type { SceneRuntime } from '@/scene-platform/runtime/sceneRuntime'
import ScenePropertyButton from '@/components/ScenePropertyButton/index.vue'
import ScenePropertyRow from '../PropertyControls/ScenePropertyRow/index.vue'
const props = defineProps<{ objectId: string }>()
const state = shallowRef<PointStateSnapshot>()
const error = ref(''), loading = ref(false)
const diagnosticKeys = ['ready', 'loading', 'failed', 'inactive', 'unbound', 'limited'] as const
let runtime: SceneRuntime | undefined, revision = 0
let stopEvents: (() => void) | undefined, stopLifecycle: (() => void) | undefined
/** 选择、实例卸载和宿主变化都取消旧查询的回写；状态通过通知更新，不增加轮询。 */
async function refresh() {
  const current = runtime, token = ++revision
  error.value = ''
  if (!current?.getComponentDescription?.(props.objectId)) { loading.value = false; return }
  loading.value = true
  try {
    if (!current.queryComponentState) throw new Error('当前播放器尚未支持点位状态查询')
    await current.queryComponentState(props.objectId)
    if (token === revision) state.value = current.getComponentState?.(props.objectId)
  } catch (cause) {
    if (token === revision) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally { if (token === revision) loading.value = false }
}
const stopHost = subscribeActiveSceneViewportHost(host => {
  ++revision
  stopEvents?.(); stopLifecycle?.()
  runtime = host?.getRuntime()
  state.value = runtime?.getComponentState?.(props.objectId)
  stopEvents = runtime?.subscribeComponentEvent?.(event => {
    if (event.instanceId !== props.objectId || event.eventType !== 'state.changed') return
    state.value = runtime?.getComponentState?.(props.objectId)
    error.value = ''
  })
  stopLifecycle = runtime?.subscribeObjectLifecycle?.(event => {
    if (event.objectId !== props.objectId) return
    if (event.type === 'mounted') void refresh()
    else { ++revision; state.value = undefined; loading.value = false; error.value = '' }
  })
  void refresh()
})
onBeforeUnmount(() => { ++revision; stopHost(); stopEvents?.(); stopLifecycle?.() })
</script>
<style scoped>
.point-runtime-state { margin-bottom: 20px; overflow-wrap: anywhere; }
.point-runtime-state__header { display: flex; justify-content: space-between; align-items: center; }
.point-runtime-state p { font-size: 12px; line-height: 1.6; }
.point-runtime-state__caption { color: var(--scene-edit-text-2); }
dl { display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; font-size: 12px; }
dd { margin: 0; }
</style>
