<template>
  <section class="scene-edit-billboard-appearance__section">
    <div class="scene-edit-billboard-appearance__section-title">外观</div>

    <!-- 尺寸直接驱动 Canvas 逻辑像素，Runtime 保持同一 CanvasTexture 引用并仅触发增量重绘。 -->
    <ScenePropertyRow label="面板尺寸">
      <div class="scene-edit-billboard-appearance__double-number">
        <ScenePropertyNumberInput
          v-model="appearance.width"
          :min="minSize"
          :max="maxSize"
          :controls="false"
          placeholder="宽度"
          @input="onPanelSizeInput"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="appearance.height"
          :min="minSize"
          :max="maxSize"
          :controls="false"
          placeholder="高度"
          @input="onPanelSizeInput"
          @change="emitChanged"
        />
      </div>
    </ScenePropertyRow>
    <!-- 距离参数直接写入统一看板协议，由 Three/Cesium Runtime 分别映射为缩放与裁剪能力。 -->
    <ScenePropertyRow label="最大显示距离">
      <ScenePropertyNumberInput
        class="scene-edit-billboard-appearance__maximum-distance"
        v-model="appearance.maximumDisplayDistance"
        :min="1"
        :max="maxDistance"
        :step="10"
        :controls="false"
        @change="emitChanged"
      />
    </ScenePropertyRow>
    <ScenePropertyRow label="近大远小">
      <div class="scene-edit-billboard-appearance__distance-fields">
        <label>
          <span>近距</span>
          <ScenePropertyNumberInput
            v-model="appearance.nearDistance"
            :min="0"
            :max="nearDistanceMaximum"
            :step="10"
            :controls="false"
            @change="emitChanged"
          />
        </label>
        <label>
          <span>远距</span>
          <ScenePropertyNumberInput
            v-model="appearance.farDistance"
            :min="farDistanceMinimum"
            :max="appearance.maximumDisplayDistance"
            :step="10"
            :controls="false"
            @change="emitChanged"
          />
        </label>
        <label>
          <span>近距缩放</span>
          <ScenePropertyNumberInput
            v-model="appearance.nearScale"
            :min="distanceScaleRange.min"
            :max="distanceScaleRange.max"
            :step="0.05"
            :controls="false"
            @change="emitChanged"
          />
        </label>
        <label>
          <span>远距缩放</span>
          <ScenePropertyNumberInput
            v-model="appearance.farScale"
            :min="distanceScaleRange.min"
            :max="distanceScaleRange.max"
            :step="0.05"
            :controls="false"
            @change="emitChanged"
          />
        </label>
      </div>
    </ScenePropertyRow>
    <ScenePropertyRow label="内边距">
      <div class="scene-edit-billboard-appearance__padding-fields">
        <ScenePropertyNumberInput
          v-model="appearance.padding[0]"
          :min="0"
          :max="256"
          :controls="false"
          placeholder="上"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="appearance.padding[1]"
          :min="0"
          :max="256"
          :controls="false"
          placeholder="右"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="appearance.padding[2]"
          :min="0"
          :max="256"
          :controls="false"
          placeholder="下"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="appearance.padding[3]"
          :min="0"
          :max="256"
          :controls="false"
          placeholder="左"
          @change="emitChanged"
        />
      </div>
    </ScenePropertyRow>
    <ScenePropertyRow label="背景颜色">
      <div class="scene-edit-billboard-appearance__background-color">
        <label>
          <ScenePropertySwitch
            v-model="backgroundTransparent"
            @change="onBackgroundTransparentChanged"
          />
          <span>透明</span>
        </label>
        <ScenePropertyColorPicker
          v-if="!backgroundTransparent"
          v-model="appearance.backgroundColor"
          variant="swatch"
          label="背景颜色"
          :predefine="colorPickerOptions"
          @change="emitChanged"
        />
      </div>
    </ScenePropertyRow>
    <ScenePropertyRow label="背景图片">
      <!-- 背景图只接收资源市场正式地址；本地文件由选择控件完成上传和资源登记后再写回。 -->
      <ScenePropertyImageResourcePicker
        v-model="backgroundImage"
        v-model:resource-key="appearance.backgroundImageResourceKey"
        @update:model-value="onBackgroundImageChanged"
      />
    </ScenePropertyRow>
    <ScenePropertyRow v-if="backgroundImage" label="背景图片颜色">
      <!-- 背景图片颜色与内容图片一致：白色保留原图，其他颜色保留明暗和透明细节后着色。 -->
      <ScenePropertyColorPicker
        v-model="backgroundImageColor"
        variant="swatch"
        label="背景图片颜色"
        :predefine="colorPickerOptions"
        @change="emitChanged"
      />
    </ScenePropertyRow>
    <ScenePropertyRow v-if="backgroundImage" label="背景图自发光">
      <!-- 背景图自发光只在图片自身 Alpha 范围内叠加，避免透明区域出现整块亮色。 -->
      <div class="scene-edit-billboard-appearance__slider-field">
        <ScenePropertySlider
          v-model="backgroundImageEmissive"
          :min="imageEmissiveRange.min"
          :max="imageEmissiveRange.max"
          :step="0.01"
          :show-tooltip="false"
          @input="emitChanged"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="backgroundImageEmissive"
          :min="imageEmissiveRange.min"
          :max="imageEmissiveRange.max"
          :step="0.01"
          :controls="false"
          @change="emitChanged"
        />
      </div>
    </ScenePropertyRow>
    <ScenePropertyRow v-if="backgroundImage" label="背景图自发光颜色">
      <!-- 背景图自发光颜色独立保存，避免修改基础着色时连带改变发光色。 -->
      <ScenePropertyColorPicker
        v-model="backgroundImageEmissiveColor"
        variant="swatch"
        label="背景图自发光颜色"
        :predefine="colorPickerOptions"
        @change="emitChanged"
      />
    </ScenePropertyRow>
    <!-- 图片型看板不再提供整体边框编辑项；旧配置中的边框字段仍由领域层兼容读取。 -->
    <ScenePropertyRow label="整体透明度">
      <div class="scene-edit-billboard-appearance__slider-field">
        <ScenePropertySlider
          v-model="appearance.opacity"
          :min="0"
          :max="1"
          :step="0.01"
          :show-tooltip="false"
          @input="emitChanged"
          @change="emitChanged"
        />
        <ScenePropertyNumberInput
          v-model="appearance.opacity"
          :min="0"
          :max="1"
          :step="0.01"
          :controls="false"
          @change="emitChanged"
        />
      </div>
    </ScenePropertyRow>
  </section>
