/** 持久化层只保存不可变资源身份，临时文件地址、登录凭据均不进入清单。 */
export type LightingPlatform = 'WebGL' | 'StandaloneWindows64'
/** 经度、纬度使用角度，绝对高程以米计。模板锚点固定，不跟随地图显示原点变化。 */
export interface LightingGeoAnchor { longitude: number; latitude: number; height: number }
export type LightingHeading = 0 | 90

/** 锚点和朝向必须成对出现。只复制已验证字段，避免表单后续改动影响请求或草稿。 */
export function readLightingGeoFrame(anchor: unknown, heading: unknown) {
  if (!isRecord(anchor)) throw new Error('地理光照模板缺少有效锚点')
  const { longitude, latitude, height } = anchor
  if (typeof longitude !== 'number' || typeof latitude !== 'number' || typeof height !== 'number' ||
    !Number.isFinite(longitude) || !Number.isFinite(latitude) || !Number.isFinite(height) ||
    Math.abs(longitude) > 180 || Math.abs(latitude) > 90) throw new Error('请填写有效的经度、纬度与绝对高程')
  if (heading !== 0 && heading !== 90) throw new Error('地理光照模板朝向未受支持')
  return { geoAnchor: { longitude, latitude, height }, headingDegrees: heading as LightingHeading }
}
export interface FrozenLightingResource {
  resourceKey: string
  assetId: string
  revision: string
  contentHash: string
  manifestSha256: string
}
interface LightingManifest {
  lightmapsMode: 'NonDirectional' | 'CombinedDirectional'
  requiredCapabilities: string[]
  resources: FrozenLightingResource[]
}
export interface LightingTemplate {
  /** 仅地理实例附带，模型坐标由服务端按这一固定参考系生成。 */
  geoAnchor?: LightingGeoAnchor
  headingDegrees?: LightingHeading
  templateSceneId: string
  templateVersionNo: number
  lightingResourceKey: string
  /** 编辑态保留已发布的平台，固定发布票据只允许携带指定平台。 */
  platformManifests: Partial<Record<LightingPlatform, LightingManifest>>
}
export type ProjectedLighting = Omit<LightingTemplate, 'platformManifests'> &
  Omit<LightingManifest, 'resources'> & { platform: LightingPlatform }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const validId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validKey = (value: unknown): value is string => typeof value === 'string' && !!value && value.trim() === value

const capabilityOrder = ['baked-color', 'directional', 'shadow-mask', 'light-probes', 'reflection-probes']
type LightingRequirements = Pick<LightingManifest, 'lightmapsMode' | 'requiredCapabilities'>
export interface LightingProfile extends LightingRequirements {
  local: boolean
  geoHeadingDegrees: number[]
}

/** 方向贴图与模式必须同步，且所有能力按三端约定的唯一顺序传输。 */
export function validLightingRequirements<T>(value: T): value is T & LightingRequirements {
  if (!isRecord(value)) return false
  const keys = value.requiredCapabilities
  return Array.isArray(keys) && keys[0] === 'baked-color' &&
    keys.every((key, index) => !index || capabilityOrder.indexOf(key) > capabilityOrder.indexOf(keys[index - 1])) &&
    value.lightmapsMode === (keys.includes('directional') ? 'CombinedDirectional' : 'NonDirectional')
}

export function validLightingProfile(value: unknown): value is LightingProfile {
  if (!isRecord(value) || !validLightingRequirements(value)) return false
  const angles = value.geoHeadingDegrees
  return typeof value.local === 'boolean' && Array.isArray(angles) &&
    angles.every(angle => angle === 0 || angle === 90) && new Set(angles).size === angles.length
}

export function sameLightingRequirements(a: LightingRequirements, b: LightingRequirements) {
  return a.lightmapsMode === b.lightmapsMode && a.requiredCapabilities.length === b.requiredCapabilities.length &&
    a.requiredCapabilities.every((key, i) => key === b.requiredCapabilities[i])
}

