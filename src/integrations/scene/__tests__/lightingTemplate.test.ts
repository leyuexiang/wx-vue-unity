import { expect, it, vi } from 'vitest'
import { createSceneDefinition, MemorySceneRuntime } from '@/scene-platform'
import { createScenePreviewRuntimeLoader } from '../scenePreviewRuntimeLoader'
import { createEmptyDataConfig } from '@/types/data-config'
import { createEmptyPublicRequest } from '@/views/sceneEdit/SceneRightPanel/components/RightDataPanel/rightDataPanelDataHelpers'
import { preserveUneditedThreeDDomain } from '../twoDPackagePreservation'
import { projectSceneForUnity, projectSceneForUnityLoadedInstances } from '@/unity-runtime/runtime/projectSceneForUnity'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { validateEditorSceneAssets } from '../editorSceneAssetValidation'
import { readLightingTemplate } from '@/scene-core/model/lightingTemplate'
import { readSceneGlobalStateFromDefinition } from '../editorSceneGlobalStateAdapter'
import { saveActiveEditorSceneAsTemplate } from '../editorDim3dSceneTemplateService'

/** 使用跨平台不同资产号、逻辑键共享的最小样例，检测错误回退网页修订。 */
const manifest = (prefix: string) => ({
  lightmapsMode: 'NonDirectional', requiredCapabilities: ['baked-color'],
  resources: ['model/car', 'scene-lighting/room'].map((resourceKey, index) => ({
    resourceKey, assetId: prefix + index, revision: '7', contentHash: 'a'.repeat(64), manifestSha256: 'b'.repeat(64),
  })),
})
const lightingTemplate = {
  templateSceneId: '123', templateVersionNo: 2, lightingResourceKey: 'scene-lighting/room',
  platformManifests: { WebGL: manifest('20'), StandaloneWindows64: manifest('10') },
}
const scene = createSceneDefinition({
  id: '801', name: '固定修订', type: 'local3d',
  coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true },
  settings: { dependencies: { lightingTemplate } },
  objects: ['left', 'right'].map((key, order) => ({
    id: String(1001 + order), placementKey: key, type: 'model', name: key, order, locked: false, visible: true,
    transform: { kind: 'local', position: [order, 0, 0], rotation: [0, order * Math.PI * 8 / 9, 0], scale: [18, 0.3, 14] },
    asset: { id: 'model/car', kind: 'unity-model', url: 'unity-resource://200', metadata: { assetId: '200' } },
  })),
})
const reopen = (payload: ReturnType<typeof serializeSceneDefinitionToFourPackages>) =>
  assembleSceneDefinitionFromRuntimeFragments({ manifest: { fragmentType: 'manifest', fragmentKey: scene.id,
    contentJson: JSON.stringify(payload) }, options: { sceneId: scene.id } })

// 椭球上按锚点东、天、北方向偏移 [12000, 30, 8000] 米，转到物体当地坐标系。
it.each([
  { headingDegrees: 0, longitude: 104.19197673866374, latitude: 30.644894965040997, height: 546.3151816362515,
    heading: 0.001113600783403649, pitch: 0.001879630515270847, roll: 0.0012593410934989848,
    quaternion: [0.0006291468401582169, -0.0009401653879021701, -0.0005562082328830207, 0.9999992054475337] },
  { headingDegrees: 90, longitude: 104.15009696222562, latitude: 30.464539134918184, height: 546.3466317877173,
    heading: 1.5715357813745392, pitch: 0.0018890452420621262, roll: 0.0012531004087192876,
    quaternion: [0.0002252511687776844, 0.0011108325859871346, 0.7073672968461358, -0.7068452607646654] },
])('地理模板 $headingDegrees° 长偏移保存重开和迁移地图原点保持锚点、实例及姿态', ({ headingDegrees, quaternion, ...pose }) => {
  const geoAnchor = { longitude: 104.0668, latitude: 30.5728, height: 500 }
  const template = { ...lightingTemplate, geoAnchor, headingDegrees }
  const initial = createSceneDefinition({
    id: scene.id, name: '地理光照', type: 'gis',
    coordinateSystem: { kind: 'wgs84', defaultLongitude: geoAnchor.longitude, defaultLatitude: geoAnchor.latitude,
      defaultHeight: 0, terrainEnabled: false },
    settings: { dependencies: { lightingTemplate: template }, three: { gis: { originConfigured: true } } },
    objects: [{ ...scene.objects[0]!, transform: { kind: 'geo', altitudeMode: 'absolute', scale: 1, ...pose } }],
  })
  const restored = reopen(serializeSceneDefinitionToFourPackages(initial))
  const relocated = reopen(serializeSceneDefinitionToFourPackages({ ...restored, coordinateSystem: {
    kind: 'wgs84', defaultLongitude: 104.1668, defaultLatitude: 30.6728, defaultHeight: 120, terrainEnabled: false,
  } }))
  for (const platform of ['WebGL', 'StandaloneWindows64'] as const) {
    for (const current of [restored, relocated]) {
      const draft = projectSceneForUnity(current, true, true, { platform, revisionNo: 1 })
      expect(draft.geospatial?.origin).toEqual(current === restored ? [104.0668, 30.5728, 0] : [104.1668, 30.6728, 120])
      expect(draft.lightingTemplate).toMatchObject({ geoAnchor, headingDegrees })
      const transform = draft.objects[0]!.transform
      expect(transform.position).toEqual([pose.longitude, pose.latitude, pose.height])
      const actual = transform.rotation.value
      const sign = Math.sign(actual[3]! * quaternion[3]!)
      quaternion.forEach((value, index) => expect(actual[index]).toBeCloseTo(sign * value, 11))
    }
  }
})

