<template>
  <!-- 画布遮罩贯穿播放器和内容的加载；错误沿用同一块底色，避免露出残留画面。 -->
  <div v-show="loading || errorText" class="loading-component" :class="{ 'is-cover': cover }" :role="errorText ? 'alert' : cover ? undefined : 'status'">
    <div class="loading-box">
      <div class="loading">
        <div v-if="errorText" class="loading-txt">
          {{ errorText }}
          <div v-if="$slots.errorActions" class="loading-actions">
            <slot name="errorActions" />
          </div>
        </div>
        <div v-else-if="cover && loading" class="cover-loader">
          <!-- 三层轮廓模拟三维场景逐层装载。动画仅在遮罩显示时挂载。 -->
          <div class="cover-symbol" aria-hidden="true"><i /><i /><i /></div>
          <div
            class="cover-meter"
            role="progressbar"
            :aria-label="progress === undefined ? loadingText : '播放器加载'"
            :aria-valuenow="progress"
          >
            <div class="cover-meter-readout" aria-hidden="true">
              <template v-if="progress !== undefined">
                <span>播放器加载</span><span class="cover-meter-value">{{ progress }}%</span>
              </template>
            </div>
            <div class="cover-meter-track">
              <!-- 仅播放器报告的阶段显示刻度。等待连接、业务初始化和模型解码时保持流动动画。 -->
              <div v-if="progress !== undefined" class="cover-meter-fill" :style="{ transform: `scaleX(${progress / 100})` }" />
              <div v-else class="cover-meter-sweep" />
            </div>
          </div>
        </div>
        <template v-else-if="!cover">
          <div class="loading-indicator" aria-hidden="true"><div v-loading="loading"></div></div>
          <div v-if="progress !== undefined && progress > 0" class="progress-txt">
            已加载 <b>{{ progress }}</b> %
            <div class="progress-bar"><div class="progress" :style="{ width: `${progress}%` }" /></div>
          </div>
          <div class="loading-txt">{{ loadingText }}</div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const { percentage, loading, loadingText, cover, errorText } = defineProps({
  /** 三维视口内使用不透明底色，常规全页加载仍沿用原半透明样式。 */
  cover: Boolean,
  /** 失败时在同一遮罩内显示错误和恢复操作。 */
  errorText: String,
  /** 百分比缺省时使用无刻度动画，零是有效的播放器进度。 */
  percentage: Number,
  loading: {
    type: Boolean,
    default: false,
  },
  loadingText: {
    type: String,
    default: '首次加载需要较长时间，请耐心等待...',
  },
})

const progress = computed(() => percentage === undefined || !Number.isFinite(percentage)
  ? undefined
  : Math.min(100, Math.max(0, Math.round(percentage))))
</script>

<style scoped lang="scss" src="./index.scss"></style>
