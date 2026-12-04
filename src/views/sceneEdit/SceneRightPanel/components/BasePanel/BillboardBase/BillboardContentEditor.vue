<template>
  <section class="scene-edit-billboard-editor__section">
    <div class="scene-edit-billboard-editor__section-title">内容</div>

    <!--
      每个内容块使用与天气系统一致的分组标题和细分隔线。块内字段只修改父级传入的响应式
      配置草稿，所有持久化写入仍由 BillboardBase 统一防抖提交到 CommandBus。
    -->
    <div
      v-for="(block, blockIndex) in blocks"
      :key="blockIndex"
      class="scene-edit-billboard-editor__block"
    >
      <div class="scene-edit-billboard-editor__block-header">
        <span class="scene-edit-billboard-editor__block-name">
          {{ `${blockIndex + 1}. ${getBlockLabel(block.type)}` }}
        </span>
        <div class="scene-edit-billboard-editor__block-actions">
          <el-tooltip content="上移内容块" placement="top">
            <ScenePropertyButton
              text
              class="scene-edit-property-button--bare-icon"
              :disabled="blockIndex === 0"
              aria-label="上移内容块"
              @click="moveBlock(blockIndex, -1)"
            >
              <el-icon><Top /></el-icon>
            </ScenePropertyButton>
          </el-tooltip>
          <el-tooltip content="下移内容块" placement="top">
            <ScenePropertyButton
              text
              class="scene-edit-property-button--bare-icon"
              :disabled="blockIndex === blocks.length - 1"
              aria-label="下移内容块"
              @click="moveBlock(blockIndex, 1)"
            >
              <el-icon><Bottom /></el-icon>
            </ScenePropertyButton>
          </el-tooltip>
          <el-tooltip content="删除内容块" placement="top">
            <ScenePropertyButton
              text
              class="scene-edit-property-button--bare-icon is-danger"
              :disabled="blocks.length <= 1"
              aria-label="删除内容块"
              @click="removeBlock(blockIndex)"
            >
              <el-icon><Delete /></el-icon>
            </ScenePropertyButton>
          </el-tooltip>
        </div>
      </div>

      <!-- 默认段落关闭但仍保留在配置中；用户可在这里重新打开并叠加到图标中部。 -->
      <ScenePropertyRow label="显示">
        <ScenePropertySwitch v-model="block.visible" @change="emitChanged" />
      </ScenePropertyRow>

      <ScenePropertyRow label="类型" control-fill>
        <ScenePropertySelect
          v-model="block.type"
          @change="onBlockTypeChanged(blockIndex, block.type)"
        >
          <el-option
            v-for="option in blockTypeOptions"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </ScenePropertySelect>
      </ScenePropertyRow>
      <!--
        严格复用二维组件属性面板的六按钮对齐控件。前三项设置左右方向，后三项设置上下方向；
        动作同时清除对应轴的手动偏移，使点击后得到精确对齐，再通过下方位置输入继续微调。
      -->
      <SceneWidgetAlignControl :actions="blockAlignActions[blockIndex] ?? []" />
      <!--
        位置沿用参考面板的 X/Y 双数字输入。坐标表示相对当前自动排版结果的画布像素偏移，
        文字、图片和其他内容块共用同一协议，避免在不同类型分支中复制位置状态。
      -->
      <ScenePropertyRow label="位置" class="scene-edit-billboard-editor__position-row">
        <div
          class="scene-edit-billboard-editor__double-number scene-edit-billboard-editor__double-number--position"
        >
          <ScenePropertyNumberInput
            :model-value="block.position?.[0] ?? 0"
            prefix="X"
            :min="positionRange.min"
            :max="positionRange.max"
            :controls="false"
            @update:model-value="updateBlockPosition(blockIndex, 0, $event)"
          />
          <ScenePropertyNumberInput
            :model-value="block.position?.[1] ?? 0"
            prefix="Y"
            :min="positionRange.min"
            :max="positionRange.max"
            :controls="false"
            @update:model-value="updateBlockPosition(blockIndex, 1, $event)"
          />
        </div>
      </ScenePropertyRow>

      <!-- 文本块允许一个段落内保留多个不同样式片段，适合标题强调与数据高亮。 -->
      <template v-if="isTextBlock(block)">
        <!-- 标题和段落单独暴露文本区域宽度；标签仍保持单行自适应，不复用该字段。 -->
        <ScenePropertyRow
          v-if="isTextWidthEditableBlock(block)"
          class="scene-edit-billboard-editor__text-width-row"
          label="文本宽度"
          control-fill
        >
          <ScenePropertyNumberInput
            :model-value="block.textWidth ?? textWidthRange.min"
            :min="textWidthRange.min"
            :max="textWidthRange.max"
            :controls="false"
            placeholder="宽度（0=自动）"
            @update:model-value="updateTextWidth(blockIndex, $event)"
          />
        </ScenePropertyRow>
        <div
          v-for="(run, runIndex) in block.runs"
          :key="runIndex"
          class="scene-edit-billboard-editor__run"
        >
          <div class="scene-edit-billboard-editor__run-header">
            <span>{{ `文本 ${runIndex + 1}` }}</span>
            <el-tooltip v-if="(block.runs?.length ?? 0) > 1" content="删除文本片段" placement="top">
              <ScenePropertyButton
                text
                class="scene-edit-property-button--bare-icon is-danger"
                aria-label="删除文本片段"
                @click="removeRun(blockIndex, runIndex)"
              >
                <el-icon><Delete /></el-icon>
              </ScenePropertyButton>
            </el-tooltip>
          </div>
          <ScenePropertyRow label="文本内容" control-fill>
            <ScenePropertyInput
              v-model="run.text"
              type="textarea"
              :rows="3"
              resize="vertical"
              placeholder="输入文本内容"
              @input="emitChanged"
            />
          </ScenePropertyRow>
          <ScenePropertyRow label="字号" control-fill>
            <ScenePropertyNumberInput
              v-model="run.fontSize"
              :min="12"
              :max="96"
              :controls="false"
              @change="emitChanged"
            />
          </ScenePropertyRow>
          <ScenePropertyRow label="文字颜色">
            <ScenePropertyColorPicker
              v-model="run.color"
              variant="swatch"
              label="文字颜色"
              :predefine="colorPickerOptions"
              @change="emitChanged"
            />
          </ScenePropertyRow>
          <ScenePropertyRow label="字体样式">
            <!--
              B、I、U 是编辑器通用的字体样式图标，不需要额外下载图标集。按钮只显示图形语义，
              中文名称通过 tooltip 和 aria-label 提供，选中状态通过 aria-pressed 同步给辅助技术。
            -->
            <div
              class="scene-edit-billboard-editor__text-style-buttons"
              role="group"
              aria-label="字体样式"
            >
              <el-tooltip
                v-for="option in textStyleOptions"
                :key="option.value"
                :content="option.label"
                placement="top"
              >
                <ScenePropertyButton
                  native-type="button"
                  class="scene-edit-billboard-editor__text-style-button"
                  :class="{ 'is-active': isTextStyleActive(run, option.value) }"
                  :aria-label="option.label"
                  :aria-pressed="isTextStyleActive(run, option.value)"
                  @click="toggleRunTextStyle(run, option.value)"
                >
                  <span
                    class="scene-edit-billboard-editor__text-style-icon"
                    :class="`scene-edit-billboard-editor__text-style-icon--${option.value}`"
                    aria-hidden="true"
                  >
                    {{ option.icon }}
                  </span>
                </ScenePropertyButton>
              </el-tooltip>
            </div>
          </ScenePropertyRow>
          <ScenePropertyRow label="字间距" control-fill>
            <ScenePropertyNumberInput
              v-model="run.letterSpacing"
              :min="letterSpacingRange.min"
              :max="letterSpacingRange.max"
              :step="0.5"
              :controls="false"
              @change="emitChanged"
            />
          </ScenePropertyRow>
        </div>
        <ScenePropertyButton
          v-if="block.type === 'label'"
          text
          class="scene-edit-billboard-editor__add-run"
          :disabled="(block.runs?.length ?? 0) >= maxRunCount"
          @click="addRun(blockIndex)"
        >
          <template #icon
            ><el-icon><Plus /></el-icon
          ></template>
          <!-- 标签仍支持添加多个文本片段；标题和段落固定为单个富文本片段，避免误操作改变布局。 -->
          <span class="scene-edit-billboard-editor__add-run-label">添加文本片段</span>
        </ScenePropertyButton>
      </template>

      <!-- 标签在文本属性基础上增加底色与圆角，分割线保留原有兼容配置。 -->
      <template v-if="block.type === 'label'">
        <ScenePropertyRow label="标签背景">
          <ScenePropertyColorPicker
            v-model="block.labelBackground"
            variant="swatch"
            label="标签背景"
            :predefine="colorPickerOptions"
            @change="emitChanged"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="圆角" control-fill>
          <ScenePropertyNumberInput
            v-model="block.labelRadius"
            :min="0"
            :max="32"
            :controls="false"
            @change="emitChanged"
          />
        </ScenePropertyRow>
      </template>

      <!-- 图片块使用上传、颜色、尺寸、裁切和透明度等字段，覆盖用户需要的常用图片属性。 -->
      <template v-if="block.type === 'image'">
        <ScenePropertyRow label="图片">
          <!-- 图片块与背景图共享资源市场入口，禁止把手工地址或本地临时地址写入场景配置。 -->
          <ScenePropertyImageResourcePicker
            :model-value="block.imageSrc ?? ''"
            v-model:resource-key="block.imageResourceKey"
            @update:model-value="updateImageSource(blockIndex, $event)"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="颜色">
          <!-- 白色为中性色；非白色会保留原图明暗与透明细节后进行乘法着色。 -->
          <ScenePropertyColorPicker
            v-model="block.imageColor"
            variant="swatch"
            label="图片颜色"
            :predefine="colorPickerOptions"
            @change="emitChanged"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="自发光">
          <!-- 自发光使用 0～1 的屏幕混合强度，默认关闭；透明留白不会参与发光。 -->
          <div class="scene-edit-billboard-editor__slider-field">
            <ScenePropertySlider
              v-model="block.imageEmissive"
              :min="imageEmissiveRange.min"
              :max="imageEmissiveRange.max"
              :step="0.01"
              :show-tooltip="false"
              @input="emitChanged"
              @change="emitChanged"
            />
            <ScenePropertyNumberInput
              v-model="block.imageEmissive"
              :min="imageEmissiveRange.min"
              :max="imageEmissiveRange.max"
              :step="0.01"
              :controls="false"
              @change="emitChanged"
            />
          </div>
        </ScenePropertyRow>
        <ScenePropertyRow label="自发光颜色">
          <!-- 自发光颜色独立于图片基础颜色，使用同一套透明 Alpha 遮罩叠加到图标本体。 -->
          <ScenePropertyColorPicker
            v-model="block.imageEmissiveColor"
            variant="swatch"
            label="自发光颜色"
            :predefine="colorPickerOptions"
            @change="emitChanged"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="尺寸">
          <div class="scene-edit-billboard-editor__double-number">
            <ScenePropertyNumberInput
              v-model="block.imageWidth"
              :min="0"
              :max="maxImageSize"
              :controls="false"
              placeholder="宽度（0=自适应）"
              @change="emitChanged"
            />
            <ScenePropertyNumberInput
              v-model="block.imageHeight"
              :min="0"
              :max="maxImageSize"
              :controls="false"
              placeholder="高度（0=等比）"
              @change="emitChanged"
            />
          </div>
        </ScenePropertyRow>
        <ScenePropertyRow label="适配" control-fill>
          <ScenePropertySelect v-model="block.imageFit" @change="emitChanged">
            <el-option label="等比完整" value="contain" />
            <el-option label="裁切填充" value="cover" />
            <el-option label="拉伸填满" value="stretch" />
          </ScenePropertySelect>
        </ScenePropertyRow>
        <ScenePropertyRow label="透明度">
          <div class="scene-edit-billboard-editor__slider-field">
            <ScenePropertySlider
              v-model="block.imageOpacity"
              :min="0"
              :max="1"
              :step="0.01"
              :show-tooltip="false"
              @input="emitChanged"
              @change="emitChanged"
            />
            <ScenePropertyNumberInput
              v-model="block.imageOpacity"
              :min="0"
              :max="1"
              :step="0.01"
              :controls="false"
              @change="emitChanged"
            />
          </div>
        </ScenePropertyRow>
        <ScenePropertyRow label="圆角" control-fill>
          <ScenePropertyNumberInput
            v-model="block.imageRadius"
            :min="0"
            :max="256"
            :controls="false"
            @change="emitChanged"
          />
        </ScenePropertyRow>
      </template>

      <template v-if="block.type === 'divider'">
        <ScenePropertyRow label="线条颜色">
          <ScenePropertyColorPicker
            v-model="block.dividerColor"
            variant="swatch"
            label="线条颜色"
            :predefine="colorPickerOptions"
            @change="emitChanged"
          />
        </ScenePropertyRow>
        <ScenePropertyRow label="线条粗细" control-fill>
          <ScenePropertyNumberInput
            v-model="block.dividerWidth"
            :min="1"
            :max="8"
            :controls="false"
            @change="emitChanged"
          />
        </ScenePropertyRow>
      </template>
    </div>

    <div class="scene-edit-billboard-editor__add-blocks">
      <ScenePropertyButton
        width="100%"
        :disabled="blocks.length >= maxBlockCount"
        @click="addTextBlock"
      >
        <template #icon
          ><el-icon><Plus /></el-icon
        ></template>
        添加文本
      </ScenePropertyButton>
      <ScenePropertyButton
        width="100%"
        :disabled="blocks.length >= maxBlockCount"
        @click="addImageBlock"
      >
        <template #icon
          ><el-icon><Picture /></el-icon
        ></template>
        添加图片
      </ScenePropertyButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Bottom, Delete, Picture, Plus, Top } from '@element-plus/icons-vue'