it.each([['directional'], ['shadow-mask'], ['light-probes'], ['reflection-probes'],
  ['directional', 'shadow-mask', 'light-probes', 'reflection-probes']].map(keys => ({ keys })))(
  '保存重开并按双平台原样投影扩展能力 $keys', ({ keys }) => {
    const template = structuredClone(lightingTemplate)
    const lightmapsMode = keys.includes('directional') ? 'CombinedDirectional' : 'NonDirectional'
    const requiredCapabilities = ['baked-color', ...keys]
    for (const entry of Object.values(template.platformManifests)) Object.assign(entry, { lightmapsMode, requiredCapabilities })
    const restored = reopen(serializeSceneDefinitionToFourPackages({ ...scene, settings: { dependencies: { lightingTemplate: template } } }))
    for (const platform of ['WebGL', 'StandaloneWindows64'] as const) {
      expect(projectSceneForUnity(restored, true, true, { platform, revisionNo: 1 }).lightingTemplate)
        .toMatchObject({ platform, lightmapsMode, requiredCapabilities })
    }
    template.platformManifests.WebGL = manifest('20')
    expect(() => readLightingTemplate(template)).toThrow('两平台的能力组合不一致')
  })

it.each([[], ['light-probes'], ['baked-color', 'directional'], ['baked-color', 'unknown'],
  ['baked-color', 'shadow-mask', 'shadow-mask'], ['baked-color', 'reflection-probes', 'light-probes']]
  .map(keys => ({ keys })))('拒绝能力缺失、未知、重复、乱序或方向模式不符 $keys', ({ keys }) => {
  const template = structuredClone(lightingTemplate)
  template.platformManifests.WebGL.requiredCapabilities = keys
  expect(() => readLightingTemplate(template)).toThrow('光照清单能力')
})

it.each(['threeD', 'all'] as const)('另存 %s 普通模板在请求前拒绝光照依赖或孤立摆放键', async saveScope => {
  const saveTemplate = vi.fn()
  for (const source of [scene, { ...scene, objects: [] }, { ...scene, settings: {} }]) {
    await expect(saveActiveEditorSceneAsTemplate({
      name: '行业模板', templateType: 'dim3d_template_industry', category: 'BASE', saveScope,
    }, { scene: source, sceneApi: null, widgetSceneFragment: null, saveTemplate })).rejects.toThrow('美术入口发布')
  }
  expect(saveTemplate).not.toHaveBeenCalled()
})

it('光照派生场景允许另存二维模板且移除光照依赖与摆放键', async () => {
  const saveTemplate = vi.fn(async body => ({ code: 200, data: {
    sceneId: '2095342911956561921', sceneKind: 'TEMPLATE' as const, saveScope: body.saveScope,
  } }))
  await saveActiveEditorSceneAsTemplate({
    name: '行业模板', templateType: 'dim3d_template_industry', category: 'BASE', saveScope: 'twoD',
  }, { scene, sceneApi: null, widgetSceneFragment: null, saveTemplate })
  const body = saveTemplate.mock.calls[0]![0]
  expect(JSON.parse(body.threeDJson).objects).toEqual([])
  expect(JSON.parse(body.dependenciesJson)).not.toHaveProperty('lightingTemplate')
  expect(scene.objects[0]?.placementKey).toBe('left')
})

