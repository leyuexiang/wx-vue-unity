import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createSceneDefinition, createViewportHost, type SceneObject, type ViewportHost } from '@/scene-platform'
import { createUpdateLuaComponentCommand } from '@/scene-platform/commands/updateLuaComponentCommand'
import { createEmptyDataConfig } from '@/types/data-config'
import { clearActiveSceneViewportHost, setActiveSceneViewportHost } from '../editorScenePlatformHost'
import { saveEditorSceneDefinition } from '../editorSceneSaveAdapter'
import { serializeSceneDefinitionToFourPackages, type SceneFourPackagePayload } from '../sceneFourPackage'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { releaseOriginalScenePackages, retainOriginalScenePackages } from '../twoDPackagePreservation'
import { copyEditorSceneSubtrees } from '../editorSceneSubtreeCopy'
import { deleteEditorSceneSubtrees } from '../editorSceneSubtreeDeletion'
import { dispatchEditorHistory } from '../editorSceneUndoRedoAdapter'
import { setEditorSceneObjectDataConfig } from '../editorSceneDataConfigAdapter'
import { UnityEditorSceneRuntime } from '@/unity-runtime/runtime/UnityEditorSceneRuntime'
import { createEditorSceneDataPollingController } from '../editorSceneDataPollingController'

const sceneId = '8147'
let active: ViewportHost | undefined
const data = (id: string) => {
  const config = createEmptyDataConfig()
  config.request = { type: 'static', config: { data: [{ id, position: [1, 2, 3] }] } }
  config.bindings = [{ kind: 'object-custom', sourceField: 'id', targetPath: 'points.id' },
    { kind: 'object-custom', sourceField: 'position', targetPath: 'points.position' }]
  return config
}
const reopen = (payload: SceneFourPackagePayload, sceneType: 'local3d' | 'gis' = 'local3d') =>
  assembleSceneDefinitionFromRuntimeFragments({ manifest: { contentJson: payload }, options: { sceneId, sceneType } })

/** 使用正式保存、恢复和历史入口，只有后端响应及渲染边界采用测试替身。 */
async function setup(type: 'local3d' | 'gis' = 'local3d', runtime?: UnityEditorSceneRuntime) {
  setActivePinia(createPinia())
  const point: SceneObject = {
    id: 'point-original', name: '打点', type: 'component', order: 0, visible: true, locked: false,
    transform: type === 'gis'
      ? { kind: 'geo', longitude: 110, latitude: 19, height: 8, heading: 0, pitch: 0, roll: 0, scale: 1 }
      : { kind: 'local', position: [1, 2, 3], rotation: [0, 0, 0], scale: 1 },
    component: { componentId: 'point', schemaVersion: 1, coordinateMode: type === 'gis' ? 'geo' : 'local',
      properties: { scale: 2, visible: true, alarmColor: '#ff0000' }, resourceIds: ['1234'] },
    metadata: { dataConfig: data('sensor-1'), statusList: [{ id: 'status', statusName: '告警状态', isOpen: true }],
      interactiveEvent: [{ id: 'click', eventName: '点位点击', isOpen: true }] },
  }
  const scene = createSceneDefinition({ id: sceneId, name: 'Point M5 回归', type,
    coordinateSystem: type === 'gis' ? { kind: 'wgs84', terrainEnabled: false, defaultLongitude: 110, defaultLatitude: 19, defaultHeight: 8 }
      : { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true }, objects: [point] })
  const host = createViewportHost({ container: {} as HTMLElement, scene, runtimeFactory: runtime ? () => runtime : undefined })
  active = host
  await host.mount()
  setActiveSceneViewportHost(host)
  const store = host.getStore(), commandBus = host.getCommandBus()
  const saveAll = vi.fn(async (_body: SceneFourPackagePayload) => ({ code: 200, data: { sceneId, conflict: false } }))
  const save = async () => {
    await saveEditorSceneDefinition({ saveContext: { sceneId, lockToken: 'test-lock' }, dim3dSaveOptions: { saveAll } })
    const { sceneJson, threeDJson, twoDJson, dependenciesJson } = saveAll.mock.lastCall![0]
    return { sceneJson, threeDJson, twoDJson, dependenciesJson }
  }
  return { host, store, commandBus, save, saveAll, point }
}

afterEach(() => {
  clearActiveSceneViewportHost()
  active?.dispose()
  releaseOriginalScenePackages(sceneId)
  vi.restoreAllMocks()
})