</template>

<script setup lang="ts">
import ScenePropertyColorPicker from '../../PropertyControls/ScenePropertyColorPicker/index.vue'
import ScenePropertyNumberInput from '../../PropertyControls/ScenePropertyNumberInput/index.vue'
import ScenePropertyRow from '../../PropertyControls/ScenePropertyRow/index.vue'
import ScenePropertySlider from '../../PropertyControls/ScenePropertySlider/index.vue'
import ScenePropertySwitch from '../../PropertyControls/ScenePropertySwitch/index.vue'
import ScenePropertyImageResourcePicker from '../../PropertyControls/ScenePropertyImageResourcePicker/index.vue'
import {
  BILLBOARD_DISTANCE_RANGE,
  BILLBOARD_DISTANCE_SCALE_RANGE,
  BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR,
  BILLBOARD_IMAGE_EMISSIVE_RANGE,
  BILLBOARD_MAX_SIZE,
  BILLBOARD_MIN_SIZE,
} from '@/scene-platform/core/billboard'
import type { BillboardAppearance } from '@/scene-platform'
import { computed } from 'vue'

const props = defineProps<{
  /** 父级持有的响应式外观配置；这里只维护字段编辑，不直接访问 SceneStore。 */
  appearance: BillboardAppearance
  /** 项目统一预设色，保证面板与天气系统色板一致。 */
  colorPickerOptions: string[]
}>()

const emit = defineEmits<{
  /** 任何外观字段修改均统一交由父级进行防抖命令提交。 */
  (event: 'changed'): void
}>()

