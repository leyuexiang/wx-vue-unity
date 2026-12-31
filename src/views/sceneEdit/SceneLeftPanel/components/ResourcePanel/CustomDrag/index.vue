<template>
  <div class="scene-edit-resource-content">
    <!-- 搜索入口固定在资源面板顶部，长资源列表只滚动下方内容。 -->
    <div class="scene-edit-resource-search">
      <el-input
        v-model.trim="searchValue"
        @input="handleSearch"
        placeholder="搜索"
        :prefix-icon="Search"
        clearable
      />
    </div>
    <ModelSourceLegend v-if="modelGroups.length" />
    <el-scrollbar class="scene-edit-resource-scroll">
      <div class="scene-edit-resource-groups">
        <el-collapse v-model="activeNames" expand-icon-position="left">
          <el-collapse-item
            :title="item.name"
            :name="item.key"
            v-for="item in collapseList"
            :key="item.key"
          >
            <div class="scene-edit-resource-grid">
              <!-- 两条目录可以共用同一模型文件，卡片按目录编号独立渲染。 -->
              <div
                :draggable="!picker?.picking.value"
                @dragstart="onDragStart($event, base)"
                @dragend="onDragEnd"
                v-for="base in item.children"
                :key="base.resourceId"
                class="scene-edit-resource-card scene-edit-resource-card--model"
                :title="`${base.name} · ${base.uploadSourceLabel}`"
                v-bind="cardProps(base)"
              >
                <!-- 角标挂在缩略图外层，封面加载、回退及拖拽仍使用原有卡片。 -->
                <span class="scene-edit-resource-card__thumbnail" :data-model-source="base.uploadSource">
                  <el-image :src="base.icon || errorImage" draggable="false" alt="" class="scene-edit-resource-card__image">
                    <template #error>
                      <img
                        draggable="false"
                        @dragstart.prevent
                        @drag.prevent
                        :src="errorImage"
                        alt=""
                        class="scene-edit-resource-card__fallback"
                      />
                    </template>
                  </el-image>
                </span>
                <span class="scene-edit-resource-card__name">{{ base.name }}</span>
                <span class="sr-only">上传来源：{{ base.uploadSourceLabel }}</span>
              </div>
            </div>
          </el-collapse-item>
        </el-collapse>
      </div>
    </el-scrollbar>
  </div>
</template>

<script setup lang="ts">
import { Search } from '@element-plus/icons-vue'
import ModelSourceLegend from '../ModelSourceLegend.vue'
import { usePointModelCards } from '../pointModelPicker'
import { setModelCardDragImage } from '../modelCardDragImage'
import errorImage from '@/assets/images/error.png'
import { filterDataList } from '@/utils/utils'
import { loadDim3dModelGroups, type ModelResourceGroup } from '../modelResource'
import { ref, getCurrentInstance, onMounted, onBeforeUnmount } from 'vue'
import { throttle } from 'lodash-es'
import { MITT_ON_KEY_ENUM } from '@/enums/index'
import type { FileModel } from '@/types/threeScene'

const { $eventBus } = getCurrentInstance()?.proxy || {}
const { picker, cardProps } = usePointModelCards()

const searchValue = ref('')

const collapseList = ref<ModelResourceGroup[]>([])
const modelGroups = ref<ModelResourceGroup[]>([])

// 默认展开所有折叠项
const activeNames = ref()

const syncCollapseList = () => {
  collapseList.value = filterDataList(searchValue.value, modelGroups.value) as ModelResourceGroup[]
  activeNames.value = collapseList.value.map((item) => item.key)
}

const loadMyModels = async () => {
  try {
    // 与右侧选择器共用个人目录，保留与系统目录各自的授权范围。
    const groups = await loadDim3dModelGroups('MINE')
    modelGroups.value = groups
    picker?.setGroups('mine', groups)
    syncCollapseList()
  } catch {
    // 权限失败或网关不可用时显示空分组，不回退到旧资源接口，避免混用鉴权体系。
    modelGroups.value = []
    picker?.setGroups('mine', [])
    syncCollapseList()
  }
}

onMounted(() => {
  void loadMyModels()
})

const handleSearch = throttle(() => {
  syncCollapseList()
}, 500)

/** 封面禁止单独起拖，由卡片统一生成拖拽预览并提交该模型。 */
const onDragStart = (event: DragEvent, item: FileModel) => {
  setModelCardDragImage(event)
  $eventBus?.emit(MITT_ON_KEY_ENUM.MODEL_DRAG_START, item)
}

const onDragEnd = () => {
  $eventBus?.emit(MITT_ON_KEY_ENUM.MODEL_DRAG_CANCEL)
}

onBeforeUnmount(() => handleSearch.cancel())
</script>