import ScenePropertyButton from '@/components/ScenePropertyButton/index.vue'
import ScenePropertyColorPicker from '../../PropertyControls/ScenePropertyColorPicker/index.vue'
import ScenePropertyInput from '../../PropertyControls/ScenePropertyInput/index.vue'
import ScenePropertyNumberInput from '../../PropertyControls/ScenePropertyNumberInput/index.vue'
import ScenePropertyRow from '../../PropertyControls/ScenePropertyRow/index.vue'
import ScenePropertySlider from '../../PropertyControls/ScenePropertySlider/index.vue'
import ScenePropertySwitch from '../../PropertyControls/ScenePropertySwitch/index.vue'
import SceneWidgetAlignControl from '../../PropertyControls/SceneWidgetAlignControl/index.vue'
import ScenePropertyImageResourcePicker from '../../PropertyControls/ScenePropertyImageResourcePicker/index.vue'
import ScenePropertySelect from '@/components/ScenePropertySelect/index.vue'
import {
  BILLBOARD_ADDED_IMAGE_DEFAULT_HEIGHT,
  BILLBOARD_ADDED_IMAGE_DEFAULT_WIDTH,
  BILLBOARD_CONTENT_POSITION_RANGE,
  BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR,
  BILLBOARD_DEFAULT_PARAGRAPH_FONT_SIZE,
  BILLBOARD_DEFAULT_TITLE_FONT_SIZE,
  BILLBOARD_IMAGE_EMISSIVE_RANGE,
  BILLBOARD_LETTER_SPACING_RANGE,
  BILLBOARD_MAX_BLOCK_COUNT,
  BILLBOARD_MAX_IMAGE_SIZE,
  BILLBOARD_MAX_RUN_COUNT,
  BILLBOARD_TEXT_WIDTH_RANGE,
} from '@/scene-platform/core/billboard'
import type { BillboardContentBlock, BillboardTextRun } from '@/scene-platform'

