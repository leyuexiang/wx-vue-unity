import { toRaw } from 'vue'
import { normalizeThreeMapParams, type ThreeMapParams } from '@/scene-platform'

/**
 * 将属性面板的响应式草稿转换为可安全交给 CommandBus 的普通数据快照。
 *
 * Vue 的 ref/reactive 会把嵌套数组包装成 Proxy，而 structuredClone 不能直接克隆 Proxy。
 * 这里先回到原始对象再深拷贝，避免面板改值时在命令提交边界抛出 DataCloneError。
 */
export const normalizeThreeMapDraft = (draft: ThreeMapParams): ThreeMapParams =>
  normalizeThreeMapParams(structuredClone(toRaw(draft)))
