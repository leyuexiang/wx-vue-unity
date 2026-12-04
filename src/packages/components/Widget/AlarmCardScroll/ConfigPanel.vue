<template>
  <div class="alarm-card-scroll-settings">
    <setting-item-box name="卡片间距" :alone="true">
      <el-input-number v-model="option.cardGap" :min="0" :max="48" size="small" />
    </setting-item-box>
    <el-collapse>
      <el-collapse-item
        v-for="(row, index) in option.rows"
        :key="row.id"
        :title="`${index + 1}. ${row.device}`"
        :name="row.id"
      >
        <setting-item-box name="设备名称" :alone="true"
          ><ScenePropertyInput v-model="row.device"
        /></setting-item-box>
        <setting-item-box name="告警级别" :alone="true">
          <ScenePropertySelect v-model="row.severity" size="small">
            <el-option label="紧急" value="emergency" />
            <el-option label="严重" value="severe" />
            <el-option label="一般" value="normal" />
          </ScenePropertySelect>
        </setting-item-box>
        <setting-item-box name="告警内容" :alone="true"
          ><ScenePropertyInput v-model="row.description"
        /></setting-item-box>
        <setting-item-box name="设备分类" :alone="true"
          ><ScenePropertyInput v-model="row.category"
        /></setting-item-box>
        <setting-item-box name="安装位置" :alone="true"
          ><ScenePropertyInput v-model="row.location"
        /></setting-item-box>
        <setting-item-box name="时间" :alone="true"
          ><ScenePropertyInput v-model="row.time"
        /></setting-item-box>
        <setting-item-box name="处理状态" :alone="true"
          ><ScenePropertyInput v-model="row.status"
        /></setting-item-box>
        <setting-item-box name="级别图标资源编号" :alone="true"
          ><ScenePropertyInput v-model="row.severityIconKey"
        /></setting-item-box>
        <setting-item-box name="时间图标资源编号" :alone="true"
          ><ScenePropertyInput v-model="row.timeIconKey"
        /></setting-item-box>
        <el-button size="small" type="danger" text @click="option.rows.splice(index, 1)"
          >删除此条</el-button
        >
      </el-collapse-item>
    </el-collapse>
    <el-button size="small" @click="addRow">添加告警</el-button>
  </div>
</template>

<script setup lang="ts">
import type { PropType } from 'vue'
import Config from './config'

defineOptions({ name: 'VAlarmCardScrollConfigPanel' })
const props = defineProps({
  option: { type: Object as PropType<Config['option']>, required: true },
})
const addRow = () => {
  const previous = props.option.rows[props.option.rows.length - 1]
  props.option.rows.push({
    id: crypto.randomUUID(),
    device: '',
    severity: 'normal',
    description: '',
    category: '',
    location: '',
    time: '',
    status: '',
    severityIconKey: previous?.severityIconKey ?? '',
    timeIconKey: previous?.timeIconKey ?? '',
  })
}
</script>

<style scoped>
.alarm-card-scroll-settings {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
</style>
