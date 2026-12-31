<template>
  <section class="point-tools panel-block panel-block--figma-divider">
    <details>
      <summary class="panel-title">点位工具</summary>
      <p v-if="!description">正在读取点位声明…</p>
      <p v-else-if="!input" class="error-text">未取得点位声明，请检查当前播放器和脚本版本。</p>
      <template v-else>
        <div class="mapping-actions">
          <ScenePropertyButton v-if="emptyStatic && !multiple" size="small" @click="example">使用示例点位</ScenePropertyButton>
          <ScenePropertyButton size="small" @click="matchNames(fields)">按同名字段绑定</ScenePropertyButton>
          <ScenePropertyButton v-if="bindings.length" size="small" @click="emit('update', [])">
            {{ multiple ? '清除本请求映射' : '解绑并清空点位' }}
          </ScenePropertyButton>
        </div>
        <p>带 * 的字段必填。每行一个点位，最多 1000 行。位置和缩放用 [x, y, z]，旋转用 [x, y, z, w]。位置相对组件原点。</p>
        <p v-if="!hasModel">请在基础页选择模型，绑定数据后才能显示标记。</p>
      </template>
    </details>
    <p v-if="multiple">各请求按行号合并，请保持点位顺序一致。每个目标字段只能绑定一次。</p>
    <p v-if="status?.error" class="error-text" role="alert">{{ status.error }}。已保留上次成功结果。</p>
    <p v-else-if="status?.count != null" role="status">Unity 已接收 {{ status.count }} 个点位</p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ComponentDataBindingRule } from '@/types/data-config'
import { getActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import { pointStatusFor } from '@/integrations/scene/editorSceneDataPollingController'
import { isPointBinding, type LuaInputs } from '@/scene-platform/core/pointData'
import { createCustomObjectBindingRule } from './rightDataPanelBindingHelpers'
import type { BindingOption } from './rightDataPanelConstants'

const props = defineProps<{
  objectId: string
  description?: LuaInputs
  bindings: ComponentDataBindingRule[]
  targets: BindingOption[]
  fields: string[]
  emptyStatic: boolean
  multiple: boolean
}>()
const emit = defineEmits<{ update: [rules: ComponentDataBindingRule[]]; example: [text: string] }>()
const host = getActiveSceneViewportHost()
const input = computed(() => props.description?.dataInputs.find(item => item.id === 'points'))
const hasModel = computed(() => props.description?.boundResources.length ||
  props.description?.properties.find(p => p.id === 'resource_key')?.value)
const status = computed(() => host && pointStatusFor(host).get(props.objectId))

// 只补齐本请求未使用的同名字段，保留手动映射和其它请求已经占用的目标。
function matchNames(fields: string[]) {
  if (!input.value) return
  const available = new Set(props.targets.map(target => target.targetPath))
  const names = new Set(fields)
  const next = props.bindings.map(rule => {
    if (!isPointBinding(rule)) return rule
    available.delete(rule.targetPath)
    const key = rule.targetPath.slice('points.'.length)
    return !rule.sourceField && names.has(key) ? { ...rule, sourceField: key } : rule
  })
  for (const field of input.value.fields) {
    const targetPath = 'points.' + field.id
    if (available.has(targetPath) && (names.has(field.id) || (!names.size && !props.multiple))) {
      next.push({ ...createCustomObjectBindingRule(), targetPath, sourceField: field.id })
    }
  }
  emit('update', next)
}

function example() {
  // 示例仅填充空静态数组，点位出现在拖入位置。
  const row = { id: 'p1', name: '示例点位', entityId: 'device-1', position: [0, 0, 0] }
  emit('example', JSON.stringify([row], null, 2))
  matchNames(Object.keys(row))
}
</script>

<style scoped>
.point-tools summary { cursor: pointer; }
.point-tools p { margin: 8px 0 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; color: var(--scene-edit-text-2); }
.point-tools .error-text { color: var(--el-color-danger); }
.mapping-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
</style>
