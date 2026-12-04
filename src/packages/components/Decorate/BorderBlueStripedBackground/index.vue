<template>
  <div class="blue-striped-background-border" aria-hidden="true" />
</template>

<script setup lang="ts">
import type Config from './config'

defineOptions({ name: 'VBorderBlueStripedBackground' })

defineProps<{ option: Config['option'] }>()
</script>

<style scoped>
.blue-striped-background-border {
  width: 100%;
  height: 100%;
  background-image: url('../assets/images/blue-striped-background-border.png');
  background-repeat: no-repeat;
  background-size: 100% 100%;
}
</style>
