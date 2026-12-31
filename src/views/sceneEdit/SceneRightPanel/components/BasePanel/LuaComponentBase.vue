<template>
  <section class="scene-edit-property-section" :class="{ 'point-base-panel': config.componentId === 'point' }">
    <div class="scene-edit-property-section__header">{{ config.componentId === 'point' ? '点位设置' : '组件设置' }}</div>
    <div class="scene-edit-property-section__body">
      <small v-if="!inputs">正在读取组件属性…</small>
      <el-alert v-else-if="!fields.length" title="该组件没有公开属性" type="info" :closable="false" />
      <PointModelSelect v-if="modelField" :key="revision" :model-value="String(valueOf(modelField))"
        :disabled="disabled" :pending="loading" :builtins="models" @change="chooseModel" />
      <small v-if="catalogError">{{ catalogError }}</small>
      <ScenePropertyRow v-for="field in regularFields" :key="field.id" :label="field.name" control-fill>
        <!-- 场景由宿主注入，不能从业务属性改绑到其他场景。 -->
        <ScenePropertyInput v-if="field.id === 'scene_id'" :model-value="String(field.value)" readonly />
        <ScenePropertySwitch v-else-if="field.kind === 'boolean'" :model-value="Boolean(valueOf(field))"
          :disabled="disabled" @update:model-value="value => commit(field, Boolean(value))" />
        <ScenePropertyNumberInput v-else-if="field.kind === 'number'" :key="revision"
          :model-value="Number(valueOf(field))" :disabled="disabled"
          :min="field.id === 'max_points' ? 1 : 0.0001" :max="1000"
          :precision="field.id === 'max_points' ? 0 : 4" :step="field.id === 'max_points' ? 1 : 0.1"
          @edit-commit="value => commit(field, value)" />
        <el-color-picker v-else-if="field.id.includes('color')" :model-value="String(valueOf(field))"
          color-format="hex" :disabled="disabled" @change="value => commit(field, value || field.default)" />
        <ScenePropertyInput v-else :model-value="String(valueOf(field))" :disabled="disabled"
          @change="(value: string) => commit(field, value)" />
      </ScenePropertyRow>
      <PointColorSettings v-if="colorFields.length" :key="'colors-' + revision" :fields="colorFields"
        :properties="config.properties" :disabled="disabled" @change="commit" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { useLuaComponentInputs } from '../useLuaComponentInputs'
import PointModelSelect from './PointModelSelect.vue'
import PointColorSettings from './PointColorSettings.vue'
import { ElMessage } from 'element-plus'
import { createUpdateLuaComponentCommand, type LuaSceneComponent } from '@/scene-platform'
import type { LuaProperty } from '@/scene-platform/core/pointData'
import { getActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import { runConfirmedEditorCommand } from '@/integrations/scene/editorSceneCommandTransaction'
import { beginEditorSceneOperation } from '@/integrations/scene/editorSceneOperationGate'
import ScenePropertyRow from '../PropertyControls/ScenePropertyRow/index.vue'
import ScenePropertyInput from '../PropertyControls/ScenePropertyInput/index.vue'
import ScenePropertyNumberInput from '../PropertyControls/ScenePropertyNumberInput/index.vue'
import ScenePropertySwitch from '../PropertyControls/ScenePropertySwitch/index.vue'

const props = defineProps<{ objectId: string; config: LuaSceneComponent; disabled: boolean }>()
const host = getActiveSceneViewportHost()
const revision = ref(0)
const models = ref<Array<{ name: string; key: string }>>([])
const loading = ref(false)
const catalogError = ref('')
const inputs = useLuaComponentInputs(props.objectId)
const fields = computed(() => inputs.value?.properties ?? [])
// 点位配色按声明分组，其余脚本属性继续使用通用控件。
const modelField = computed(() => fields.value.find(field => field.id === 'resource_key'))
const colorFields = computed(() => props.config.componentId === 'point'
  ? fields.value.filter(field => /^(?:personnel_color|default_color|alarm_color_\d+)$/.test(field.id)) : [])
const regularFields = computed(() => fields.value.filter(field =>
  field !== modelField.value && !colorFields.value.includes(field)))
const valueOf = (field: LuaProperty) => field.id === 'resource_key' && props.config.resourceIds.length
  ? props.config.resourceIds[0] : props.config.properties[field.id] ?? field.default

watch(() => Boolean(modelField.value), async available => {
  if (!available) return
  catalogError.value = ''
  loading.value = true
  try {
    models.value = await host?.getRuntime().listComponentModels?.() ?? []
  } catch {
    catalogError.value = '播放器内置目录暂不可用，仍可选择左侧资源。'
  } finally { loading.value = false }
}, { immediate: true })

function chooseModel(key: string) {
  if (modelField.value) void commit(modelField.value, key)
}

async function commit(field: LuaProperty, value: unknown) {
  if (!host || host !== getActiveSceneViewportHost() || props.disabled || value === valueOf(field)) return
  if (typeof value !== 'boolean' && typeof value !== 'string' && typeof value !== 'number') {
    revision.value++
    return
  }
  let release: (() => void) | undefined
  try {
    const properties = { ...props.config.properties }
    let resourceIds = props.config.resourceIds
    if (field.id === 'resource_key') {
      // Point 优先取首个绑定资源，选择或清空时同步更新，避免被旧绑定遮蔽。
      const key = String(value).trim()
      if (key && !/^(?:model\/[\w./-]+|unity-resource:\/\/[1-9]\d{0,18})$/.test(key))
        throw new Error('请从模型资源列表重新选择')
      resourceIds = key ? [key] : []
      value = key
    }
    if (value === field.default) delete properties[field.id]
    else properties[field.id] = value as string | boolean | number
    release = beginEditorSceneOperation('componentEdit')
    await runConfirmedEditorCommand(host, 'execute',
      createUpdateLuaComponentCommand(props.objectId, { properties, resourceIds }),
      () => host === getActiveSceneViewportHost())
  } catch (error) {
    revision.value++
    ElMessage.error(error instanceof Error ? error.message : '组件配置未生效')
  } finally { release?.() }
}
</script>

<style scoped>
/* Point 属性名称较长，局部加宽标签列并允许换行，保留输入控件的收缩空间。 */
.point-base-panel :deep(.scene-edit-property-row) { grid-template-columns: minmax(0, 104px) minmax(0, 1fr); }
.point-base-panel :deep(.scene-edit-property-row__label) { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; line-height: 1.5; }
small { display: block; margin-top: 5px; line-height: 1.5; color: var(--el-text-color-secondary); }
</style>
