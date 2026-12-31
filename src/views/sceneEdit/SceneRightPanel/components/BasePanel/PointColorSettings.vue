<template>
  <div class="point-colors">
    <div v-if="normal.length" class="point-colors__normal">
      <div v-for="field in normal" :key="field.id">
        <div class="point-colors__name">{{ field.name }}</div>
        <ScenePropertyColorPicker :label="hex(field)" :aria-label="field.name" :disabled="disabled"
          color-format="hex" :model-value="hex(field)" @change="change(field, $event)" />
      </div>
    </div>
    <table v-if="alarms.length" aria-label="告警颜色">
      <thead><tr><th scope="col">告警等级</th><th scope="col">颜色</th><th scope="col">色值</th></tr></thead>
      <tbody>
        <tr v-for="field in alarms" :key="field.id">
          <th scope="row">{{ field.name.replace(/告警颜色$/, '') }}</th>
          <td>
            <ScenePropertyColorPicker variant="swatch" color-format="hex" :label="field.name"
              :disabled="disabled" :model-value="hex(field)" @change="change(field, $event)" />
          </td>
          <td>
            <input :value="hex(field)" :aria-label="field.name + '色值'" :disabled="disabled" spellcheck="false"
              @change="edit(field, $event)" @keydown.enter.stop="blur" @keydown.esc.stop="cancel(field, $event)" />
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import type { LuaProperty } from '@/scene-platform/core/pointData'
import type { LuaSceneComponent } from '@/scene-platform'
import ScenePropertyColorPicker from '../PropertyControls/ScenePropertyColorPicker/index.vue'

const props = defineProps<{ fields: LuaProperty[]; properties: LuaSceneComponent['properties']; disabled: boolean }>()
const emit = defineEmits<{ change: [field: LuaProperty, value: string] }>()
// 颜色、等级和默认值均来自当前脚本声明。清空色板恢复该字段默认值。
const normal = computed(() => props.fields.filter(field => !field.id.startsWith('alarm_color_')))
const alarms = computed(() => props.fields.filter(field => field.id.startsWith('alarm_color_')))
const hex = (field: LuaProperty) => String(props.properties[field.id] ?? field.default).toUpperCase()
function change(field: LuaProperty, value: string | null) {
  emit('change', field, (value || String(field.default)).toUpperCase())
}
function edit(field: LuaProperty, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value.trim().replace(/^#/, '').toUpperCase()
  input.value = hex(field)
  if (!/^[0-9A-F]{6}$/.test(value)) {
    ElMessage.warning('请输入六位十六进制色值，例如 #FF8800')
    return
  }
  change(field, '#' + value)
}
function blur(event: KeyboardEvent) { (event.target as HTMLInputElement).blur() }
function cancel(field: LuaProperty, event: KeyboardEvent) {
  ;(event.target as HTMLInputElement).value = hex(field)
  blur(event)
}
</script>

<style scoped>
.point-colors { min-width: 0; width: 100%; border-top: 1px solid rgb(255 255 255 / 10%); padding-top: 14px; }
.point-colors__normal { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.point-colors__name { font-size: 13px; margin-bottom: 7px; color: rgb(255 255 255 / 72%); }
.point-colors__normal :deep(.scene-edit-property-color-picker--field) { width: 100%; }
.point-colors__normal :deep(.scene-edit-property-color-picker__label), input {
  font: 13px/1.4 Consolas, monospace; color: var(--scene-edit-text);
}
table { table-layout: fixed; border-collapse: collapse; width: 100%; margin-top: 16px; font-size: 13px; text-align: left; }
th, td { padding: 6px 8px; text-align: left; font-weight: 400; border-bottom: 1px solid rgb(255 255 255 / 8%); }
thead th { background: #131c26; color: rgb(255 255 255 / 66%); font-size: 12px; }
thead th:first-child { width: 30%; }
thead th:nth-child(2) { width: 29%; }
tbody th { color: var(--scene-edit-text); }
tbody tr:hover { background: rgb(90 178 165 / 6%); }
td :deep(.scene-edit-property-color-picker--swatch .el-color-picker) { display: block; height: 27px; width: 100%; }
td :deep(.scene-edit-property-color-picker--swatch .el-color-picker__trigger) { padding: 3px; }
input {
  box-sizing: border-box; width: 100%; min-width: 0; height: 27px; padding: 0 7px;
  background: #131c26; border: 1px solid rgb(255 255 255 / 14%); border-radius: 2px;
}
input:focus-visible { outline: 1px solid #5ab2a5; }
input:disabled { opacity: .6; }
</style>
