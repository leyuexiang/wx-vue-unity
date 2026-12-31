<template>
  <div class="point-model">
    <div class="point-model__heading">
      <span>默认模型</span>
      <button v-if="picker" type="button" :disabled="disabled" :aria-pressed="picking"
        @click="picking ? picker.cancel(select) : picker.start(select)">
        <Aim aria-hidden="true" />{{ picking ? '取消选取' : '从左侧选择' }}
      </button>
    </div>
    <ScenePropertySelect width="100%" aria-label="默认模型" :model-value="modelValue" clearable filterable
      :disabled="disabled" :loading="loading && !options.length" :title="selected?.name"
      placeholder="搜索并选择模型" no-data-text="暂无可用模型" no-match-text="没有匹配的模型"
      popper-class="scene-edit-popper point-model-menu" @change="change">
      <template #prefix>
        <img v-if="selected?.icon" :src="selected.icon" alt="" />
        <Box v-else class="point-model__box" aria-hidden="true" />
      </template>
      <el-option-group v-for="group in options" :key="group.label" :label="group.label">
        <el-option v-for="model in group.items" :key="model.key" :label="model.name" :value="model.key"
          :title="[model.name, model.category, model.key].filter(Boolean).join(' · ')">
          <span class="point-model-option">
            <img v-if="model.icon" :src="model.icon" alt="" loading="lazy" />
            <Box v-else aria-hidden="true" />
            <span>{{ model.name }}</span>
            <small>{{ model.category }}</small>
          </span>
        </el-option>
      </el-option-group>
      <el-option v-if="modelValue && !selected" :value="modelValue" :label="loading ? '读取已选模型…' : '原模型不在当前目录'" disabled />
    </ScenePropertySelect>
    <small v-if="picking" role="status">单击左侧模型卡片，按 Esc 取消</small>
    <small v-else-if="!loading && modelValue && !selected" role="status">已保留原绑定，请确认模型是否仍可用。</small>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { Aim, Box } from '@element-plus/icons-vue'
import { usePointModelPicker, type PointModelChoice } from '@/views/sceneEdit/SceneLeftPanel/components/ResourcePanel/pointModelPicker'

const props = defineProps<{ modelValue: string; disabled: boolean; builtins: PointModelChoice[]; pending: boolean }>()
const emit = defineEmits<{ change: [key: string] }>()
const picker = usePointModelPicker()
const picking = computed(() => picker?.picking.value ?? false)
const loading = computed(() => props.pending || picker?.loading.value)
// 已有场景仍可选用内置模型，平台目录和播放器美术包的身份互不混用。
const options = computed(() => [
  ...(picker?.choices.value ?? []),
  { label: '播放器内置', items: props.builtins },
].filter(group => group.items.length))
const selected = computed(() => {
  for (const group of options.value) {
    const match = group.items.find(model => model.key === props.modelValue)
    if (match) return match
  }
})

function select(key: string) {
  if (!props.disabled) emit('change', key)
}
function change(value: unknown) {
  picker?.cancel(select)
  select(typeof value === 'string' ? value : '')
}
// 模型选择只属于本次编辑，锁定、删除、切换组件或离开基础页都不能继续写入旧对象。
watch(() => props.disabled, value => { if (value) picker?.cancel(select) })
watch(picking, (active, _, cleanup) => {
  if (!active) return
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    picker?.cancel(select)
  }
  window.addEventListener('keydown', escape, true)
  cleanup(() => window.removeEventListener('keydown', escape, true))
})
onBeforeUnmount(() => picker?.cancel(select))
</script>

<style scoped>
.point-model { min-width: 0; width: 100%; font-size: 13px; }
.point-model__heading { display: flex; justify-content: space-between; align-items: center; margin-bottom: 7px; }
.point-model__heading button {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 0; color: #70d5c6;
  background: none; border: none; cursor: pointer; font-size: 12px;
}
.point-model__heading button:hover { color: #a4efe4; }
.point-model__heading button:disabled { opacity: .5; cursor: not-allowed; }
.point-model__heading svg { width: 14px; height: 14px; }
.point-model img, .point-model__box, .point-model-option :is(img, svg) {
  width: 20px; height: 20px; object-fit: contain; color: var(--scene-edit-text-2);
}
.point-model > small { display: block; margin-top: 5px; color: var(--scene-edit-text-2); }
.point-model-option { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 8px; }
.point-model-option span, .point-model-option small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.point-model-option small { max-width: 7em; opacity: .65; }
:global(.point-model-menu .el-select-group__title) { color: #70d5c6; font-size: 12px; }
</style>
