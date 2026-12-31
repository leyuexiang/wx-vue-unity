import type { LuaSceneComponent } from './types'

/** 与打点脚本的取值顺序一致。仅资源库模型需要冻结修订，随包的 model/ 路径由播放器解析。 */
export function pointModelResourceId(value: unknown): string | undefined {
  const config = value as Partial<LuaSceneComponent> | null
  if (config?.componentId !== 'point') return
  const key = config.resourceIds?.[0] ?? config.properties?.resource_key
  return typeof key === 'string' ? /^unity-resource:\/\/([1-9]\d{0,18})$/.exec(key)?.[1] : undefined
}

/** 仅剥离组件会话保留键，业务扩展和规则内部的同名字段仍是有效配置。 */
export function withoutComponentRuntime(metadata: Record<string, unknown>) {
  if (!('componentRuntime' in metadata || '$pointState' in metadata || '$pointEvent' in metadata)) return metadata
  const { componentRuntime: _runtime, $pointState: _state, $pointEvent: _event, ...config } = metadata
  return config
}

/** 仅投影可持久化的配置。禁止将租约、临时模型、诊断或集合行写回存档。 */
export function readLuaComponent(value: unknown, mode: 'local' | 'geo'): LuaSceneComponent {
  const source = value as Partial<LuaSceneComponent> | null
  if (!source || source.schemaVersion !== 1 || source.coordinateMode !== mode ||
      typeof source.componentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(source.componentId) ||
      !Array.isArray(source.resourceIds) || source.resourceIds.some(key => typeof key !== 'string' || !key.trim() || key.includes(',')) ||
      !source.properties || typeof source.properties !== 'object' || Array.isArray(source.properties) ||
      Object.values(source.properties).some(v => typeof v !== 'boolean' && typeof v !== 'string' && !Number.isFinite(v))) {
    throw new Error('业务组件类型、版本、坐标模式、资源或属性无效')
  }
  return {
    componentId: source.componentId, schemaVersion: 1, coordinateMode: mode,
    properties: { ...source.properties }, resourceIds: [...new Set(source.resourceIds.map(key => key.trim()))],
  }
}