it('保存重开维持平台、摆放、非均匀缩放和弧度旋转，删空只移除模型拥有者', () => {
  const restored = reopen(serializeSceneDefinitionToFourPackages(scene))
  expect(validateEditorSceneAssets(restored).valid).toBe(true)
  const projected = projectSceneForUnity(restored, true, true, { platform: 'StandaloneWindows64', revisionNo: 3 })
  expect(projected.resources).toMatchObject([{ assetId: '100', revision: '7' }, { assetId: '101', kind: 'LIGHTING' }])
  expect(projected.objects[1]?.transform.scale).toEqual([18, 0.3, 14])
  expect(projected.objects[1]?.transform.rotation.value[1]).toBeCloseTo(Math.sin(80 * Math.PI / 180))
  expect(projected.objects.map(item => item.placementKey)).toEqual(['left', 'right'])
  const empty = projectSceneForUnityLoadedInstances(restored, new Set(), true, true, { platform: 'WebGL', revisionNo: 3 })
  expect(empty.resources).toMatchObject([{ assetId: '201', kind: 'LIGHTING' }])
  const saved = serializeSceneDefinitionToFourPackages({ ...restored, objects: [] })
  expect(JSON.parse(saved.dependenciesJson)).toMatchObject({ lightingTemplate, resources: [] })
})

it.each([false, true])('普通和光照场景二次重开保持交互目标、公共请求与默认环境，光照=%s', baked => {
  const input = structuredClone(scene)
  if (!baked) {
    input.settings = {}
    input.objects.forEach(item => {
      delete item.placementKey
      item.asset = { id: '200', kind: 'unity-model', url: 'unity-resource://200' }
    })
  }
  const config = createEmptyDataConfig()
  config.request = { type: 'public', config: { publicRequestId: 'vehicle-data' } }
  input.settings.publicRequests = [{ ...createEmptyPublicRequest(), id: 'vehicle-data', name: '车辆状态' }]
  const interactiveEvent = [{ id: 'car-click', actionList: [{ actionTargetUuid: '1002' }] }]
  input.objects[0]!.metadata = { dataConfig: config, interactiveEvent }
  const original = projectSceneForUnity(input, true, true, { platform: 'WebGL', revisionNo: 1 })
  const once = reopen(serializeSceneDefinitionToFourPackages(input))
  const twice = reopen(serializeSceneDefinitionToFourPackages(once))
  expect(twice.objects[0]?.metadata).toMatchObject({ interactiveEvent, dataConfig: { request: config.request } })
  expect(twice.settings.publicRequests).toMatchObject([{ publicRequestKey: 'vehicle-data', name: '车辆状态' }])
  expect(readSceneGlobalStateFromDefinition(twice).publicRequests).toMatchObject([{ id: 'vehicle-data', name: '车辆状态' }])
  const after = projectSceneForUnity(twice, true, true, { platform: 'WebGL', revisionNo: 3 })
  expect(after.settings).toEqual(original.settings)
  expect(after.settings.weather).toBeNull()
  expect(after.camera).toEqual(original.camera)
  expect(after.lightingTemplate).toEqual(original.lightingTemplate)
})

it('移动原件并混合新增模型、复制实例及公共请求，保留固定摆放、交互和数据绑定', () => {
  const restored = reopen(serializeSceneDefinitionToFourPackages(scene))
  const car = restored.objects[0]!
  const dataConfig = createEmptyDataConfig()
  dataConfig.request = { type: 'public', config: { publicRequestId: 'vehicle-data' } }
  restored.settings.publicRequests = [{ ...createEmptyPublicRequest(), id: 'vehicle-data', name: '车辆状态' }]
  car.metadata = { dataConfig, interactiveEvent: [{ id: 'car-click', actionList: [{ actionTargetUuid: '1002' }] }] }
  if (car.transform.kind === 'local') car.transform.position = [9, 0, 0]
  restored.objects.push(
    { ...car, placementKey: undefined, metadata: undefined, id: 'copy', order: 2 },
    { ...car, placementKey: undefined, metadata: undefined, id: 'extra', order: 3,
      asset: { id: '999', kind: 'unity-model', url: 'unity-resource://999' } },
  )
  const payload = serializeSceneDefinitionToFourPackages(restored)
  const dependencies = JSON.parse(payload.dependenciesJson)
  expect(dependencies.resources).toMatchObject([{ resourceKey: 'model/car', assetId: '200',
    owners: [{ instanceId: '1001' }, { instanceId: '1002' }, { instanceId: 'copy' }] },
  { resourceKey: '999', owners: [{ instanceId: 'extra' }] }])
  expect(dependencies.resources[0].metadata).toBeUndefined()
  const second = reopen(payload)
  expect(second.objects[0]).toMatchObject({ placementKey: 'left', transform: { position: [9, 0, 0] },
    metadata: { dataConfig: { request: dataConfig.request }, interactiveEvent: [{ id: 'car-click' }] } })
  const projection = projectSceneForUnity(second, true, true, { platform: 'WebGL', revisionNo: 2 })
  expect(projection.resources).toMatchObject([{ assetId: '200', revision: '7' }, { assetId: '999' }, { kind: 'LIGHTING' }])
  expect(projection.resources[1]).not.toHaveProperty('revision')
  expect(projection.objects.filter(item => item.placementKey)).toHaveLength(2)
  for (const preview of [false, true]) {
    expect(() => projectSceneForUnity(second, true, true, { platform: 'StandaloneWindows64', revisionNo: 2, preview }))
      .toThrow('缺少桌面平台资源')
  }
  const desktop = projectSceneForUnityLoadedInstances(second, new Set(['copy']), true, true,
    { platform: 'StandaloneWindows64', revisionNo: 2 })
  expect(desktop.resources[0]).toMatchObject({ assetId: '100', revision: '7' })
  expect(desktop.objects[0]).not.toHaveProperty('placementKey')
  const normal = projectSceneForUnity({ ...second, settings: {}, objects: second.objects.filter(item => item.id === 'extra') },
    true, true, { platform: 'StandaloneWindows64', revisionNo: 2 })
  expect(normal.resources[0]?.assetId).toBe('999')
})

