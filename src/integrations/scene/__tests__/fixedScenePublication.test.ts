import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadFixedScenePublication } from '../fixedScenePublication'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'

const transport = vi.hoisted(() => vi.fn())
vi.mock('@/request', () => ({ default: transport }))

const publicationId = 'PUB-400'
const ticket = 't'.repeat(43)
const warehouseWidgetId = 'c3a90b4a-a406-4294-8db7-ce4221aab560'
const initialReplies = () => {
  const header = { publicationId, sceneId: '8', revisionNo: 4 }
  transport.mockResolvedValueOnce({ code: 200, data: { ...header, sceneJson: '{}' } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, threeDJson: '{}' } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, twoDJson: '{}' } })
}
const emptyItem = (instanceId: string) => ({ instanceId, resources: [], dataBindings: [], behaviors: [], deviceBindings: [] })
const model = { resourceKey: 'model-fixed-v2', assetId: '99', kind: 'unity-model', resourceId: '99', revision: '2',
  contentHash: 'a'.repeat(64), manifestSha256: 'b'.repeat(64), contentFormat: 'model.gltf.v1',
  platform: 'WebGL', appCompatibility: '1.0.0', manifestPath: 'manifest.json' }

beforeEach(() => {
  transport.mockReset()
  vi.stubEnv('VITE_UNITY_PUBLICATION_API_ORIGIN', 'https://publication.invalid')
  vi.stubEnv('VITE_UNITY_RESOURCE_DOWNLOAD_ORIGINS', 'https://files.invalid')
})

afterEach(() => vi.unstubAllEnvs())

it.each(['WebGL', 'StandaloneWindows64'] as const)('按 %s 票据先加载光照，拒绝模型分块修订漂移', async platform => {
  const header = { publicationId, sceneId: '8', revisionNo: 4 }
  const light = { ...model, platform, kind: 'LIGHTING', resourceKey: 'scene-lighting/room', contentFormat: 'unity.lighting-manifest.v1' }
  const car = { ...model, platform, resourceKey: 'model/car' }
  const lightingTemplate = { templateSceneId: '701', templateVersionNo: 3, lightingResourceKey: light.resourceKey,
    platformManifests: { [platform]: { lightmapsMode: 'NonDirectional', requiredCapabilities: ['baked-color'],
      resources: [car, light] } } }
  // 即便模型与光照资源提供同样的修订和摘要，也不能将模型格式的目录误当光照加载。
  transport.mockResolvedValueOnce({ code: 200, data: { ...header, sceneJson: '{}' } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, threeDJson: '{}', lightingTemplate,
      resources: [{ ...light, contentFormat: model.contentFormat }] } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, twoDJson: '{}' } })
  await expect(loadFixedScenePublication(publicationId, ticket, undefined, undefined, platform)).rejects.toThrow('场景光照授权')
  transport.mockResolvedValueOnce({ code: 200, data: { ...header, sceneJson: '{}' } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, threeDJson: '{}', lightingTemplate, resources: [light] } })
    .mockResolvedValueOnce({ code: 200, data: { ...header, twoDJson: '{}' } })
  const release = await loadFixedScenePublication(publicationId, ticket, undefined, undefined, platform)
  expect(release.resources.catalog[light.resourceKey]).toMatchObject({ platform, revision: '2' })
  transport.mockResolvedValueOnce({ code: 200, data: { publicationId, items: [emptyItem('100')],
    resourceMetas: [{ ...car, revision: '3' }] } })
  await expect(release.fragmentApi!.getDependencies(publicationId, ['100'])).rejects.toThrow('修订')
  expect(Object.keys(release.resources.catalog)).toEqual([light.resourceKey])
  release.dispose?.()
})

it('首屏只读取三包，实例依赖使用续期票据并保留同一资产的不同固定修订', async () => {
  const updated = { ...model, resourceKey: 'model-fixed-v3', revision: '3' }
  initialReplies()
  const release = await loadFixedScenePublication(publicationId, ticket)
  expect(release.revisionNo).toBe(4)
  expect(Object.keys(release.resources.catalog)).toEqual([])
  expect(transport.mock.calls.map(([url]) => new URL(url).pathname.split('/').at(-1))).toEqual(['sceneBasic', 'threeD', 'twoD'])
  transport.mockResolvedValueOnce({ code: 200, data: {
    publicationId, items: [emptyItem('100'), emptyItem(warehouseWidgetId)], resourceMetas: [model, updated],
  } })
  const renewedTicket = 'r'.repeat(43)
  release.resources.ticket = renewedTicket
  await release.fragmentApi!.getDependencies(publicationId, ['100', warehouseWidgetId])
  expect(transport).toHaveBeenLastCalledWith(expect.stringMatching(/\/dependenciesByinstances$/), expect.objectContaining({
    data: ['100', warehouseWidgetId], headers: { 'X-Scene-Ticket': renewedTicket },
  }))
  expect(release.resources.catalog['model-fixed-v2']?.revision).toBe('2')
  expect(release.resources.catalog['model-fixed-v3']?.revision).toBe('3')
  for (const [url, options] of transport.mock.calls.slice(0, 3)) {
    expect(url).toMatch(/^https:\/\/publication\.invalid\/admin-api\/dim3d\/scene\/publication\/preview/)
    expect(options).toMatchObject({ method: 'POST', headers: { 'X-Scene-Ticket': ticket }, anonymousPublicPreview: true })
    expect(url).not.toContain(ticket)
  }
  release.dispose?.()
})

