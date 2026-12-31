import { readLightingTemplate, type LightingPlatform } from '@/scene-core/model/lightingTemplate'
import request from '@/request'
import type { UnitySessionInitializePayload } from '@/unity-runtime/protocol/types'
import type { SceneRuntimeFragmentLoaderApi } from './sceneRuntimeFragmentLoader'

export type FixedPublicationResources = NonNullable<UnitySessionInitializePayload['publicationResources']>
export type FixedPublication = {
  platform?: LightingPlatform
  sceneId: string
  revisionNo: number
  sceneJson: string
  threeDJson: string
  twoDJson: string
  /** 测试及内存宿主可直接提供完整快照，固定发布页面使用按实例读取接口。 */
  dependenciesJson?: string
  fragmentApi?: SceneRuntimeFragmentLoaderApi
  dispose?: () => void
  resources: FixedPublicationResources
}

export const FIXED_PUBLICATION_DEPENDENCY_BATCH_SIZE = 128

type PublicationPackage = 'sceneJson' | 'threeDJson' | 'twoDJson'
type PublishedPackage = Pick<FixedPublication, 'sceneId' | 'revisionNo'> & {
  /** 光照预览首包附带票据平台的清单和场景级光照目录，模型按实例批次补齐。 */
  lightingTemplate?: unknown
  resources?: PublicationResourceMeta[]
  publicationId: string
} & Partial<Pick<FixedPublication, PublicationPackage>>
type FixedModelMeta = FixedPublicationResources['catalog'][string]
type PublicationResourceMeta = { resourceKey: string; assetId: string; kind: string; url?: string } & Partial<FixedModelMeta>
type DependencyItem = Record<'resources' | 'dataBindings' | 'behaviors' | 'deviceBindings', string[]> & { instanceId: string }
const dependencyFields = ['resources', 'dataBindings', 'behaviors', 'deviceBindings'] as const

const rootHttpsOrigin = (text: string) => {
  const url = new URL(text)
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('固定发布资源需要配置 HTTPS 根地址')
  }
  return url.origin
}

/** 图片签名由同发布票据的依赖响应提供，只接受可用于资源加载的安全地址。 */
const isSafeSignedResourceUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch { return false }
}

const isTicketRejected = (error: unknown) => {
  if (!error || typeof error !== 'object') return false
  const status = error as { status?: number; code?: number }
  return status.status === 401 || status.code === 401
}

