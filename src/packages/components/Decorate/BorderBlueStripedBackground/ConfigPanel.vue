<template>
  <!-- 原图确定外观；宽高由公共属性面板调整。 -->
  <div />
</template>

<script setup lang="ts">
import type Config from './config'

defineOptions({ name: 'VBorderBlueStripedBackgroundConfigPanel' })

defineProps<{ option: Config['option'] }>()
</script>