/** 严格按平台校验并用白名单重建，避免重复逻辑键覆盖，避免把签发响应带入草稿。 */
function readManifest(value: unknown, lightingKey: string) {
  if (!isRecord(value) || !validLightingRequirements(value) || !Array.isArray(value.resources)) {
    throw new Error('光照清单能力缺失、重复、顺序错误或与方向贴图模式不一致')
  }
  const keys = new Set<string>()
  const resources = value.resources.map((item: unknown): FrozenLightingResource => {
    if (!isRecord(item)) throw new Error('无效的光照资源')
    const { resourceKey, assetId, revision, contentHash, manifestSha256 } = item
    if (!validKey(resourceKey) || (resourceKey !== lightingKey && !/^model\/\S+$/.test(resourceKey)) ||
      keys.has(resourceKey) || !validId(assetId) || !validId(revision) ||
      !validHash(contentHash) || !validHash(manifestSha256)) throw new Error('光照资源键重复或固定修订、摘要无效')
    keys.add(resourceKey)
    return { resourceKey, assetId, revision, contentHash, manifestSha256 }
  })
  if (!keys.has(lightingKey)) throw new Error('平台清单未包含场景光照资源')
  const manifest: LightingManifest = { lightmapsMode: value.lightmapsMode, requiredCapabilities: [...value.requiredCapabilities], resources }
  return { manifest, keys }
}

/** 草稿保留全部实际发布平台，公开预览严格读取票据指定平台。 */
export function readLightingTemplate(value: unknown, preview?: LightingPlatform): LightingTemplate | undefined {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) throw new Error('光照模板格式无效')
  const { templateSceneId, templateVersionNo, lightingResourceKey, platformManifests } = value
  if (!validId(templateSceneId) || typeof templateVersionNo !== 'number' || !Number.isSafeInteger(templateVersionNo) ||
      templateVersionNo < 1 || !validKey(lightingResourceKey) ||
      // 与引擎的场景清单键生成规则一致，禁止大写、空段和嵌套路径。
      !/^scene-lighting\/[a-z0-9][a-z0-9._-]{0,127}$/.test(lightingResourceKey) || !isRecord(platformManifests)) {
    throw new Error('光照模板缺少有效的来源或版本')
  }
  const frame = value.geoAnchor === undefined && value.headingDegrees === undefined ? undefined
    : readLightingGeoFrame(value.geoAnchor, value.headingDegrees)
  const result: LightingTemplate = { templateSceneId, templateVersionNo, lightingResourceKey, platformManifests: {}, ...frame }
  const platforms = Object.keys(platformManifests)
  if (!platforms.length || platforms.some(name => name !== 'WebGL' && name !== 'StandaloneWindows64')) {
    throw new Error('光照模板缺少有效平台')
  }
  const primary = preview ?? (platforms.includes('WebGL') ? 'WebGL' : 'StandaloneWindows64')
  if (!platforms.includes(primary)) throw new Error('光照模板未发布当前播放器平台')
  const first = readManifest(platformManifests[primary], lightingResourceKey)
  result.platformManifests[primary] = first.manifest
  if (!preview && platforms.length === 2) {
    const desktop = readManifest(platformManifests.StandaloneWindows64, lightingResourceKey)
    if (!sameLightingRequirements(first.manifest, desktop.manifest)) throw new Error('光照模板两平台的能力组合不一致')
    if (desktop.keys.size !== first.keys.size || desktop.manifest.resources.some(item => !first.keys.has(item.resourceKey))) {
      throw new Error('光照模板两平台的逻辑资源键不一致')
    }
    result.platformManifests.StandaloneWindows64 = desktop.manifest
  }
  return result
}

/** 仅解析规范依赖包，避免把界面或第三方扩展中的同名属性当成授权数据。 */
export const getSceneLighting = (settings: Record<string, unknown>, preview?: LightingPlatform) =>
  isRecord(settings.dependencies) ? readLightingTemplate(settings.dependencies.lightingTemplate, preview) : undefined