const props = defineProps<{
  /** 父级持有的响应式内容块，子组件只在 UI 交互边界修改该草稿。 */
  blocks: BillboardContentBlock[]
  /** 项目预设颜色由父级注入，保证看板与其他属性面板使用同一色板。 */
  colorPickerOptions: string[]
}>()

const emit = defineEmits<{
  /** 任意字段变动后通知父级走既有 350ms 防抖与 CommandBus 提交。 */
  (event: 'changed'): void
}>()

const maxBlockCount = BILLBOARD_MAX_BLOCK_COUNT
const maxRunCount = BILLBOARD_MAX_RUN_COUNT
const maxImageSize = BILLBOARD_MAX_IMAGE_SIZE
const letterSpacingRange = BILLBOARD_LETTER_SPACING_RANGE
/** 图片自发光控件与领域层共用 0～1 范围，避免滑块和保存归一化产生不同结果。 */
const imageEmissiveRange = BILLBOARD_IMAGE_EMISSIVE_RANGE
/** 标题/段落宽度输入与领域归一化共用同一范围，0 表示自动适配看板内容区。 */
const textWidthRange = BILLBOARD_TEXT_WIDTH_RANGE
/** 位置输入与领域归一化共用同一范围，避免表单值提交后被静默改写。 */
const positionRange = BILLBOARD_CONTENT_POSITION_RANGE
const blockTypeOptions = [
  { label: '标题', value: 'title' },
  { label: '段落', value: 'paragraph' },
  { label: '标签', value: 'label' },
  { label: '图片', value: 'image' },
  { label: '分割线', value: 'divider' },
] as const