it('副本缺少模板固定键时拒绝使用残留的物理资源编号', () => {
  const copy = { ...scene.objects[0]!, placementKey: undefined, asset: { ...scene.objects[0]!.asset!, id: 'model/missing' } }
  for (const platform of ['WebGL', 'StandaloneWindows64'] as const) {
    expect(() => projectSceneForUnity({ ...scene, objects: [copy] }, true, true, { platform, revisionNo: 1 }))
      .toThrow('固定清单资源')
  }
})

it('固定模型实例配置按平台映射资源号，编辑态身份与原配置不变', () => {
  const instanceDefinition = { schemaVersion: 'jtyf.instance-definition.v1',
    identity: { instanceType: 'Model', instanceId: '1001', sceneId: scene.id },
    resource: { resourceId: '200' }, pages: { base: {}, data: { bindings: [] } } }
  const source = { ...scene, objects: [{ ...scene.objects[0]!, metadata: { instanceDefinition } }] }
  const draft = projectSceneForUnity(source, true, true, { platform: 'StandaloneWindows64', revisionNo: 1 })
  expect(draft.objects[0]?.properties).toMatchObject({ instanceDefinition: { resource: { resourceId: '100' } } })
  expect(instanceDefinition.resource.resourceId).toBe('200')
})

it('正式合并保存删空所有原件时仍保留完整清单，未加载的原件不能被分片保存移除', () => {
  const original = serializeSceneDefinitionToFourPackages(scene)
  const empty = serializeSceneDefinitionToFourPackages({ ...reopen(original), objects: [], streaming: undefined })
  const merge = (deleted: string[]) => preserveUneditedThreeDDomain(
    scene.id, empty, undefined, undefined, new Set(deleted), undefined, original)
  const partial = merge([])
  expect(JSON.parse(partial.threeDJson).objects).toHaveLength(2)
  expect(JSON.parse(partial.dependenciesJson).resources[0].owners).toHaveLength(2)
  const deleted = merge(['1001', '1002'])
  expect(JSON.parse(deleted.dependenciesJson)).toMatchObject({ lightingTemplate, resources: [] })
})

it.each(['light-room', 'light/room', 'scene-lighting/Room', 'scene-lighting/room/a'])('拒绝引擎不接受的光照键 %s', key => {
  expect(() => readLightingTemplate({ ...lightingTemplate, lightingResourceKey: key })).toThrow('光照模板')
})

it.each(['WebGL', 'StandaloneWindows64'] as const)('单平台 %s 保存重开只引用本端，禁止跨端加载', platform => {
  const other = platform === 'WebGL' ? 'StandaloneWindows64' : 'WebGL'
  const selected = lightingTemplate.platformManifests[platform]
  const single = { ...lightingTemplate, platformManifests: { [platform]: selected } }
  const draft = { ...scene, settings: { dependencies: { lightingTemplate: single } } }
  const saved = serializeSceneDefinitionToFourPackages(draft)
  const restored = reopen(saved)
  const projected = projectSceneForUnity(restored, true, true, { platform, revisionNo: 1 })
  expect(projected.resources).toMatchObject(selected.resources.map(({ assetId, revision }) => ({ assetId, revision })))
  expect(JSON.parse(serializeSceneDefinitionToFourPackages(restored).dependenciesJson).lightingTemplate).toEqual(single)
  expect(() => projectSceneForUnity(restored, true, true, { platform: other, revisionNo: 1 })).toThrow('平台')
  expect(() => readLightingTemplate(single, other)).toThrow('平台')
})

