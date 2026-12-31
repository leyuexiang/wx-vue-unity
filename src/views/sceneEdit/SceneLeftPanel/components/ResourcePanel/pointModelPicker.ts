import { computed, inject, shallowRef, type InjectionKey, type Ref } from 'vue'
import { MODEL_ENUM } from '@/enums'
import { SCENE_PANEL_ENUM } from '../../../enum'
import type { ModelResourceGroup, ResolvedModelResource } from './modelResource'

/** 与拖入画布相同，使用实际文件编号，不能使用目录记录编号、封面编号或有时效的下载地址。 */
export function pointModelKey(model: ResolvedModelResource): string | undefined {
  const asset = model.resourceAsset
  if (model.fileType !== MODEL_ENUM.UNITY_MODEL || !asset || !/^[1-9]\d{0,18}$/.test(asset.id) ||
    BigInt(asset.id) > 9223372036854775807n || asset.url !== `unity-resource://${asset.id}`) return
  return asset.url
}

export type PointModelChoice = { key: string; name: string; icon?: string; category?: string }
type ModelScope = 'system' | 'mine'
type Pick = (key: string) => void

/** 资源仅在当前编辑页共享。左右面板读同一批已授权模型，不重复拉取目录、封面或文件信息。 */
export function createPointModelPicker(left: Ref<SCENE_PANEL_ENUM>) {
  const groups = { system: shallowRef<ModelResourceGroup[]>(), mine: shallowRef<ModelResourceGroup[]>() }
  const pending = shallowRef<Pick>()
  const choices = computed(() => {
    const seen = new Set<string>()
    return (['system', 'mine'] as const).map(scope => {
      const items: PointModelChoice[] = []
      for (const group of groups[scope].value ?? []) {
        for (const model of group.children) {
          const key = pointModelKey(model)
          if (!key || seen.has(key)) continue
          seen.add(key)
          items.push({ key, name: model.name, icon: model.icon, category: group.name })
        }
      }
      return { label: scope === 'system' ? '系统资源' : '我的资源', items }
    })
  })
  return {
    choices,
    loading: computed(() => !groups.system.value || !groups.mine.value),
    setGroups(scope: ModelScope, value: ModelResourceGroup[]) { groups[scope].value = value },
    picking: computed(() => Boolean(pending.value)),
    start(callback: Pick) {
      if (left.value !== SCENE_PANEL_ENUM.MyResource) left.value = SCENE_PANEL_ENUM.Resource
      pending.value = callback
    },
    cancel(owner?: Pick) {
      if (!owner || pending.value === owner) pending.value = undefined
    },
    choose(model: ResolvedModelResource) {
      const key = pointModelKey(model)
      const callback = pending.value
      if (!key || !callback) return
      pending.value = undefined
      callback(key)
    },
  }
}

export const POINT_MODEL_PICKER: InjectionKey<ReturnType<typeof createPointModelPicker>> = Symbol('point-model-picker')
export const usePointModelPicker = () => inject(POINT_MODEL_PICKER, null)

/** 只在显式选模时把卡片切换为按钮，普通拖拽不会修改当前点位。 */
export function usePointModelCards() {
  const picker = usePointModelPicker()
  function cardProps(model: ResolvedModelResource | undefined) {
    if (!picker?.picking.value) return
    if (!model || !pointModelKey(model)) {
      return { 'aria-disabled': true, title: '请选择资源库中的受管模型' }
    }
    return {
      role: 'button', tabindex: 0, 'aria-label': '选择模型 ' + model.name,
      onClick: () => picker.choose(model),
      onKeydown(event: KeyboardEvent) {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        picker.choose(model)
      },
    }
  }
  return { picker, cardProps }
}