/**
 * 字体样式按钮使用编辑器行业通用的 B、I、U 字形图标。选项在模块初始化阶段只创建一次，
 * 多个文本片段共享同一只读数组，避免属性输入过程中重复分配按钮配置。
 */
const textStyleOptions = [
  { value: 'bold', label: '粗体', icon: 'B' },
  { value: 'italic', label: '斜体', icon: 'I' },
  { value: 'underline', label: '下划线', icon: 'U' },
] as const
type TextStyleOption = (typeof textStyleOptions)[number]['value']
/** 判断块是否承载文本片段，图片与分割线没有 runs 字段。 */
const isTextBlock = (block: BillboardContentBlock): boolean =>
  block.type === 'title' || block.type === 'paragraph' || block.type === 'label'
/** 只有标题和段落需要可调文本区域；标签是单行药丸，不显示宽度输入避免产生歧义。 */
const isTextWidthEditableBlock = (block: BillboardContentBlock): boolean =>
  block.type === 'title' || block.type === 'paragraph'

/** 统一创建可编辑文本片段，字段与领域层归一化默认值一一对应。 */
const createTextRun = (text = ''): BillboardTextRun => ({
  text,
  color: '#FFFFFF',
  /** 新增文本默认沿用 120×150 图标版的紧凑段落字号。 */
  fontSize: BILLBOARD_DEFAULT_PARAGRAPH_FONT_SIZE,
  fontWeight: 'normal',
  fontStyle: 'normal',
  textDecoration: 'none',
  letterSpacing: 0,
})