const maxSize = BILLBOARD_MAX_SIZE
/**
 * 尺寸下限必须复用领域层常量，避免表单先接受 60x20、命令归一化时又悄悄改回 64x64。
 * 该值只保证 Canvas 宽高为正数，不限制用户创建紧凑的标签型看板。
 */
const minSize = BILLBOARD_MIN_SIZE
/** 距离控件共用领域层边界，防止 UI 与保存归一化的限制不一致。 */
const maxDistance = BILLBOARD_DISTANCE_RANGE.max
const distanceScaleRange = BILLBOARD_DISTANCE_SCALE_RANGE
/** 背景图自发光控件与内容图片共享 0～1 强度范围。 */
const imageEmissiveRange = BILLBOARD_IMAGE_EMISSIVE_RANGE

/** 保证 UI 输入不会主动制造 near >= far 或 far > maximum 的无效距离区间。 */
const nearDistanceMaximum = computed(() => Math.max(0, props.appearance.maximumDisplayDistance - 1))
const farDistanceMinimum = computed(() =>
  Math.min(props.appearance.maximumDisplayDistance, props.appearance.nearDistance + 1),
)

/**
 * 宽高在输入过程中即触发父级的 350ms 防抖提交，使 CanvasTexture 与 Sprite 世界尺寸同步预览。
 * 空输入和非有限值属于用户尚未完成编辑的中间态，不提交给领域层，避免归一化回填默认尺寸打断输入。
 */
const onPanelSizeInput = (value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  emitChanged()
}

/**
 * 上传控件只接受字符串，领域模型以 null 表示缺少背景图。
 * 在这个边界转换可避免 Runtime 再判断空字符串，也不污染保存快照。
 */
const backgroundImage = computed({
  get: () => props.appearance.backgroundImage ?? '',
  set: (value: string) => {
    props.appearance.backgroundImage = value.trim() || null
  },
})

/**
 * 背景图片颜色缺失时按白色回显，避免历史看板升级后颜色控件出现空值；颜色变化仍由父级统一防抖提交。
 */
const backgroundImageColor = computed({
  get: () => props.appearance.backgroundImageColor ?? '#FFFFFF',
  set: (value: string | null | undefined) => {
    /** 颜色控件清空时可能传 null，统一回退白色，避免空值进入画布合成或触发 trim 异常。 */
    props.appearance.backgroundImageColor =
      typeof value === 'string' && value.trim() ? value.trim() : '#FFFFFF'
  },
})

/**
 * 背景图自发光缺失时回显关闭状态；写入时过滤空值，避免数字控件编辑中间态污染场景配置。
 */
const backgroundImageEmissive = computed({
  get: () => props.appearance.backgroundImageEmissive ?? imageEmissiveRange.min,
  set: (value: number | null | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    props.appearance.backgroundImageEmissive = value
  },
})

/** 背景图自发光颜色缺失时回显白色；独立于背景图基础颜色，支持彩色光晕效果。 */
const backgroundImageEmissiveColor = computed({
  get: () =>
    props.appearance.backgroundImageEmissiveColor ?? BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR,
  set: (value: string | null | undefined) => {
    props.appearance.backgroundImageEmissiveColor =
      typeof value === 'string' && value.trim()
        ? value.trim()
        : BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR
  },
})

/** 背景透明开关只是颜色字段的 UI 投影，不额外引入可持久化状态。 */
const backgroundTransparent = computed({
  get: () => props.appearance.backgroundColor === 'transparent',
  set: (value: boolean) => {
    props.appearance.backgroundColor = value ? 'transparent' : '#0F172A'
  },
})

const onBackgroundTransparentChanged = () => emitChanged()

/** 资源选择、登记成功后的本地上传与清除共用该回调，确保地址与资源编号始终同步。 */
const onBackgroundImageChanged = (url: string) => {
  backgroundImage.value = url
  if (!url.trim()) props.appearance.backgroundImageResourceKey = undefined
  emitChanged()
}

const emitChanged = () => emit('changed')
</script>

<style scoped lang="scss" src="./billboardAppearanceEditor.scss"></style>
