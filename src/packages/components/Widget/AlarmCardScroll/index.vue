<template>
  <div
    ref="viewport"
    class="alarm-card-scroll"
    aria-label="设备告警明细，可拖动或滚轮滚动"
    @pointerdown="startDrag"
    @pointermove="moveDrag"
    @pointerup="stopDrag"
    @pointercancel="stopDrag"
  >
    <div class="alarm-card-scroll__content" :style="{ gap: `${option.cardGap ?? 12}px` }">
      <article
        v-for="(row, index) in option.rows"
        :key="row.id || index"
        class="alarm-card-scroll__card"
        :class="{ 'is-first': index === 0 }"
      >
        <VImage
          class="alarm-card-scroll__severity-icon"
          :option="imageOption(row.severityIconKey)"
        />
        <span class="alarm-card-scroll__device">{{ row.device }}</span>
        <span class="alarm-card-scroll__badge" :class="`is-${row.severity}`">
          {{ severityLabel(row.severity) }}
        </span>
        <span class="alarm-card-scroll__description">{{ row.description }}</span>
        <span class="alarm-card-scroll__category-label">设备分类：</span>
        <span class="alarm-card-scroll__category">{{ row.category }}</span>
        <span class="alarm-card-scroll__location-label">安装位置:</span>
        <span class="alarm-card-scroll__location">{{ row.location }}</span>
        <VImage class="alarm-card-scroll__time-icon" :option="imageOption(row.timeIconKey)" />
        <span class="alarm-card-scroll__time">{{ row.time }}</span>
        <span class="alarm-card-scroll__status" :class="`is-${row.severity}`">{{
          row.status
        }}</span>
      </article>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type Config from './config'
import type { AlarmCardRow } from './config'
import type { ImageOption } from '../Image/config'
import VImage from '../Image/index.vue'

defineOptions({ name: 'VAlarmCardScroll' })
defineProps<{ option: Config['option']; widgetId?: string }>()

const viewport = ref<HTMLElement | null>(null)
const drag = { pointerId: -1, startY: 0, startScrollTop: 0, active: false }
const severityLabel = (value: AlarmCardRow['severity']) =>
  value === 'emergency' ? '紧急' : value === 'severe' ? '严重' : '一般'
const imageOption = (resourceKey: string): ImageOption => ({
  sourceType: 'resource-market',
  resourceKey,
  value: '',
  fit: 'contain',
  shape: 'rectangle',
  borderRadius: 0,
  label: '告警图标',
})

const startDrag = (event: PointerEvent) => {
  if (event.button !== 0 || !viewport.value) return
  drag.pointerId = event.pointerId
  drag.startY = event.clientY
  drag.startScrollTop = viewport.value.scrollTop
  drag.active = true
  viewport.value.setPointerCapture(event.pointerId)
}
const moveDrag = (event: PointerEvent) => {
  if (!drag.active || event.pointerId !== drag.pointerId || !viewport.value) return
  viewport.value.scrollTop = drag.startScrollTop + drag.startY - event.clientY
  if (Math.abs(event.clientY - drag.startY) > 3) event.preventDefault()
}
const stopDrag = (event: PointerEvent) => {
  if (!drag.active || event.pointerId !== drag.pointerId) return
  if (viewport.value?.hasPointerCapture(event.pointerId))
    viewport.value.releasePointerCapture(event.pointerId)
  drag.active = false
  drag.pointerId = -1
}
</script>