it('拒绝缺平台、重复资源、缺修订及重复摆放，禁止降级到最新模型', () => {
  expect(() => projectSceneForUnity(scene)).toThrow('平台')
  for (const platformManifests of [{}, { WebGL: manifest('20'), other: manifest('10') }]) {
    expect(() => readLightingTemplate({ ...lightingTemplate, platformManifests })).toThrow('平台')
  }
  const bad = structuredClone(lightingTemplate)
  bad.platformManifests.WebGL.resources.push(bad.platformManifests.WebGL.resources[0]!)
  expect(() => readLightingTemplate(bad)).toThrow('重复')
  const objects = scene.objects.map(item => ({ ...item, placementKey: 'duplicate' }))
  expect(() => projectSceneForUnity({ ...scene, objects }, true, true, { platform: 'WebGL', revisionNo: 3 })).toThrow('摆放键')
})

it.each(['WebGL', 'StandaloneWindows64'] as const)('固定发布 %s 首包、空批、增量、重入和完整包均保持票据平台', async platform => {
  const packages = serializeSceneDefinitionToFourPackages(scene)
  const publicationId = 'PUB-801'
  const selected = lightingTemplate.platformManifests[platform]
  const lighting = { ...lightingTemplate, platformManifests: { [platform]: selected } }
  // 旧桌面分片可能残留网页端元数据，物理编号以平台目录和顶层声明为准。
  const resource = { resourceKey: 'model/car', kind: 'unity-model', assetId: selected.resources[0]!.assetId,
    metadata: { assetId: '200' } }
  const fragment = (fragmentType: string, contentJson: string) => ({ publicationId, fragmentType, fragmentKey: fragmentType, contentJson })
  const getDependencies = vi.fn(async (_id: string, ids: readonly string[]) => ({
    code: 200, data: ids.map(instanceId => fragment(`instance:${instanceId}`, JSON.stringify({ instanceId, resources: [resource] }))),
  }))
  const fragmentApi = {
    getSceneBasic: async () => ({ code: 200, data: fragment('sceneBasic', packages.sceneJson) }),
    getThreeD: async () => ({ code: 200, data: fragment('threeD', packages.threeDJson) }),
    getTwoD: async () => ({ code: 200, data: fragment('twoD', packages.twoDJson) }),
    getDependencies,
  }
  const makeLoader = (paged: boolean) => createScenePreviewRuntimeLoader({
    sceneId: scene.id, container: {} as HTMLElement, runtimeFactory: () => new MemorySceneRuntime('local3d'),
    fixedPublication: {
      ...packages, platform, sceneId: scene.id, revisionNo: 1, fragmentApi: paged ? fragmentApi : undefined,
      dependenciesJson: JSON.stringify({ lightingTemplate: lighting, resources: paged ? [] : [resource] }),
      resources: { publicationId, ticket: 'isolated', apiBaseUrl: 'https://example.invalid', downloadOrigins: [],
        catalog: { 'model/car': { resourceId: resource.assetId, revision: '7', contentHash: 'a'.repeat(64),
          manifestSha256: 'b'.repeat(64), platform, manifestPath: 'manifest.json', appCompatibility: '1', contentFormat: 'model.gltf.v1' } } },
    },
  })
  const paged = makeLoader(true)
  const complete = makeLoader(false)
  try {
    const first = await paged.load()
    expect(first.scene?.settings.dependencies).toMatchObject({ lightingTemplate: lighting })
    await paged.prepareSceneObjects([])
    expect(getDependencies).not.toHaveBeenCalled()
    const original = await paged.activateSceneObject('1001')
    expect(original?.asset?.version).toBe('7')
    expect(original?.asset?.metadata?.assetId).toBe(resource.assetId)
    expect(await paged.activateSceneObject('1001')).toBe(original)
    expect(getDependencies).toHaveBeenCalledTimes(1)
    const full = await complete.load()
    expect(full.scene?.settings.dependencies).toMatchObject({ lightingTemplate: lighting })
    expect(full.scene?.objects[0]?.asset?.version).toBe('7')
    expect(full.scene?.objects[0]?.asset?.metadata?.assetId).toBe(resource.assetId)
  } finally {
    paged.dispose()
    complete.dispose()
  }
})