/**
 * 按领域字段读取字体按钮选中态。集中判断可保证按钮视觉、aria-pressed 与实际保存值始终一致，
 * 并兼容旧场景中 fontStyle、textDecoration 尚未补齐的可选字段。
 */
const isTextStyleActive = (run: BillboardTextRun, style: TextStyleOption): boolean => {
  if (style === 'bold') return run.fontWeight === 'bold'
  if (style === 'italic') return run.fontStyle === 'italic'
  return run.textDecoration === 'underline'
}

/**
 * 切换单个文本片段的字体样式。三个动作只修改各自字段，因此粗体、斜体、下划线可以组合；
 * 每次点击仍复用父级既有防抖提交流程，避免绕过命令总线或增加重复场景更新。
 */
const toggleRunTextStyle = (run: BillboardTextRun, style: TextStyleOption) => {
  if (style === 'bold') {
    run.fontWeight = run.fontWeight === 'bold' ? 'normal' : 'bold'
  } else if (style === 'italic') {
    run.fontStyle = run.fontStyle === 'italic' ? 'normal' : 'italic'
  } else {
    run.textDecoration = run.textDecoration === 'underline' ? 'none' : 'underline'
  }
  emitChanged()
}

/** 让块标题随类型同步变化，避免用户在折叠状态下无法识别内容类型。 */
const getBlockLabel = (type: BillboardContentBlock['type']): string =>
  blockTypeOptions.find((option) => option.value === type)?.label ?? '内容'

