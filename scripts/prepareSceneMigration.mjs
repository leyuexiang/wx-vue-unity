import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const [sourcePath, catalogPath, scenePath, mappingPath, seed = 'warehouse-20261202'] = process.argv.slice(2)
if (!sourcePath || !catalogPath || !scenePath || !mappingPath) {
  throw new Error('用法：node scripts/prepareSceneMigration.mjs 源场景 资源目录 验收场景 资源映射 [随机种子]')
}
const paths = [sourcePath, catalogPath, scenePath, mappingPath].map((path) => resolve(path).toLowerCase())
if (new Set(paths).size !== paths.length) throw new Error('源文件、目录和两个输出必须使用不同路径')

const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
const isAssetId = (value) =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n

const [source, catalog] = await Promise.all([readJson(sourcePath), readJson(catalogPath)])
if (source.schemaVersion !== 1 || !['sceneJson', 'threeDJson', 'twoDJson', 'dependenciesJson']
  .every((key) => typeof source[key] === 'string')) throw new Error('需要第一版完整场景文件')
const scene = JSON.parse(source.sceneJson)
const dependencies = JSON.parse(source.dependenciesJson)
if (!Array.isArray(dependencies.resources) || !Array.isArray(dependencies.dataBindings))
  throw new Error('源场景缺少资源或数据绑定列表')

// 目录由目标环境运营端导出，只纳入已上线且可用于固定发布的播放器模型与可读取的图片文件。
const catalogIds = (kind) => {
  const rows = catalog[kind]
  if (!Array.isArray(rows) || !rows.every(isAssetId) || !rows.length)
    throw new Error(`目标资源目录 ${kind} 必须提供非空的字符串编号列表`)
  return [...new Set(rows)].sort()
}
const targets = { model: catalogIds('models'), image: catalogIds('images') }
const mappings = new Map()
for (const resource of dependencies.resources) {
  const kind = ['glb', 'gltf', 'unity-model'].includes(resource.kind) ? 'model'
    : resource.kind === 'image' ? 'image' : undefined
  if (!kind) continue
  const originalId = resource.assetId
  if (!isAssetId(originalId) || typeof resource.resourceKey !== 'string' || !resource.resourceKey)
    throw new Error('源场景包含无效的资源编号或资源键')
  const mappingKey = `${kind}:${originalId}`
  const choices = targets[kind]
  let mapping = mappings.get(mappingKey)
  if (!mapping) {
    // 按旧编号散列，目录顺序或共享引用数量变化也不会改变同一输入的选择。
    const hash = createHash('sha256').update(`${seed}\0${mappingKey}`).digest().readUInt32BE()
    mapping = { kind, fromAssetId: originalId, toAssetId: choices[hash % choices.length], resourceKeys: [] }
    mappings.set(mappingKey, mapping)
  }
  mapping.resourceKeys.push(resource.resourceKey)
  // 逻辑资源键保持原值，区块成员、模型及二维配置继续按该键找到新的物理资产。
  resource.assetId = mapping.toAssetId
  if (kind === 'model') {
    resource.kind = 'unity-model'
    if (resource.metadata) delete resource.metadata.editorFileType
  }
  // 资源版本、摘要、旧地址和低细节变体属于原物理资产，目标由服务端冻结当前版本。
  for (const key of ['revision', 'version', 'contentHash', 'manifestSha256', 'url', 'address', 'resourceUrl', 'lodVariants'])
    delete resource[key]
}

// 第一版文件的历史绑定镜像只补缺，不能覆盖依赖包里的权威记录。
const bindingKey = (row) => {
  const owner = row?.owner
  const ownerKey = owner?.instanceId ?? owner?.ownerKey
  const key = row?.bindingKey ?? row?.id
  return owner?.domain && owner?.ownerType && ownerKey && key
    ? JSON.stringify([owner.domain, owner.ownerType, ownerKey, key]) : undefined
}
const seen = new Set()
const retainedBindings = dependencies.dataBindings.filter((row) => {
  const key = bindingKey(row)
  if (!key || seen.has(key)) return !key
  seen.add(key)
  return true
})
if (Array.isArray(scene.metadata?.dataBindingOverflow)) {
  for (const row of scene.metadata.dataBindingOverflow) {
    const key = bindingKey(row)
    if (!key || seen.has(key)) continue
    seen.add(key)
    retainedBindings.push(row)
  }
  delete scene.metadata.dataBindingOverflow
}
dependencies.dataBindings = retainedBindings

const output = {
  schemaVersion: source.schemaVersion,
  sceneJson: JSON.stringify(scene),
  threeDJson: source.threeDJson,
  twoDJson: source.twoDJson,
  dependenciesJson: JSON.stringify(dependencies),
}
// 使用独立的新文件，防止覆盖原场景或已有的验收回执。
await writeFile(scenePath, JSON.stringify(output), { encoding: 'utf8', flag: 'wx' })
await writeFile(mappingPath, JSON.stringify({ seed, mappings: [...mappings.values()] }, null, 2), {
  encoding: 'utf8', flag: 'wx',
})
