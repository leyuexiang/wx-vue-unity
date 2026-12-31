<template>
  <div v-if="object && draft && isSupportedObject" :key="object.id" ref="panel" class="scene-edit-property-content">
    <section class="scene-edit-property-section">
      <div class="scene-edit-property-section__header">通用</div>
      <div class="scene-edit-property-section__body">
        <el-alert
          v-if="isEffectivelyLocked"
          class="scene-object-base-panel__lock-tip"
          title="对象已锁定，请先在结构列表中解锁"
          type="warning"
          :closable="false"
          show-icon
        />
        <!-- 基础字段只读当前 SceneStore 快照；每次提交都经命令总线进入本会话撤销历史。 -->
        <ScenePropertyRow label="名称" control-fill>
          <ScenePropertyInput
            v-model.trim="draft.name"
            :disabled="!canEdit"
            @change="commitName"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="实例编号" control-fill>
          <ScenePropertyInput :model-value="object.id" readonly />
        </ScenePropertyRow>
        <ScenePropertyRow v-if="object.asset" label="资产" control-fill>
          <ScenePropertyInput :model-value="assetLabel" readonly />
        </ScenePropertyRow>
        <ScenePropertyRow label="启用">
          <ScenePropertySwitch
            :model-value="draft.visible"
            :disabled="!canEdit"
            @update:model-value="commitVisibility(Boolean($event))"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="可拾取">
          <ScenePropertySwitch
            :model-value="draft.pickable"
            :disabled="!canEdit"
            @update:model-value="commitPickable(Boolean($event))"
          />
        </ScenePropertyRow>
        <!-- 碰撞只针对资源模型，内置几何体使用已有的原生形状。关闭时保留类型，便于重新启用。 -->
        <template v-if="object.type === 'model'">
          <ScenePropertyRow label="启用碰撞">
            <ScenePropertySwitch
              :model-value="modelCollision.enabled"
              :disabled="!canEdit"
              aria-label="启用碰撞"
              @update:model-value="commitModelCollision(Boolean($event), modelCollision.type)"
            />
            <span v-if="!configuredModelCollision" class="scene-object-base-panel__collision-default">资源默认</span>
          </ScenePropertyRow>
          <ScenePropertyRow v-if="modelCollision.enabled" label="碰撞类型" control-fill>
            <ScenePropertyRadioGroup
              :model-value="modelCollision.type"
              :disabled="!canEdit"
              aria-label="碰撞类型"
              @update:model-value="commitModelCollision(true, $event)"
            >
              <el-radio value="box">碰撞盒</el-radio>
              <el-radio value="mesh">网格碰撞</el-radio>
            </ScenePropertyRadioGroup>
          </ScenePropertyRow>
        </template>
        <ScenePropertyRow label="设备编号" control-fill>
          <ScenePropertyInput
            v-model.trim="draft.deviceId"
            :disabled="!canEdit"
            @change="commitDeviceId"
          />
        </ScenePropertyRow>

        <template v-if="object.transform.kind === 'geo'">
          <!-- 经纬高始终写入地理变换字段，不把 WGS84 坐标误解释为本地三轴位置。 -->
          <ScenePropertyRow label="经度" control-fill>
            <ScenePropertyNumberInput
              :model-value="draft.geographicPosition[0]"
              :min="-180"
              :max="180"
              :step="0.0001"
              :precision="6"
              :disabled="!canEdit"
              @update:model-value="setAxis('geographicPosition', 0, $event)"
              @edit-commit="(value, session) => commitAxis('geographicPosition', 0, value, session)"
            />
          </ScenePropertyRow>
          <ScenePropertyRow label="纬度" control-fill>
            <ScenePropertyNumberInput
              :model-value="draft.geographicPosition[1]"
              :min="-90"
              :max="90"
              :step="0.0001"
              :precision="6"
              :disabled="!canEdit"
              @update:model-value="setAxis('geographicPosition', 1, $event)"
              @edit-commit="(value, session) => commitAxis('geographicPosition', 1, value, session)"
            />
          </ScenePropertyRow>
          <ScenePropertyRow label="海拔" control-fill>
            <ScenePropertyNumberInput
              :model-value="draft.geographicPosition[2]"
              :step="0.5"
              :precision="2"
              :disabled="!canEdit"
              @update:model-value="setAxis('geographicPosition', 2, $event)"
              @edit-commit="(value, session) => commitAxis('geographicPosition', 2, value, session)"
            />
          </ScenePropertyRow>
        </template>
        <ScenePropertyRow v-else label="位置">
          <div class="scene-object-base-panel__axes">
            <ScenePropertyNumberInput
              :model-value="draft.position[0]"
              prefix="X"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('position', 0, $event)"
              @edit-commit="(value, session) => commitAxis('position', 0, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.position[1]"
              prefix="Y"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('position', 1, $event)"
              @edit-commit="(value, session) => commitAxis('position', 1, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.position[2]"
              prefix="Z"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('position', 2, $event)"
              @edit-commit="(value, session) => commitAxis('position', 2, value, session)"
            />
          </div>
        </ScenePropertyRow>

        <!-- 看板朝向由相机决定，面板尺寸由外观配置控制。 -->
        <ScenePropertyRow v-if="!object.billboard" label="旋转">
          <div class="scene-object-base-panel__axes">
            <ScenePropertyNumberInput
              :model-value="draft.rotation[0]"
              prefix="X"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('rotation', 0, $event)"
              @edit-commit="(value, session) => commitAxis('rotation', 0, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.rotation[1]"
              prefix="Y"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('rotation', 1, $event)"
              @edit-commit="(value, session) => commitAxis('rotation', 1, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.rotation[2]"
              prefix="Z"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('rotation', 2, $event)"
              @edit-commit="(value, session) => commitAxis('rotation', 2, value, session)"
            />
          </div>
        </ScenePropertyRow>

        <ScenePropertyRow v-if="!object.firstPerson && !object.billboard">
          <template #label>
            <span>缩放</span>
            <button
              type="button"
              class="scene-object-base-panel__scale-lock"
              :aria-label="scaleRatioLocked ? '解锁缩放比例' : '锁定缩放比例'"
              :aria-pressed="scaleRatioLocked"
              @click="scaleRatioLocked = !scaleRatioLocked"
            >
              <el-icon><Lock v-if="scaleRatioLocked" /><Unlock v-else /></el-icon>
            </button>
          </template>
          <div class="scene-object-base-panel__axes">
            <ScenePropertyNumberInput
              :model-value="draft.scale[0]"
              prefix="X"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('scale', 0, $event)"
              @edit-commit="(value, session) => commitAxis('scale', 0, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.scale[1]"
              prefix="Y"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('scale', 1, $event)"
              @edit-commit="(value, session) => commitAxis('scale', 1, value, session)"
            />
            <ScenePropertyNumberInput
              :model-value="draft.scale[2]"
              prefix="Z"
              :step="0.1"
              :disabled="!canEdit"
              @update:model-value="setAxis('scale', 2, $event)"
              @edit-commit="(value, session) => commitAxis('scale', 2, value, session)"
            />
          </div>
        </ScenePropertyRow>
      </div>
    </section>
    <LuaComponentBase v-if="object.type === 'component' && object.component" :key="object.id"
      :object-id="object.id" :config="object.component" :disabled="!canEdit" />
    <BillboardBase v-if="object.billboard && store && commandBus" :key="object.id"
      :config="object.billboard" :object-id="object.id" :store="store" :command-bus="commandBus" :disabled="!canEdit" />
    <section v-if="object.firstPerson" class="scene-edit-property-section">
      <div class="scene-edit-property-section__header">第一人称相机</div>
      <div class="scene-edit-property-section__body">
        <ScenePropertyRow label="启用漫游">
          <ScenePropertySwitch :model-value="object.firstPerson.enabled" :disabled="!canEdit"
            @update:model-value="commitFirstPerson('enabled', Boolean($event))" />
        </ScenePropertyRow>
        <ScenePropertyRow v-for="field in firstPersonNumbers" :key="field.key" :label="field.label" control-fill>
          <ScenePropertyNumberInput :model-value="object.firstPerson[field.key]" :min="field.min" :max="field.max"
            :step="field.step" :precision="field.precision" :disabled="!canEdit"
            @edit-commit="(value, session) => commitFirstPerson(field.key, value, session)" />
        </ScenePropertyRow>
        <ScenePropertyRow label="锁定上下视角">
          <ScenePropertySwitch :model-value="object.firstPerson.lockPitch" :disabled="!canEdit"
            @update:model-value="commitFirstPerson('lockPitch', Boolean($event))" />
        </ScenePropertyRow>
        <ScenePropertyRow label="碰撞检测">
          <ScenePropertySwitch :model-value="object.firstPerson.collisionEnabled" :disabled="!canEdit"
            @update:model-value="commitFirstPerson('collisionEnabled', Boolean($event))" />
        </ScenePropertyRow>
        <el-button v-if="getActiveSceneViewportHost()?.getRuntime().capabilities.editing.firstPerson"
          type="primary" :disabled="!object.visible || object.firstPerson.enabled === false || !!editorSceneOperation"
          @click="openFirstPersonPreview">打开第一人称预览</el-button>
      </div>
    </section>
  </div>

  <el-empty
    v-else-if="object && !isSupportedObject"
    description="此对象类型暂未接入基础属性面板"
  />
  <el-empty v-else description="请选择三维模型" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Lock, Unlock } from '@element-plus/icons-vue'