/** 切换内容类型时补齐该类型必需字段，旧字段保留但不会参与对应类型的渲染。 */
const onBlockTypeChanged = (blockIndex: number, type: BillboardContentBlock['type']) => {
  const block = props.blocks[blockIndex]
  if (!block) return

  block.type = type
  /** 历史块缺失可见性字段时按可见兼容；切换类型也不继承默认段落的隐藏状态。 */
  block.visible ??= true
  /** 切换类型不改变用户已设置的位置；旧草稿缺失字段时只补零偏移。 */
  block.position ??= [0, 0]
  /** 旧草稿没有纵向对齐字段时补 auto，保持原有流式排版，不强制改变画面。 */
  block.verticalAlign ??= 'auto'
  /** 标题和段落的宽度字段缺失时补为自动值；标签、图片和分割线不写入该字段。 */
  if (isTextWidthEditableBlock(block)) block.textWidth ??= textWidthRange.min
  if (isTextBlock(block)) {
    block.align = type === 'title' ? 'center' : 'left'
    if (!block.runs?.length) {
      block.runs = [
        createTextRun(type === 'title' ? '标题' : type === 'label' ? '标签' : '请输入文本内容'),
      ]
    }
    if (type === 'title') {
      Object.assign(block.runs[0], {
        fontSize: BILLBOARD_DEFAULT_TITLE_FONT_SIZE,
        fontWeight: 'bold',
      })
    }
    if (type === 'paragraph') {
      Object.assign(block.runs[0], {
        fontSize: BILLBOARD_DEFAULT_PARAGRAPH_FONT_SIZE,
        fontWeight: 'normal',
      })
    }
    if (type === 'label') {
      block.labelBackground ??= '#333333'
      block.labelRadius ??= 4
    }
  } else if (type === 'image') {
    Object.assign(block, {
      align: 'center',
      imageSrc: block.imageSrc ?? '',
      imageColor: block.imageColor ?? '#FFFFFF',
      /** 历史图片块没有自发光字段时补 0，确保控件显示为关闭且不改变旧画面。 */
      imageEmissive: block.imageEmissive ?? imageEmissiveRange.min,
      /** 历史图片块缺少自发光颜色时使用白色，保持仅增强亮度的原有观感。 */
      imageEmissiveColor: block.imageEmissiveColor ?? BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR,
      imageFit: block.imageFit ?? 'contain',
      imageWidth: block.imageWidth ?? 0,
      imageHeight: block.imageHeight ?? 0,
      imageOpacity: block.imageOpacity ?? 1,
      imageRadius: block.imageRadius ?? 0,
    })
  } else {
    Object.assign(block, {
      align: 'center',
      dividerColor: block.dividerColor ?? '#CCCCCC',
      dividerWidth: block.dividerWidth ?? 1,
    })
  }
  emitChanged()
}

/** 在列表尾部插入指定内容块；块数上限在 UI 与领域归一化两层共同约束。 */
const addBlock = (block: BillboardContentBlock) => {
  if (props.blocks.length >= maxBlockCount) return
  props.blocks.push(block)
  emitChanged()
}

const addTextBlock = () =>
  addBlock({
    type: 'paragraph',
    visible: true,
    align: 'left',
    verticalAlign: 'auto',
    position: [0, 0],
    /** 新增段落默认自动适配内容区，用户可在属性面板输入固定宽度。 */
    textWidth: textWidthRange.min,
    runs: [createTextRun('请输入文本内容')],
  })

const addImageBlock = () =>
  addBlock({
    type: 'image',
    visible: true,
    align: 'center',
    /** 新增图片默认同时水平、垂直居中，点击后即可在看板中心看到图片。 */
    verticalAlign: 'center',
    position: [0, 0],
    imageSrc: '',
    imageColor: '#FFFFFF',
    /** 新增图片默认关闭自发光；用户可在同一行滑块中按需提高亮度。 */
    imageEmissive: imageEmissiveRange.min,
    /** 新增图片默认白色自发光，启用强度后不会意外改变图标色相。 */
    imageEmissiveColor: BILLBOARD_DEFAULT_IMAGE_EMISSIVE_COLOR,
    imageFit: 'contain',
    /** 新增图片默认采用 100×100，避免 0 值自适应导致小看板中尺寸不可预期。 */
    imageWidth: BILLBOARD_ADDED_IMAGE_DEFAULT_WIDTH,
    imageHeight: BILLBOARD_ADDED_IMAGE_DEFAULT_HEIGHT,
    imageOpacity: 1,
    imageRadius: 0,
  })

/**
 * 更新单个内容块的 X/Y 像素偏移。
 *
 * 数字输入清空时会短暂产生 null，此时不写配置，避免归一化回填零值打断继续输入；有效值原地
 * 写入固定长度元组，保持父级响应式数组和当前输入控件实例稳定。
 */
const updateBlockPosition = (blockIndex: number, axis: 0 | 1, value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  const block = props.blocks[blockIndex]
  if (!block) return
  const position = ensureBlockPosition(block)
  position[axis] = value
  emitChanged()
}

/**
 * 更新标题或段落的文本区域宽度。
 *
 * 清空输入时保留上一次有效值，避免 Element Plus 数字控件的短暂 null 让文本区域突然回到自动
 * 宽度；输入 0 则明确表达自动适配，正数由领域层继续限制在 0～2048 像素。
 */
const updateTextWidth = (blockIndex: number, value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  const block = props.blocks[blockIndex]
  if (!block || !isTextWidthEditableBlock(block)) return
  block.textWidth = value
  emitChanged()
}

