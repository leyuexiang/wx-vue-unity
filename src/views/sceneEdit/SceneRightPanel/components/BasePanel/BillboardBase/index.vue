<template>
  <el-form class="scene-edit-billboard-panel" :disabled="disabled" :inert="disabled" @submit.prevent>
    <!-- 与原面板顺序一致，先提供尺寸和底图，再编辑具体内容块。 -->
    <BillboardAppearanceEditor :appearance="form.appearance" :color-picker-options="PREDEFINE_COLORS" @changed="scheduleCommit" />
    <BillboardContentEditor :blocks="form.content.blocks" :color-picker-options="PREDEFINE_COLORS" @changed="scheduleCommit" />
  </el-form>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { debounce, isEqual } from 'lodash-es'
import { onBeforeUnmount, reactive, watch } from 'vue'
import { PREDEFINE_COLORS } from '@/config/constant'
import { subscribeEditorSceneBeforeOperation } from '@/integrations/scene/editorSceneOperationGate'
import type { BillboardConfig, CommandBus, SceneStore } from '@/scene-platform'
import { normalizeBillboardConfig } from '@/scene-platform/core/billboard'
import { createUpdateBillboardCommand } from '@/scene-platform/commands/updateBillboardCommand'
import BillboardAppearanceEditor from './BillboardAppearanceEditor.vue'
import BillboardContentEditor from './BillboardContentEditor.vue'

const props = defineProps<{
  objectId: string
  config: BillboardConfig
  store: SceneStore
  commandBus: CommandBus
  disabled: boolean
}>()

// 宿主按实例编号挂载组件，暂存编辑只属于当前实例。保存、撤销和切换页签前结算待提交值。
const form = reactive(normalizeBillboardConfig(props.config))
const objectId = props.objectId
const store = props.store
const commandBus = props.commandBus
let mergeSession = Symbol('看板配置')
const syncForm = (config: BillboardConfig) => Object.assign(form, normalizeBillboardConfig(config))
const commit = debounce(() => {
  const current = store.getObject(objectId)?.billboard
  if (!current || store.isObjectEffectivelyLocked(objectId)) return
  const config = normalizeBillboardConfig(form)
  if (isEqual(config, current)) return
  try {
    commandBus.execute(createUpdateBillboardCommand(objectId, config, mergeSession))
  } catch (error) {
    syncForm(current)
    ElMessage.error(error instanceof Error ? error.message : '看板配置更新失败')
  }
}, 350)
const scheduleCommit = () => {
  if (!props.disabled) commit()
}
const stopBeforeOperation = subscribeEditorSceneBeforeOperation(() => {
  commit.flush()
  mergeSession = Symbol('看板配置')
})

// 对象变换也可能生成新的配置引用。只有配置内容真的变化才回填，以免清空正在输入的草稿。
watch(() => props.config, (current, previous) => {
  if (isEqual(current, previous) || isEqual(current, normalizeBillboardConfig(form))) return
  commit.cancel()
  syncForm(current)
})
onBeforeUnmount(() => {
  stopBeforeOperation()
  if (!props.disabled) commit.flush()
  commit.cancel()
})
</script>

<style scoped lang="scss" src="./billboardBase.scss"></style>