import { beginEditorSceneOperation, editorSceneOperation, subscribeEditorSceneBeforeOperation } from '@/integrations/scene/editorSceneOperationGate'
import { runConfirmedEditorCommand } from '@/integrations/scene/editorSceneCommandTransaction'
import type { CommandBus, FirstPersonConfig, SceneObject, SceneStore, SceneTransform } from '@/scene-platform'
import { SCENE_FIRST_PERSON_PREVIEW_EVENT } from '@/integrations/scene/sceneFirstPersonAction'
import { getActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import {
  createUpdateObjectExtensionsCommand,
  createUpdateObjectNameCommand,
  createUpdateObjectTransformCommand,
  createUpdateObjectVisibilityCommand,
  createUpdateFirstPersonCommand,
} from '@/scene-platform'
import ScenePropertyInput from '../../PropertyControls/ScenePropertyInput/index.vue'
import ScenePropertyNumberInput from '../../PropertyControls/ScenePropertyNumberInput/index.vue'
import ScenePropertyRadioGroup from '../../PropertyControls/ScenePropertyRadioGroup/index.vue'
import ScenePropertyRow from '../../PropertyControls/ScenePropertyRow/index.vue'
import ScenePropertySwitch from '../../PropertyControls/ScenePropertySwitch/index.vue'
import LuaComponentBase from '../../BasePanel/LuaComponentBase.vue'
import BillboardBase from '../../BasePanel/BillboardBase/index.vue'
import { readModelCollision, type ModelCollisionConfig } from '@/scene-platform/core/modelCollision'

defineOptions({ name: 'SceneObjectBasePanel' })

type AxisValues = [number | null | undefined, number | null | undefined, number | null | undefined]
type AxisField = 'position' | 'geographicPosition' | 'rotation' | 'scale'

interface SceneObjectBaseDraft {
  name: string
  visible: boolean
  pickable: boolean
  deviceId: string
  position: AxisValues
  geographicPosition: AxisValues
  rotation: AxisValues
  scale: AxisValues
}

const props = defineProps<{
  store: SceneStore | null
  commandBus: CommandBus | null
  storeRevision: number
  objectId: string | null
}>()

const draft = ref<SceneObjectBaseDraft | null>(null)
const scaleRatioLocked = ref(false)
const panel = ref<HTMLElement | null>(null)

// 快捷入口可能在数字框仍聚焦时触发保存或回放。沿用控件自身的失焦提交顺序。
const stopBeforeOperation = subscribeEditorSceneBeforeOperation(() => {
  const input = document.activeElement
  if (input instanceof HTMLInputElement && !input.readOnly && panel.value?.contains(input)) input.blur()
})
onBeforeUnmount(stopBeforeOperation)

/** SceneStore 本身不具备 Vue 响应性；父检查器只在对象或选择事件时递增版本号。 */
const object = computed(() => {
  void props.storeRevision
  return props.store && props.objectId ? props.store.getObject(props.objectId) : null
})

const isSupportedObject = computed(() => object.value?.type === 'model' || object.value?.type === 'primitive' ||
  object.value?.type === 'group' || object.value?.type === 'component' || !!object.value?.billboard || (object.value?.type === 'camera' && !!object.value.firstPerson))
const isEffectivelyLocked = computed(() =>
  Boolean(props.store && props.objectId && props.store.isObjectEffectivelyLocked(props.objectId)),
)
const canEdit = computed(() => Boolean(object.value && props.commandBus && !isEffectivelyLocked.value && !editorSceneOperation.value))
// 旧模型没有实例碰撞配置时保持资源原样，第一次启用时才写入默认碰撞盒。
const configuredModelCollision = computed(() => readModelCollision(object.value?.metadata))
const modelCollision = computed<ModelCollisionConfig>(() =>
  configuredModelCollision.value ?? { enabled: false, type: 'box' },
)

// 数值范围与播放器协议一致；角色高度变化时同步更新眼高与胶囊半径上限。
const firstPersonNumbers = computed(() => {
  const height = object.value?.firstPerson?.height ?? 1.8
  return [
    { key: 'height', label: '人物高度', min: 0.5, max: 10, step: 0.1, precision: 2 },
    { key: 'eyeHeight', label: '眼高', min: 0.3, max: height, step: 0.05, precision: 2 },
    { key: 'collisionRadius', label: '碰撞半径', min: 0.05, max: height / 2, step: 0.05, precision: 2 },
    { key: 'moveSpeed', label: '移动速度', min: 0, max: 30, step: 0.1, precision: 2 },
    { key: 'lookSensitivity', label: '旋转灵敏度', min: 0.0001, max: 0.02, step: 0.0001, precision: 4 },
    { key: 'fov', label: '视场角', min: 30, max: 120, step: 1, precision: 0 },
  ] as const
})

const commitFirstPerson = <K extends keyof FirstPersonConfig>(
  key: K, value: FirstPersonConfig[K] | null | undefined, session?: symbol,
) => {
  const current = object.value
  if (!canEdit.value || !current?.firstPerson || value == null || current.firstPerson[key] === value) return
  const field = firstPersonNumbers.value.find(item => item.key === key)
  if (field && (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max)) return
  try {
    // 与起点变换沿用同一命令历史，保存与撤销都以场景对象配置为准。
    props.commandBus!.execute(createUpdateFirstPersonCommand(current.id, { [key]: value }, session))
  } catch (error) {
    reportCommandFailure(error)
  }
}

const openFirstPersonPreview = () => {
  const current = object.value
  if (current?.firstPerson && current.firstPerson.enabled !== false) {
    window.dispatchEvent(new CustomEvent(SCENE_FIRST_PERSON_PREVIEW_EVENT, { detail: current.id }))
  }
}
const assetLabel = computed(() =>
  object.value?.asset ? `${object.value.asset.kind} · ${object.value.asset.id}` : '',
)

const toAxisValues = (value: number | readonly number[]): AxisValues =>
  typeof value === 'number' ? [value, value, value] : [value[0], value[1], value[2]]

/** 每次 Store 修订都从完整领域快照重建表单，防止旧输入覆盖其它命令刚更新的字段。 */
const syncDraftFromObject = (nextObject: SceneObject | null) => {
  if (!nextObject) {
    draft.value = null
    return
  }

  const transform = nextObject.transform
  const metadata = nextObject.metadata ?? {}
  draft.value = {
    name: nextObject.name,
    visible: nextObject.visible,
    pickable: typeof metadata.pickable === 'boolean' ? metadata.pickable : true,
    deviceId: typeof metadata.deviceId === 'string' ? metadata.deviceId : '',
    position: transform.kind === 'local' ? [...transform.position] : [0, 0, 0],
    geographicPosition:
      transform.kind === 'geo'
        ? [transform.longitude, transform.latitude, transform.height]
        : [0, 0, 0],
    rotation:
      transform.kind === 'geo'
        ? [transform.heading, transform.pitch, transform.roll]
        : [...transform.rotation],
    scale: toAxisValues(transform.scale),
  }
}

watch(object, syncDraftFromObject, { immediate: true })
watch(() => props.objectId, () => { scaleRatioLocked.value = false })

const reportCommandFailure = (error: unknown) => {
  ElMessage.error(error instanceof Error ? error.message : '三维属性更新失败')
  syncDraftFromObject(object.value)
}

const commitName = () => {
  const current = object.value
  const nextName = draft.value?.name.trim()
  if (!canEdit.value || !current || !nextName || nextName === current.name) return
  try {
    props.commandBus!.execute(createUpdateObjectNameCommand(current.id, nextName))
  } catch (error) {
    reportCommandFailure(error)
  }
}

const commitVisibility = (visible: boolean) => {
  const current = object.value
  if (!canEdit.value || !current || current.visible === visible) return
  draft.value!.visible = visible
  try {
    props.commandBus!.execute(createUpdateObjectVisibilityCommand(current.id, visible))
  } catch (error) {
    reportCommandFailure(error)
  }
}

/** 可拾取独立保存为实例扩展，锁定只限制属性编辑，不会隐式改写用户设置的拾取状态。 */
const commitExtension = (patch: Record<string, unknown>) => {
  const current = object.value
  if (!canEdit.value || !current) return
  try {
    props.commandBus!.execute(
      createUpdateObjectExtensionsCommand(current.id, { metadata: patch }),
    )
  } catch (error) {
    reportCommandFailure(error)
  }
}

const commitPickable = (pickable: boolean) => {
  if (!draft.value || draft.value.pickable === pickable) return
  draft.value.pickable = pickable
  commitExtension({ pickable })
}

/** 开关与类型共用实例扩展命令，撤销、重做与四包保存均恢复完整碰撞配置。 */
const commitModelCollision = async (enabled: boolean, type: unknown) => {
  const target = object.value
  const host = getActiveSceneViewportHost()
  if (!canEdit.value || target?.type !== 'model' || !host || host.getStore() !== props.store ||
    (type !== 'box' && type !== 'mesh')) return
  const current = modelCollision.value
  if (current.enabled === enabled && current.type === type) return
  let release: (() => void) | undefined
  try {
    // 播放器拒绝不支持的网格时回滚配置和历史，避免将无法重新加载的设置写入场景。
    release = beginEditorSceneOperation('modelCollisionEdit')
    await runConfirmedEditorCommand(host, 'execute', createUpdateObjectExtensionsCommand(target.id, {
      metadata: { modelCollision: { enabled, type } },
    }), () => getActiveSceneViewportHost() === host)
  } catch (error) {
    reportCommandFailure(error)
  } finally {
    release?.()
  }
}

const commitDeviceId = () => {
  if (!draft.value) return
  const current = object.value
  if (!current || current.metadata?.deviceId === draft.value.deviceId) return
  commitExtension({ deviceId: draft.value.deviceId })
}

const setAxis = (field: AxisField, axis: 0 | 1 | 2, value: number | null | undefined) => {
  if (!draft.value) return
  const nextValue = typeof value === 'number' && Number.isFinite(value) ? value : undefined
  draft.value[field][axis] = nextValue
  if (field === 'scale' && scaleRatioLocked.value && nextValue !== undefined) {
    draft.value.scale = [nextValue, nextValue, nextValue]
  }
}

/** 只从本次输入更新一个字段，避免提交其它还在编辑或已被运行端刷新的草稿值。 */
const commitAxis = (
  field: AxisField,
  axis: 0 | 1 | 2,
  value: number | null | undefined,
  mergeSession?: symbol,
) => {
  const current = props.objectId ? props.store?.getObject(props.objectId) : null
  if (!canEdit.value || !current) return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    syncDraftFromObject(current)
    return
  }
  const transform = current.transform
  let nextTransform: SceneTransform
  if (field === 'scale') {
    const scale: [number, number, number] = typeof transform.scale === 'number'
      ? [transform.scale, transform.scale, transform.scale] : [...transform.scale]
    if (scaleRatioLocked.value ? scale.every((item) => item === value) : scale[axis] === value) return
    if (scaleRatioLocked.value) scale.fill(value)
    else scale[axis] = value
    nextTransform = { ...transform, scale }
  } else if (transform.kind === 'geo') {
    if (field === 'position') return
    const key = field === 'rotation'
      ? (['heading', 'pitch', 'roll'] as const)[axis]
      : (['longitude', 'latitude', 'height'] as const)[axis]
    if ((key === 'longitude' && Math.abs(value) > 180) || (key === 'latitude' && Math.abs(value) > 90)) {
      ElMessage.warning('经度范围为 -180 至 180，纬度范围为 -90 至 90')
      syncDraftFromObject(current)
      return
    }
    if (transform[key] === value) return
    nextTransform = { ...transform, [key]: value }
  } else {
    if (field === 'geographicPosition' || transform[field][axis] === value) return
    const values: [number, number, number] = [...transform[field]]
    values[axis] = value
    nextTransform = { ...transform, [field]: values }
  }

  try {
    props.commandBus!.execute(createUpdateObjectTransformCommand(current.id, nextTransform, mergeSession))
  } catch (error) {
    reportCommandFailure(error)
  }
}
</script>

<style scoped lang="scss">
.scene-object-base-panel__axes {
  display: grid;
  width: 100%;
  min-width: 0;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.scene-object-base-panel__scale-lock {
  display: inline-flex;
  align-items: center;
  margin-left: 4px;
  padding: 0;
  border: 0;
  color: inherit;
  background: transparent;
  cursor: pointer;
}

.scene-object-base-panel__lock-tip {
  margin-bottom: 8px;
}

/* 旧实例未覆盖资源碰撞时，在开关旁说明其状态仍来自资产。 */
.scene-object-base-panel__collision-default {
  margin-inline-start: 8px;
  font-size: 12px;
}
</style>