/**
 * 所有位置写入共用固定长度元组。集中补默认值可避免六个对齐动作分别创建数组，也保证
 * Vue 响应式系统始终观察同一个 position 引用。
 */
const ensureBlockPosition = (block: BillboardContentBlock): [number, number] =>
  block.position ?? (block.position = [0, 0])

/**
 * 水平快捷对齐写入现有 align 协议，并清除 X 微调值，确保按钮表达的是“精确对齐”。
 * Y 偏移保持不变，避免调整水平方向时破坏用户已完成的纵向位置。
 */
const alignBlockHorizontally = (blockIndex: number, align: BillboardContentBlock['align']) => {
  const block = props.blocks[blockIndex]
  if (!block) return
  block.align = align
  ensureBlockPosition(block)[0] = 0
  emitChanged()
}

/**
 * 纵向快捷对齐写入共享画布可识别的 verticalAlign，并清除 Y 微调值。该字段由核心绘制器
 * 统一消费，因此本地三维场景与地理三维场景不会产生两套位置计算。
 */
const alignBlockVertically = (
  blockIndex: number,
  align: Exclude<NonNullable<BillboardContentBlock['verticalAlign']>, 'auto'>,
) => {
  const block = props.blocks[blockIndex]
  if (!block) return
  block.verticalAlign = align
  ensureBlockPosition(block)[1] = 0
  emitChanged()
}

type BlockAlignAction = {
  key: 'left' | 'h-center' | 'right' | 'top' | 'v-center' | 'bottom'
  label: string
  run: () => void
}

/**
 * 仅在内容块列表结构变化时为每个块创建一组六动作。文字输入、颜色或尺寸更新不会重复
 * 分配回调数组；块重排后按新索引重建，保证按钮始终修改当前可见内容块。
 */
const blockAlignActions = computed<readonly BlockAlignAction[][]>(() =>
  props.blocks.map((_, blockIndex) => [
    { key: 'left', label: '左对齐', run: () => alignBlockHorizontally(blockIndex, 'left') },
    {
      key: 'h-center',
      label: '水平居中',
      run: () => alignBlockHorizontally(blockIndex, 'center'),
    },
    { key: 'right', label: '右对齐', run: () => alignBlockHorizontally(blockIndex, 'right') },
    { key: 'top', label: '顶部对齐', run: () => alignBlockVertically(blockIndex, 'top') },
    {
      key: 'v-center',
      label: '垂直居中',
      run: () => alignBlockVertically(blockIndex, 'center'),
    },
    { key: 'bottom', label: '底部对齐', run: () => alignBlockVertically(blockIndex, 'bottom') },
  ]),
)

/** 通过 splice 原地移动，保持父级 reactive 数组引用稳定，避免重新挂载所有表单控件。 */
const moveBlock = (blockIndex: number, direction: -1 | 1) => {
  const targetIndex = blockIndex + direction
  if (targetIndex < 0 || targetIndex >= props.blocks.length) return
  const [block] = props.blocks.splice(blockIndex, 1)
  props.blocks.splice(targetIndex, 0, block)
  emitChanged()
}

const removeBlock = (blockIndex: number) => {
  if (props.blocks.length <= 1) return
  props.blocks.splice(blockIndex, 1)
  emitChanged()
}

const addRun = (blockIndex: number) => {
  const block = props.blocks[blockIndex]
  if (!block || !isTextBlock(block)) return
  const runs = block.runs ?? (block.runs = [])
  if (runs.length >= maxRunCount) return
  runs.push(createTextRun())
  emitChanged()
}

const removeRun = (blockIndex: number, runIndex: number) => {
  const runs = props.blocks[blockIndex]?.runs
  if (!runs || runs.length <= 1) return
  runs.splice(runIndex, 1)
  emitChanged()
}

/**
 * 图片地址和资源编号都来自资源市场选择控件。控件保证本地文件完成上传和登记后才发出正式
 * URL 与 OSS 编号；此处只处理领域字段边界，并将选择或清除动作纳入父级统一防抖提交。
 */
const updateImageSource = (blockIndex: number, value: string) => {
  const block = props.blocks[blockIndex]
  if (!block || block.type !== 'image') return
  block.imageSrc = String(value).trim()
  if (!block.imageSrc) block.imageResourceKey = undefined
  emitChanged()
}

const emitChanged = () => emit('changed')
</script>

<style scoped lang="scss" src="./billboardContentEditor.scss"></style>