describe('Point M5 持久化和编辑回放', () => {
  it('复制和撤销删除等待新根就绪再发点，原件集合保留，同编号重开不复用旧行', async () => {
    // 模拟播放器接收草稿后释放原有根；由真实桥接、轮询器和命令总线协调重建。
    const runtime = new UnityEditorSceneRuntime('local3d', { mode: 'webgpu', getHost: () => null, onStatus: vi.fn() })
    vi.spyOn(runtime, 'mount').mockResolvedValue(undefined)
    const rows = new Map<string, number>()
    const mounted = vi.fn()
    runtime.subscribeObjectLifecycle(mounted)
    const unity = {
      loadScene: vi.fn(async (draft: { objects: { instanceId: string }[] }, options?: { preserveComponentRows?: boolean }) => {
        await Promise.resolve()
        const previous = new Map(rows)
        rows.clear()
        for (const { instanceId } of draft.objects) rows.set(instanceId, options?.preserveComponentRows ? previous.get(instanceId) ?? 0 : 0)
      }),
      applyPointRows: vi.fn(async (id: string, input: { source: unknown[] }) => {
        if (!rows.has(id)) throw new Error('组件未就绪')
        rows.set(id, input.source.length)
      }),
      setSelection: vi.fn(), disconnect: vi.fn(async () => undefined),
    }
    Object.assign(runtime, { unity })
    const { host, point, commandBus } = await setup('local3d', runtime)
    const polling = createEditorSceneDataPollingController({ getViewportHost: () => host })
    try {
      await polling.start()
      expect(rows.get(point.id)).toBe(1)
      await copyEditorSceneSubtrees(host, [point.id])
      const id = host.getStore().getSelectedObjectId()!
      await polling.start()
      expect(mounted).toHaveBeenCalledWith({ type: 'mounted', objectId: id })
      expect(rows).toEqual(new Map([[point.id, 1], [id, 1]]))
      await deleteEditorSceneSubtrees(host, [id])
      expect(rows.has(id)).toBe(false)
      await dispatchEditorHistory('undo', { commandBus, onError: error => { throw error } })
      await polling.start()
      expect(rows).toEqual(new Map([[point.id, 1], [id, 1]]))
    } finally { polling.dispose() }
    await host.replaceScene(host.getStore().getScene())
    expect(rows.get(point.id)).toBe(0)
  })

  it.each(['local3d', 'gis'] as const)('%s 四包保存恢复类型、属性、绑定、状态和事件，剥离运行诊断', async type => {
    const { store, point, save } = await setup(type)
    // 防止会话中意外附加的租约和诊断穿透持久化白名单。
    store.upsertObject({ ...point, component: Object.assign({}, point.component, { lease: 'old-lease', points: [{ id: 'live' }] }),
      metadata: { ...point.metadata, componentRuntime: { lease: 'old-lease', errorCode: 'TEMP' },
        $pointState: { total: 1 }, $pointEvent: { id: 'live' } } })
    const payload = await save()
    const target = JSON.parse(payload.threeDJson).components[0]
    expect(target).toMatchObject({ instanceId: point.id, targetType: 'component', contentJson: { component: point.component } })
    expect(JSON.stringify(payload)).not.toContain('old-lease')
    expect(JSON.stringify(payload)).not.toContain('componentRuntime')
    expect(target.contentJson.metadata ?? {}).not.toHaveProperty('$pointState')
    expect(target.contentJson.metadata ?? {}).not.toHaveProperty('$pointEvent')
    expect(reopen(payload, type).objects[0]).toMatchObject({ ...point, metadata: {
      statusList: point.metadata!.statusList, interactiveEvent: point.metadata!.interactiveEvent,
      dataConfig: { request: data('sensor-1').request, bindings: data('sensor-1').bindings },
    } })
  })

  it.each([false, true])('重开历史组件后，无修改和编辑保存均剔除会话字段，保留同名业务数据（字符串=%s）', async asString => {
    const { store, commandBus, point, save } = await setup()
    const payload = serializeSceneDefinitionToFourPackages(store.getScene())
    const threeD = JSON.parse(payload.threeDJson), target = threeD.components[0]
    // 模拟旧快照夹带运行数据。扩展内部同名键和规则里的字段路径不能被递归删除。
    const vendor = { points: [7], lease: 'business', field: '$pointState.total' }
    target.metadata = { componentRuntime: { lease: 'expired' }, vendor }
    const content = target.contentJson
    Object.assign(content.component, { lease: 'expired', points: [{ id: 'live' }], vendor })
    content.metadata = { componentRuntime: { error: 'TEMP' }, $pointState: { total: 1 }, $pointEvent: { id: 'live' }, vendor }
    if (asString) target.contentJson = JSON.stringify(content)
    const original = { ...payload, threeDJson: JSON.stringify(threeD) }
    store.loadScene(reopen(original))
    retainOriginalScenePackages(sceneId, original)
    for (const scale of [2, 3]) {
      if (scale === 3) commandBus.execute(createUpdateLuaComponentCommand(point.id, { properties: { scale }, resourceIds: [] }))
      const saved = JSON.parse((await save()).threeDJson).components[0]
      const body = asString ? JSON.parse(saved.contentJson) : saved.contentJson
      expect(saved.metadata).toEqual({ vendor })
      expect(body.metadata).toEqual({ vendor })
      expect(body.component).toMatchObject({ vendor, properties: { scale } })
      expect(body.component).not.toHaveProperty('lease')
      expect(body.component).not.toHaveProperty('points')
    }
    expect(store.getObject(point.id)?.metadata).not.toHaveProperty('componentRuntime')
  })

  it.each([false, true])('组件编辑保留原档未知扩展与正文格式（字符串=%s），撤销重做仍保留', async asString => {
    const { store, commandBus, point, save } = await setup()
    const payload = serializeSceneDefinitionToFourPackages(store.getScene())
    const threeD = JSON.parse(payload.threeDJson), target = threeD.components[0]
    const content = { ...target.contentJson, vendorContent: { keep: 1 },
      component: { ...target.contentJson.component, vendorConfig: { revision: 7, values: [1, 2] } } }
    target.contentJson = asString ? JSON.stringify(content) : content
    retainOriginalScenePackages(sceneId, { ...payload, threeDJson: JSON.stringify(threeD) })
    commandBus.execute(createUpdateLuaComponentCommand(point.id, { properties: { scale: 3 }, resourceIds: [] }))
    for (const scale of [3, 2, 3]) {
      const savedTarget = JSON.parse((await save()).threeDJson).components[0]
      expect(typeof savedTarget.contentJson).toBe(asString ? 'string' : 'object')
      const saved = asString ? JSON.parse(savedTarget.contentJson) : savedTarget.contentJson
      expect(saved).toMatchObject({ vendorContent: { keep: 1 }, component: { properties: { scale }, vendorConfig: content.component.vendorConfig } })
      if (scale === 3 && commandBus.getUndoSize()) commandBus.undo()
      else commandBus.redo()
    }
  })

  it('未接管的停用请求保持停用且保全，编辑可用请求不删除原档记录', async () => {
    const { store, commandBus, point, save } = await setup()
    const payload = serializeSceneDefinitionToFourPackages(store.getScene())
    const dependencies = JSON.parse(payload.dependenciesJson)
    const disabled = structuredClone(dependencies.dataBindings[0])
    disabled.bindingKey = 'disabled-request'
    disabled.enabled = false
    disabled.sortNo = 1
    disabled.contentJson.requestSnapshot.id = 'disabled-request'
    dependencies.dataBindings.push(disabled)
    const original = { ...payload, dependenciesJson: JSON.stringify(dependencies) }
    store.loadScene(reopen(original))
    retainOriginalScenePackages(sceneId, original)
    // 当前面板不支持请求启停；该记录不能被执行，也不能被一次无关编辑删除。
    expect((store.getObject(point.id)!.metadata!.dataConfig as { requests: unknown[] }).requests).toHaveLength(1)
    setEditorSceneObjectDataConfig({ store, commandBus, objectId: point.id, dataConfig: data('sensor-2') })
    const saved = JSON.parse((await save()).dependenciesJson).dataBindings
    expect(saved).toHaveLength(2)
    expect(saved).toContainEqual(disabled)
    expect(saved[0].source.staticData).toEqual([{ id: 'sensor-2', position: [1, 2, 3] }])
  })

  it('新请求编号撞到停用原档时拒绝保存，避免隐式启用', async () => {
    const { store, commandBus, point, save, saveAll } = await setup()
    const payload = serializeSceneDefinitionToFourPackages(store.getScene())
    const dependencies = JSON.parse(payload.dependenciesJson)
    dependencies.dataBindings[0].enabled = false
    retainOriginalScenePackages(sceneId, { ...payload, dependenciesJson: JSON.stringify(dependencies) })
    setEditorSceneObjectDataConfig({ store, commandBus, objectId: point.id, dataConfig: data('new-source') })
    await expect(save()).rejects.toThrow('未接管记录重复')
    expect(saveAll).not.toHaveBeenCalled()
  })

  it('打点补齐旧档资源引用，复制共享同一模型，换模和解绑只移除对应拥有者', async () => {
    const { host, store, commandBus, point, save } = await setup()
    const bind = (id: string, key: string) => commandBus.execute(createUpdateLuaComponentCommand(id, {
      properties: { resource_key: key }, resourceIds: key ? [key] : [],
    }))
    const reload = (saved: SceneFourPackagePayload) => {
      store.loadScene(reopen(saved))
      retainOriginalScenePackages(sceneId, saved)
      expect(store.getObject(point.id)?.asset).toBeUndefined()
    }
    bind(point.id, 'unity-resource://990')
    const original = await save()
    const three = JSON.parse(original.threeDJson)
    const deps = JSON.parse(original.dependenciesJson)
    expect(three.components[0].resourceRefKeys).toEqual(['990'])
    expect(deps.resources).toMatchObject([{ resourceKey: '990', assetId: '990', kind: 'unity-model',
      owners: [{ domain: 'threeD', ownerType: 'instance', instanceId: point.id }] }])
    // 旧版只保存字符串正文中的资源定位符，未生成发布索引。无编辑重存也要补齐。
    three.components[0].resourceRefKeys = []
    three.components[0].contentJson = JSON.stringify(three.components[0].contentJson)
    reload({ ...original, threeDJson: JSON.stringify(three), dependenciesJson: JSON.stringify({ ...deps, resources: [] }) })
    const repaired = await save()
    expect(JSON.parse(repaired.threeDJson).components[0].resourceRefKeys).toEqual(['990'])
    expect(JSON.parse(repaired.dependenciesJson).resources).toEqual(deps.resources)
    reload(repaired)
    expect(await copyEditorSceneSubtrees(host, [point.id])).toBe(true)
    const copy = store.getSelectedObjectId()!
    const shared = await save()
    expect(JSON.parse(shared.dependenciesJson).resources).toMatchObject([
      { resourceKey: '990', owners: [{ instanceId: point.id }, { instanceId: copy }] },
    ])
    reload(shared)
    bind(point.id, 'unity-resource://991')
    const swapped = await save()
    expect(JSON.parse(swapped.dependenciesJson).resources).toMatchObject([
      { resourceKey: '990', owners: [{ instanceId: copy }] },
      { resourceKey: '991', owners: [{ instanceId: point.id }] },
    ])
    reload(swapped)
    bind(point.id, '')
    bind(copy, 'model/car')
    const unbound = await save()
    expect(JSON.parse(unbound.dependenciesJson).resources).toEqual([])
    expect(JSON.parse(unbound.threeDJson).components).toMatchObject([{ resourceRefKeys: [] }, { resourceRefKeys: [] }])
  })

  it('已存实例复制后配置独立，配置撤销重做和删除恢复均可再次保存重开', async () => {
    const { host, store, commandBus, point, save } = await setup()
    const original = await save()
    store.loadScene(reopen(original))
    retainOriginalScenePackages(sceneId, original)
    expect(await copyEditorSceneSubtrees(host, [point.id])).toBe(true)
    const copiedId = store.getSelectedObjectId()!
    expect(copiedId).not.toBe(point.id)
    expect(store.getObject(copiedId)!.component).not.toBe(store.getObject(point.id)!.component)
    commandBus.execute(createUpdateLuaComponentCommand(copiedId, { properties: { scale: 4 }, resourceIds: ['5678'] }))
    setEditorSceneObjectDataConfig({ store, commandBus, objectId: copiedId, dataConfig: data('sensor-copy') })
    expect(store.getObject(point.id)!.component).toEqual(point.component)
    expect(reopen(await save()).objects.find(object => object.id === copiedId)).toMatchObject({
      component: { properties: { scale: 4 }, resourceIds: ['5678'] }, metadata: { dataConfig: { request: data('sensor-copy').request } },
    })
    const options = { commandBus, onError: (error: unknown) => { throw error } }
    expect(await dispatchEditorHistory('undo', options)).toBe(true)
    expect(await dispatchEditorHistory('undo', options)).toBe(true)
    expect(store.getObject(copiedId)!.component).toEqual(point.component)
    expect(await dispatchEditorHistory('redo', options)).toBe(true)
    expect(await dispatchEditorHistory('redo', options)).toBe(true)
    const beforeDelete = structuredClone(store.getObject(copiedId))
    expect(await deleteEditorSceneSubtrees(host, [copiedId])).toBe(true)
    expect(reopen(await save()).objects.map(object => object.id)).toEqual([point.id])
    expect(await dispatchEditorHistory('undo', options)).toBe(true)
    expect(store.getObject(copiedId)).toEqual(beforeDelete)
    expect(reopen(await save()).objects).toHaveLength(2)
  })
})
