import type { SceneObject, ThreeMapParams, ThreeMapSceneObject } from '@/scene-platform'
import { isThreeMapEffectSpec, normalizeThreeMapParams, resolveThreeMapEffectiveEffect } from '@/scene-platform/effects/threeMap'
import type { ComponentDataConfig } from '@/types/data-config'

export interface UnityThreeMapSnapshot {
  instanceId: string
  params: Omit<ThreeMapParams, 'dataConfig'>
}

export const isThreeMapObject = (object?: SceneObject | null): object is ThreeMapSceneObject =>
  object?.type === 'effect' && isThreeMapEffectSpec(object.effect)

/** 保持来源的单地图顺序和显隐语义。仅发送数据映射后的展示值，避免把请求配置和响应原文发送给渲染端。 */
export function projectThreeMapForUnity(objects: readonly SceneObject[]): UnityThreeMapSnapshot | null {
  const source = objects.find(isThreeMapObject)
  if (!source?.visible) return null
  // 配置保存在实例依赖或早期效果正文中。归一化仅复制展示字段，避免每次轮询复制完整请求数据。
  const { dataConfig: legacyConfig, ...savedParams } = source.effect.params
  const params = normalizeThreeMapParams(savedParams)
  const dataConfig = (source.metadata?.dataConfig as ComponentDataConfig | undefined) ?? legacyConfig
  const effective = resolveThreeMapEffectiveEffect({ ...source.effect, params }, dataConfig)
  return { instanceId: source.id, params: effective.effect.params }
}
