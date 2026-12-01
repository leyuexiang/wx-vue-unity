export type ModelCollisionType = 'box' | 'mesh'

export interface ModelCollisionConfig {
  enabled: boolean
  type: ModelCollisionType
}

/** 显式配置优先。历史碰撞类型沿用旧引擎的编号，未设置的模型由播放器保留资源原生碰撞。 */
export function readModelCollision(metadata?: Record<string, unknown>): ModelCollisionConfig | undefined {
  const config = metadata?.modelCollision as Partial<ModelCollisionConfig> | undefined
  if (typeof config?.enabled === 'boolean' && (config.type === 'box' || config.type === 'mesh')) {
    return { enabled: config.enabled, type: config.type }
  }
  if (typeof metadata?.rootColliderEnabled === 'boolean') {
    return { enabled: metadata.rootColliderEnabled, type: metadata.rootColliderType === 1 ? 'mesh' : 'box' }
  }
}