<style scoped>
.alarm-card-scroll {
  width: 100%;
  height: 100%;
  overflow: hidden auto;
  overscroll-behavior: contain;
  touch-action: none;
  cursor: grab;
  scrollbar-width: none;
}
.alarm-card-scroll:active {
  cursor: grabbing;
}
.alarm-card-scroll::-webkit-scrollbar {
  display: none;
}
.alarm-card-scroll__content {
  display: flex;
  flex-direction: column;
  padding-bottom: 12px;
}
.alarm-card-scroll__card {
  position: relative;
  box-sizing: border-box;
  flex: none;
  width: 100%;
  height: 153px;
  font-family: inherit;
  color: white;
  background: rgb(52 75 94 / 50%);
  backdrop-filter: blur(3px);
}
.alarm-card-scroll__card.is-first {
  height: 157px;
}
.alarm-card-scroll__card > * {
  position: absolute;
  display: block;
  overflow: hidden;
  text-overflow: clip;
  font-weight: 400;
  white-space: nowrap;
}
.alarm-card-scroll__severity-icon {
  top: 14px;
  left: 12px;
  width: 14px;
  height: 14px;
}
.alarm-card-scroll__device {
  top: 12px;
  left: 30px;
  width: 220px;
  height: 21px;
  font-size: 14px;
  line-height: 21px;
  color: rgb(255 255 255 / 80%);
}
.alarm-card-scroll__badge {
  top: 12px;
  right: 12px;
  box-sizing: border-box;
  min-width: 38px;
  height: 20px;
  padding: 0 5px;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
  border: 1px solid;
  border-radius: 2px;
}
.alarm-card-scroll__badge.is-emergency {
  color: #f07175;
  background: rgb(240 113 117 / 10%);
  border-color: rgb(240 113 117 / 60%);
}
.alarm-card-scroll__badge.is-severe {
  color: #dcaf71;
  background: rgb(220 175 113 / 10%);
  border-color: rgb(220 175 113 / 60%);
}
.alarm-card-scroll__badge.is-normal {
  color: #58cfa8;
  background: rgb(88 207 168 / 10%);
  border-color: rgb(88 207 168 / 60%);
}
.alarm-card-scroll__description {
  top: 48px;
  left: 12px;
  width: calc(100% - 24px);
  height: 21px;
  font-size: 14px;
  line-height: 21px;
}
.alarm-card-scroll__category-label,
.alarm-card-scroll__location-label {
  top: 72px;
  height: 18px;
  font-size: 12px;
  line-height: 18px;
  color: rgb(255 255 255 / 60%);
}
.alarm-card-scroll__category,
.alarm-card-scroll__location {
  top: 89px;
  height: 19px;
  font-size: 13px;
  line-height: 19px;
  color: rgb(255 255 255 / 80%);
}
.alarm-card-scroll__category-label,
.alarm-card-scroll__category {
  left: 12px;
  width: 142px;
}
.alarm-card-scroll__location-label,
.alarm-card-scroll__location {
  left: 186px;
  width: 143px;
}
.alarm-card-scroll__time-icon {
  top: 125px;
  left: 12px;
  width: 14px;
  height: 14px;
}
.alarm-card-scroll__time {
  top: 124px;
  left: 30px;
  width: 100px;
  height: 18px;
  font-size: 12px;
  line-height: 18px;
  color: rgb(255 255 255 / 60%);
}
.alarm-card-scroll__status {
  top: 124px;
  right: 12px;
  height: 18px;
  padding-left: 7px;
  font-size: 12px;
  line-height: 18px;
}
.alarm-card-scroll__status::before {
  position: absolute;
  top: 7px;
  left: 0;
  width: 4px;
  height: 4px;
  content: '';
  background: currentColor;
  border-radius: 50%;
}
.alarm-card-scroll__status.is-emergency {
  color: #58cfa8;
}
.alarm-card-scroll__status.is-severe {
  color: #f07175;
}
.alarm-card-scroll__status.is-normal {
  color: #758998;
}
.alarm-card-scroll__card.is-first .alarm-card-scroll__category-label,
.alarm-card-scroll__card.is-first .alarm-card-scroll__location-label {
  top: 74px;
}
.alarm-card-scroll__card.is-first .alarm-card-scroll__category,
.alarm-card-scroll__card.is-first .alarm-card-scroll__location {
  top: 92px;
}
.alarm-card-scroll__card.is-first .alarm-card-scroll__time-icon {
  top: 129px;
}
.alarm-card-scroll__card.is-first .alarm-card-scroll__time,
.alarm-card-scroll__card.is-first .alarm-card-scroll__status {
  top: 127px;
}
</style>