it.each([
  { publicationId: 'PUB-500', items: [emptyItem('100')], resourceMetas: [model] },
  { publicationId, items: [emptyItem('100')], resourceMetas: [model, model] },
  { publicationId, items: [emptyItem('101')], resourceMetas: [] },
])('拒绝发布不匹配、重复资源键或越界实例，失败不污染资源目录', async (data) => {
    initialReplies()
    const release = await loadFixedScenePublication(publicationId, ticket)
    transport.mockResolvedValueOnce({ code: 200, data })
    await expect(release.fragmentApi!.getDependencies(publicationId, ['100'])).rejects.toThrow()
    expect(Object.keys(release.resources.catalog)).toEqual([])
    release.dispose?.()
  },
)

it('关页取消尚未完成的基础包和实例请求', async () => {
  const close = new AbortController()
  transport.mockImplementation(async (_url, opts) => {
    await new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('请求取消')), { once: true }))
  })
  const startup = loadFixedScenePublication(publicationId, ticket, close.signal)
  close.abort()
  await expect(startup).rejects.toThrow('请求取消')
  expect(transport.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true)
})

it('依赖请求断网提示检查网络，保留同一票据重试且不误报过期', async () => {
  initialReplies()
  const rejected = vi.fn()
  const release = await loadFixedScenePublication(publicationId, ticket, undefined, rejected)
  try {
    const read = () => release.fragmentApi!.getDependencies(publicationId, ['100'])
    transport.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(read()).rejects.toThrow('请检查网络连接后刷新页面')
    expect(rejected).not.toHaveBeenCalled()
    expect(Object.keys(release.resources.catalog)).toHaveLength(0)
    transport.mockResolvedValueOnce({ code: 200, data: { publicationId, items: [emptyItem('100')], resourceMetas: [model] } })
    await read()
    expect(release.resources.catalog[model.resourceKey]?.resourceId).toBe('99')
  } finally {
    release.dispose?.()
  }
})

it('旧票据与续期竞态只重试当前批，当前票据拒绝后通知释放会话', async () => {
  initialReplies()
  const invalidatePreview = vi.fn()
  const release = await loadFixedScenePublication(publicationId, ticket, undefined, invalidatePreview)
  let rejectOld: (error: unknown) => void = () => {}
  transport.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject }))
  transport.mockResolvedValueOnce({ code: 200, data: { publicationId, items: [emptyItem('100')], resourceMetas: [] } })
  const request = release.fragmentApi!.getDependencies(publicationId, ['100'])
  release.resources.ticket = 'r'.repeat(43)
  rejectOld({ status: 401 })
  await expect(request).resolves.toMatchObject({ code: 200 })
  expect(invalidatePreview).not.toHaveBeenCalled()
  transport.mockRejectedValueOnce({ status: 401 })
  await expect(release.fragmentApi!.getDependencies(publicationId, ['100'])).rejects.toMatchObject({ status: 401 })
  expect(invalidatePreview).toHaveBeenCalledTimes(1)
  release.dispose?.()
})

it.each(['dataBindings', 'behaviors', 'deviceBindings'] as const)(
  '拒绝归属其他实例的 %s，即使该实例也在同一批内',
  async (field) => {
    initialReplies()
    const release = await loadFixedScenePublication(publicationId, ticket)
    // 条目编号与业务记录的拥有者必须一致，否则同批组装会把配置装到另一实例。
    transport.mockResolvedValueOnce({ code: 200, data: {
      publicationId,
      items: [{
        ...emptyItem('100'),
        [field]: [JSON.stringify({ owner: { domain: 'threeD', ownerType: 'instance', instanceId: '101' } })],
      }, emptyItem('101')],
      resourceMetas: [model],
    } })
    await expect(release.fragmentApi!.getDependencies(publicationId, ['100', '101']))
      .rejects.toThrow('固定发布实例的依赖条目归属不一致')
    expect(Object.keys(release.resources.catalog)).toEqual([])
    release.dispose?.()
  },
)

it('用正式适配器字段还原发布快照的设备点位及显隐映射', () => {
  const mapping = { kind: 'object', targetPath: 'visible', sourceField: 'value', valueType: 'boolean' }
  const config = { adapterId: 'iot-state', config: { deviceId: 'car', pointCode: 'visible' } }
  const content = {
    sceneJson: { sceneType: 'local3d', name: '发布车模型' },
    threeDJson: { objects: [{ instanceId: 'car-1', targetType: 'model', name: '车', visible: true,
      resourceRefKeys: ['model-fixed-v2'], transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }] },
    twoDJson: {},
    dependenciesJson: {
      resources: [{ resourceKey: 'model-fixed-v2', assetId: '99', kind: 'unity-model' }],
      dataBindings: [{ bindingKey: 'request-1', owner: { domain: 'threeD', ownerType: 'instance', instanceId: 'car-1' },
        source: { type: 'adapter', requestConfig: config }, mappingConfig: { bindings: [mapping] }, enabled: true }],
    },
  }
  const scene = assembleSceneDefinitionFromRuntimeFragments({
    manifest: { publicationId, contentJson: JSON.stringify(content) }, options: { sceneId: '8' },
  })
  expect(scene.objects[0]?.metadata?.dataConfig).toMatchObject({
    requests: [{ enabled: true, request: { type: 'adapter', config }, bindings: [mapping] }],
  })
})
