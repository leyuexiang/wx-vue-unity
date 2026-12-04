/** 旧服务把超出上限的绑定镜像存于场景元数据。现有合同只在依赖包持久化绑定。 */
export const DATA_BINDING_OVERFLOW_METADATA_KEY = 'dataBindingOverflow'
const LEGACY_PROBE_METADATA_KEY = '__bindingProbe'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const dataBindingIdentity = (binding: unknown): string | undefined => {
  if (!isRecord(binding)) return undefined
  const owner = isRecord(binding.owner) ? binding.owner : undefined
  const domain = typeof owner?.domain === 'string' ? owner.domain : ''
  const ownerType = typeof owner?.ownerType === 'string' ? owner.ownerType : ''
  const instanceId =
    typeof owner?.instanceId === 'string'
      ? owner.instanceId
      : typeof owner?.ownerKey === 'string'
        ? owner.ownerKey
        : ''
  const bindingKey =
    typeof binding.bindingKey === 'string'
      ? binding.bindingKey
      : typeof binding.id === 'string'
        ? binding.id
        : ''
  if (!domain || !ownerType || !instanceId || !bindingKey) return undefined
  return `${domain}:${ownerType}:${instanceId}:${bindingKey}`
}

interface OverflowSceneDocuments {
  scene: { metadata: Record<string, unknown> }
  dependencies: { dataBindings: unknown[] }
}

/** 旧镜像仅补齐未保存的绑定。重复编号以依赖包中的首次记录为准，编号作用域包含拥有者。 */
export const normalizeSceneDataBindings = <T extends OverflowSceneDocuments>(documents: T): T => {
  const metadata = { ...documents.scene.metadata }
  const legacy = metadata[DATA_BINDING_OVERFLOW_METADATA_KEY]
  delete metadata[DATA_BINDING_OVERFLOW_METADATA_KEY]
  delete metadata[LEGACY_PROBE_METADATA_KEY]
  const bindings: unknown[] = []
  const seen = new Set<string>()
  for (const binding of documents.dependencies.dataBindings) {
    const identity = dataBindingIdentity(binding)
    if (identity && seen.has(identity)) continue
    if (identity) seen.add(identity)
    bindings.push(binding)
  }
  if (Array.isArray(legacy)) for (const binding of legacy) {
    const identity = dataBindingIdentity(binding)
    if (!identity || seen.has(identity)) continue
    seen.add(identity)
    bindings.push(binding)
  }
  return {
    ...documents,
    scene: {
      ...documents.scene,
      metadata,
    },
    dependencies: { ...documents.dependencies, dataBindings: bindings },
  }
}

/**
 * 用场景元数据里的绑定尾部补回依赖包。
 * 依赖包里已经存在的拥有者保持原记录，只追加服务端没存下来的绑定。
 */
export const mergeDataBindingOverflow = (
  sceneJson: string,
  dependenciesJson: string,
): { dependenciesJson: string; merged: boolean } => {
  let scene: unknown
  let dependencies: unknown
  try {
    scene = JSON.parse(sceneJson)
    dependencies = JSON.parse(dependenciesJson)
  } catch {
    return { dependenciesJson, merged: false }
  }
  if (!isRecord(scene) || !isRecord(dependencies) || !Array.isArray(dependencies.dataBindings)) {
    return { dependenciesJson, merged: false }
  }
  const metadata = isRecord(scene.metadata) ? scene.metadata : undefined
  const overflow = metadata?.[DATA_BINDING_OVERFLOW_METADATA_KEY]
  if (!Array.isArray(overflow) || overflow.length === 0) {
    return { dependenciesJson, merged: false }
  }

  const present = new Set(
    dependencies.dataBindings.map((binding) => dataBindingIdentity(binding)).filter(Boolean),
  )
  const restored = overflow.filter((binding) => {
    const identity = dataBindingIdentity(binding)
    return identity !== undefined && !present.has(identity)
  })
  if (restored.length === 0) return { dependenciesJson, merged: false }
  return {
    dependenciesJson: JSON.stringify({
      ...dependencies,
      dataBindings: [...dependencies.dataBindings, ...restored],
    }),
    merged: true,
  }
}
