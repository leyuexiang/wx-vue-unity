<template>
  <div
    class="decorated-deep-blue-glass-border"
    :style="{ borderImageSource: `url(${borderImage})` }"
    aria-hidden="true"
  />
</template>

<script setup lang="ts">
import type Config from './config'
import borderImage from '../assets/images/translucent-blurred-deep-blue-decorated-border.png'

defineOptions({ name: 'VBorderTranslucentBlurredDeepBlueDecorated' })

defineProps<{ option: Config['option'] }>()
</script>

<style scoped>
.decorated-deep-blue-glass-border {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  border-color: transparent;
  border-style: solid;
  border-width: 63px 20px 45px 48px;

  /* 图中标记的顶部 63px 和底部 45px 保持原高；左右切片保留短白线及端点。 */
  border-image-slice: 63 20 45 48 fill;
  border-image-width: 63px 20px 45px 48px;
  border-image-repeat: stretch;

  /* 在原图半透明填充后模糊宿主背景。 */
  backdrop-filter: blur(3px);
}
</style>