/** 三个基础包按同一固定修订并行加载，资源与业务依赖在实例激活时才进入会话。 */
export async function loadFixedScenePublication(
  publicationId: string,
  ticket: string,
  closeSignal?: AbortSignal,
  onTicketRejected?: () => void,
  platform: LightingPlatform = 'WebGL',
): Promise<FixedPublication> {
  if (!/^PUB-[1-9]\d{0,18}$/.test(publicationId) || !/^[A-Za-z0-9_-]{40,256}$/.test(ticket)) {
    throw new Error('发布编号或访问票据格式无效')
  }
  const apiBaseUrl = rootHttpsOrigin(String(import.meta.env.VITE_UNITY_PUBLICATION_API_ORIGIN || globalThis.location?.origin || ''))
  // 网页分包、测点与 Unity 文件签发访问同一发布网关。
  const endpoint = `${apiBaseUrl}/admin-api/dim3d/scene/publication/preview`
  const sources = String(import.meta.env.VITE_UNITY_RESOURCE_DOWNLOAD_ORIGINS || '').split(',')
    .map((value) => value.trim()).filter(Boolean)
  const downloadOrigins = [...new Set(sources.map(rootHttpsOrigin))]
  if (!downloadOrigins.length) throw new Error('缺少发布模型下载来源')
  const records = Object.create(null) as Record<string, FixedModelMeta>
  const resources: FixedPublicationResources = { apiBaseUrl, publicationId, ticket, downloadOrigins, catalog: records }
  const pendingRequests = new AbortController()
  // 页面在三包返回前也可能退出。页面退出与单个发布会话切换均取消剩余请求。
  const signal = closeSignal ? AbortSignal.any([closeSignal, pendingRequests.signal]) : pendingRequests.signal
  const requestPart = async <T extends { publicationId: string }>(
    operation: string, versionTicket: string, data?: readonly string[],
  ) => {
    const result = await request<{ code: number; data?: T }>(`${endpoint}/${operation}`, {
      method: 'POST',
      ...(data ? { data } : {}),
      headers: { 'X-Scene-Ticket': versionTicket },
      passAuth: true,
      publicPreview: true,
      anonymousPublicPreview: true,
      skipPlatformPath: true,
      signal,
    }).catch((error: unknown) => {
      // 浏览器连接中断时没有业务响应，保留取消和鉴权错误给原有流程处理。
      if (!signal.aborted && error instanceof TypeError && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)$/i.test(error.message)) {
        const part = data ? '场景实例依赖' : '场景基础数据'
        throw new Error(`无法读取${part}，请检查网络连接后刷新页面。`)
      }
      throw error
    })
    if (result.code === 401) throw Object.assign(new Error('固定发布访问票据已失效'), { status: 401 })
    if (result.code !== 200 || result.data?.publicationId !== publicationId || signal.aborted) {
      throw new Error('固定发布返回了不一致的快照或访问票据已失效')
    }
    return result.data
  }

  const readDependencies = async (instanceIds: readonly string[]) => {
    const operation = 'dependenciesByinstances'
    type Batch = { publicationId: string; items: DependencyItem[]; resourceMetas: PublicationResourceMeta[] }
    const originatingTicket = resources.ticket
    try {
      return await requestPart<Batch>(operation, originatingTicket, instanceIds)
    } catch (error) {
      if (signal.aborted || !isTicketRejected(error)) throw error
      // 旧请求可能刚好和续期交错，用新票据续读同一批；新票据也失效时由页面释放发布会话。
      if (resources.ticket !== originatingTicket) {
        try {
          return await requestPart<Batch>(operation, resources.ticket, instanceIds)
        } catch (retryError) {
          if (!signal.aborted && isTicketRejected(retryError)) onTicketRejected?.()
          throw retryError
        }
      }
      onTicketRejected?.()
      throw error
    }
  }

  try {
    const [basic, three, two] = await Promise.all([
      requestPart<PublishedPackage>('sceneBasic', ticket),
      requestPart<PublishedPackage>('threeD', ticket),
      requestPart<PublishedPackage>('twoD', ticket),
    ])
    const { sceneId, revisionNo, sceneJson } = basic
    const { threeDJson } = three
    const { twoDJson } = two
    if (!/^[1-9]\d{0,18}$/.test(sceneId) || !Number.isSafeInteger(revisionNo) || revisionNo < 1 ||
      three.sceneId !== sceneId || two.sceneId !== sceneId || three.revisionNo !== revisionNo || two.revisionNo !== revisionNo ||
      typeof sceneJson !== 'string' || typeof threeDJson !== 'string' || typeof twoDJson !== 'string') {
      throw new Error('固定发布的三个基础包不是同一场景修订')
    }
    const lighting = readLightingTemplate(three.lightingTemplate, platform)
    const frozen = new Map(lighting?.platformManifests[platform]?.resources.map(item => [item.resourceKey, item]))
    // 首包和后续分块必须使用同一份固定清单，不能让相同资源键覆盖不同平台或修订。
    const checkFixed = (meta: PublicationResourceMeta) => {
      const expected = frozen.get(meta.resourceKey)
      if (meta.platform !== platform || (expected && (expected.assetId !== meta.assetId ||
          expected.revision !== meta.revision || expected.contentHash !== meta.contentHash ||
          expected.manifestSha256 !== meta.manifestSha256))) throw new Error('固定发布资源平台或修订不一致')
    }
    if (lighting) {
      const meta = three.resources?.[0]
      if (three.resources?.length !== 1 || !meta || meta.kind !== 'LIGHTING' ||
          meta.contentFormat !== 'unity.lighting-manifest.v1' ||
          meta.resourceKey !== lighting.lightingResourceKey || meta.resourceId !== meta.assetId ||
          !meta.appCompatibility || !meta.manifestPath) throw new Error('固定发布缺少场景光照授权')
      checkFixed(meta)
      const fixed = frozen.get(meta.resourceKey)!
      records[meta.resourceKey] = { resourceId: fixed.assetId, revision: fixed.revision,
        contentHash: fixed.contentHash, manifestSha256: fixed.manifestSha256, platform,
        contentFormat: meta.contentFormat, appCompatibility: meta.appCompatibility, manifestPath: meta.manifestPath }
    }
    const fragment = (fragmentType: string, contentJson: string) => ({
      code: 200, data: { publicationId, fragmentType, fragmentKey: `${publicationId}:${fragmentType}`, contentJson },
    })
    const fragmentApi: SceneRuntimeFragmentLoaderApi = {
      getSceneBasic: async () => fragment('sceneBasic', sceneJson),
      getThreeD: async () => fragment('threeD', threeDJson),
      getTwoD: async () => fragment('twoD', twoDJson),
      getDependencies: async (requestedPublicationId, instanceIds) => {
        const requested = new Set(instanceIds)
        if (requestedPublicationId !== publicationId || requested.size !== instanceIds.length ||
          !requested.size || requested.size > FIXED_PUBLICATION_DEPENDENCY_BATCH_SIZE ||
          // 样本包含旧组件的 UUID 与长数字实例编号，统一按稳定字符串传输。
          instanceIds.some((id) => !/^[A-Za-z0-9_.:-]{1,128}$/.test(id))) {
          throw new Error('固定发布实例依赖请求无效')
        }
        const result = await readDependencies(instanceIds)
        if (!Array.isArray(result.items) || !Array.isArray(result.resourceMetas) || result.items.length !== requested.size) {
          throw new Error('固定发布实例依赖响应不完整')
        }
        const fragments = result.items.map((item) => {
          if (!item || !requested.delete(item.instanceId)) throw new Error('固定发布实例依赖归属不一致')
          const content: Record<string, unknown> = { instanceId: item.instanceId }
          for (const field of dependencyFields) {
            const entries = item[field]
            if (!Array.isArray(entries)) throw new Error(`固定发布实例缺少 ${field} 集合`)
            content[field] = entries.map((entry) => {
              if (typeof entry !== 'string') throw new Error(`固定发布实例的 ${field} 条目必须是 JSON 字符串`)
              const record: unknown = JSON.parse(entry)
              if (!record || typeof record !== 'object' || Array.isArray(record)) {
                throw new Error(`固定发布实例的 ${field} 条目必须是 JSON 对象`)
              }
              // 数据请求、行为及设备绑定必须属于当前实例条目。共享资源按资源键解析，
              // 可以由多个实例共同引用，因此不使用单个 owner 来校验资源记录。
              if (field !== 'resources') {
                const { owner } = record as { owner?: { ownerType?: unknown; instanceId?: unknown } }
                if (owner?.ownerType !== 'instance' || owner.instanceId !== item.instanceId) {
                  throw new Error('固定发布实例的依赖条目归属不一致')
                }
              }
              return record
            })
          }
          return fragment(`instance:${item.instanceId}`, JSON.stringify(content)).data
        })
        const catalog = new Map<string, FixedModelMeta>()
        const images: Array<{ assetId: string; kind: 'image'; url: string }> = []
        const resourceKeys = new Set<string>()
        for (const meta of result.resourceMetas) {
          if (!meta || typeof meta.resourceKey !== 'string' || !meta.resourceKey ||
            meta.resourceKey.length > 160 || resourceKeys.has(meta.resourceKey) ||
            typeof meta.assetId !== 'string' || !meta.assetId) {
            throw new Error('固定发布实例的资源元数据无效')
          }
          resourceKeys.add(meta.resourceKey)
          if (meta.resourceKey === lighting?.lightingResourceKey) throw new Error('模型分块不能覆盖场景光照')
          if (meta.kind === 'image' && isSafeSignedResourceUrl(meta.url)) {
            images.push({ assetId: meta.assetId, kind: 'image', url: meta.url })
          } else if (
            ['unity-model', 'glb', 'gltf'].includes(meta.kind) &&
            meta.resourceId === meta.assetId && typeof meta.revision === 'string' &&
            typeof meta.contentHash === 'string' && typeof meta.manifestSha256 === 'string' &&
            typeof meta.contentFormat === 'string' && typeof meta.platform === 'string' &&
            typeof meta.appCompatibility === 'string' && typeof meta.manifestPath === 'string'
          ) {
            const { resourceId, revision, contentHash, manifestSha256, contentFormat, platform, appCompatibility, manifestPath } = meta
            checkFixed(meta)
            catalog.set(meta.resourceKey, { resourceId, revision, contentHash, manifestSha256, contentFormat, platform, appCompatibility, manifestPath })
          } else throw new Error('固定发布实例的资源加载信息缺失')
        }
        if (signal.aborted) throw new Error('固定发布实例读取已取消')
        // 完整批次均校验通过后才更新播放器资源索引，部分响应失败仍可安全重试。
        for (const [key, entry] of catalog) records[key] = entry
        return { code: 200, data: fragments, resourceMetas: images }
      },
    }
    return { sceneId, revisionNo, sceneJson, threeDJson, twoDJson, resources, fragmentApi, platform,
      ...(lighting ? { dependenciesJson: JSON.stringify({ lightingTemplate: lighting }) } : {}),
      dispose: () => pendingRequests.abort() }
  } catch (error) {
    pendingRequests.abort()
    throw error
  }
}
