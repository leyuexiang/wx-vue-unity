import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import { mapEditorCreationToSceneObject } from '@/scene-platform/editor/editorSceneObjectMapper'
import { DRAG_MODEL_ENUM, MODEL_ENUM } from '@/enums'
import { customDataList, geometryDataList } from '@/config/leftDragDataList'
import { createSceneDefinition, createViewportHost, createUpdateLuaComponentCommand, createUpdateObjectExtensionsCommand, createUpdateObjectTransformCommand, type ViewportHost } from '@/scene-platform'
import type { SceneDefinition as UnityScene } from '@/scene-core'
import type { FileModel } from '@/types/threeScene'
import { UnityEditorSceneRuntime } from '@/unity-runtime/runtime/UnityEditorSceneRuntime'
import type { UnityCameraState, UnityEventEnvelope, UnityRequestEnvelope } from '@/unity-runtime/protocol/types'
import type { UnityTransport } from '@/unity-runtime/connection/UnityTransport'
import type { Dim3dSceneSaveAllBody } from '@/servers/manual/dim3d/api/sceneRuntime'
import { createMoveSceneNodeCommand } from '@/scene-platform/commands/moveSceneNodeCommand'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { createEditorUnityGroup, createEditorUnityObject } from '../editorUnityCreationAdapter'
import { preserveUneditedThreeDDomain, releaseOriginalScenePackages, retainOriginalScenePackages } from '../twoDPackagePreservation'
import { saveEditorSceneToDim3d } from '../editorDim3dSceneSaveService'
import { saveEditorSceneDefinition } from '../editorSceneSaveAdapter'
import { createEditorSceneSaveStateTracker } from '../editorSceneSaveState'
import { setActiveSceneViewportHost, clearActiveSceneViewportHost } from '../editorScenePlatformHost'
import { renameEditorSceneObjectWithCommand } from '../editorSceneObjectMutationAdapter'
import { applySceneObjectVisibilityToStore } from '../editorSceneVisibilityAdapter'
import { copyEditorSceneSubtrees } from '../editorSceneSubtreeCopy'
import { deleteEditorSceneSubtrees } from '../editorSceneSubtreeDeletion'
import { dispatchEditorHistory } from '../editorSceneUndoRedoAdapter'
import { runConfirmedEditorCommand } from '../editorSceneCommandTransaction'
import { getStagePointerCoordinate } from '@/utils/renderScene/pointerCoordinate'

/** 只替换播放器边界，实际执行对象映射、命令历史、桥接、双端投影和保存序列化。 */
const hosts: ViewportHost[] = []
const sceneId = '2089645792212000769'
afterEach(() => {
  clearActiveSceneViewportHost()
  hosts.splice(0).forEach((host) => host.dispose())
  releaseOriginalScenePackages(sceneId)
})
const setup = async (type: 'local3d' | 'gis' = 'local3d', mode: 'cloud' | 'webgpu' = 'webgpu') => {
  const scene = createSceneDefinition({ id: sceneId, name: '拖拽场景', type,
    coordinateSystem: type === 'gis'
      ? { kind: 'wgs84', defaultLongitude: 110, defaultLatitude: 19, defaultHeight: 5, terrainEnabled: false }
      : { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true } })
  let host: ViewportHost
  const onWarnings = vi.fn()
  const runtime = new UnityEditorSceneRuntime(type, { mode, getHost: () => host, onStatus: vi.fn(), onWarnings })
  const unity = { createObject: vi.fn(async (_object: UnityScene['objects'][number]) => {}), deleteComponent: vi.fn(async (_id: string) => {}),
    loadScene: vi.fn(async (_draft: UnityScene) => {}), updateObject: vi.fn(async (_object: UnityScene['objects'][number]) => {}),
    setSelection: vi.fn(), disconnect: vi.fn(async () => {}) }
  Object.assign(runtime, { unity })
  vi.spyOn(runtime, 'mount').mockResolvedValue(undefined)
  host = createViewportHost({ container: {} as HTMLElement, scene, runtimeFactory: () => runtime })
  // 与正式仓储加载保持一致，验证新增模型能穿过保存服务的原三维包保护。
  retainOriginalScenePackages(scene.id, serializeSceneDefinitionToFourPackages(scene))
  hosts.push(host)
  await host.mount()
  unity.loadScene.mockClear()
  const model: FileModel = reactive({ name: '资源模型', modelType: DRAG_MODEL_ENUM.CustomModel, icon: '',
    filePath: 'https://assets.test/model.glb', fileType: MODEL_ENUM.GLB,
    resourceAsset: { id: 'published-model', url: 'https://assets.test/model.glb', version: 'v1' } })
  const create = (item = model, isActive = () => true) => createEditorUnityObject(item,
    { clientX: 250, clientY: 180 }, { host, isActive })
  return { host, runtime, unity, model, create, onWarnings }
}

describe('画布模型拖拽入口', () => {
  it.each(['webgpu', 'cloud'] as const)('%s 以碰撞盒创建模型，并同步碰撞切换和撤销', async mode => {
    const { host, unity, create } = await setup('local3d', mode)
    setActiveSceneViewportHost(host)
    const id = (await create())!
    const commandBus = host.getCommandBus()
    const config = { enabled: true, type: 'mesh' }
    expect(unity.loadScene.mock.lastCall?.[0].objects[0]?.properties.modelCollision).toEqual({ enabled: true, type: 'box' })

    // 使用基础面板同一事务入口，检查已有实例的更新不会通过重载整场景补偿。
    unity.loadScene.mockClear()
    expect(await runConfirmedEditorCommand(host, 'execute', createUpdateObjectExtensionsCommand(id, {
      metadata: { modelCollision: config },
    }), () => true)).toBe(true)
    const expectCollision = (expected: { enabled: boolean; type: string }) => {
      expect(unity.updateObject).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: id,
        properties: expect.objectContaining({ modelCollision: expected }),
      }), undefined)
    }
    expectCollision(config)
    expect(await dispatchEditorHistory('undo', { commandBus, onError: (error) => { throw error } })).toBe(true)
    expectCollision({ enabled: true, type: 'box' })
    expect(await dispatchEditorHistory('redo', { commandBus, onError: (error) => { throw error } })).toBe(true)
    expectCollision(config)
    expect(unity.loadScene).not.toHaveBeenCalled()
  })

  it('Web 命令与四包读取完整草稿，投影不查询播放器中已卸载的模型表现', async () => {
    setActivePinia(createPinia())
    const { host, unity, create } = await setup()
    setActiveSceneViewportHost(host)
    const id = (await create())!
    const parent = (await createEditorUnityGroup(host, () => true))!
    const store = host.getStore()
    const commandBus = host.getCommandBus()
    store.setSelectedObjectId(null)
    store.updateSceneStreaming({
      groups: [],
      chunks: [{ id: 'chunk', sceneId, bounds: { type: 'sphere', center: [0, 0, 0], radius: 10 },
        objectIds: [id], assetIds: ['published-model'] }],
    })
    await host.getBridge().flush()
    const history = (direction: 'undo' | 'redo') =>
      dispatchEditorHistory(direction, { commandBus, onError: (error) => { throw error } })
    unity.loadScene.mockClear()
    expect(renameEditorSceneObjectWithCommand({ store, commandBus, objectId: id, name: '卸载后改名' }).status).toBe('applied')
    expect(applySceneObjectVisibilityToStore({ store, commandBus, objectId: id, visible: false }).status).toBe('applied')
    await host.getBridge().flush()
    // 普通编辑只传对象正文，可选的运行时专用参数保持为空。
    expect(unity.updateObject).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: id, name: '卸载后改名', visible: false }), undefined)
    expect(await history('undo')).toBe(true)
    expect(unity.updateObject).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: id, visible: true }), undefined)
    expect(await history('undo')).toBe(true)
    expect(unity.updateObject).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: id, name: '资源模型' }), undefined)
    expect(await history('redo')).toBe(true)
    expect(await history('redo')).toBe(true)
    expect(unity.loadScene).not.toHaveBeenCalled()

    const position = store.getObjectWorldMatrix(id)[3]
    expect(await runConfirmedEditorCommand(host, 'execute', createMoveSceneNodeCommand(store, id, parent), () => true)).toBe(true)
    expect(store.getObjectWorldMatrix(id)[3]).toEqual(position)
    expect(await copyEditorSceneSubtrees(host, [id])).toBe(true)
    const copy = store.getSelectedObjectId()!
    expect(copy).not.toBe(id)
    expect(await deleteEditorSceneSubtrees(host, [id])).toBe(true)
    expect(unity.loadScene.mock.lastCall?.[0].objects.map(object => object.instanceId)).not.toContain(id)
    expect(await history('undo')).toBe(true)
    const projection = unity.loadScene.mock.lastCall![0]
    expect(projection.objects).toContainEqual(expect.objectContaining({ instanceId: id, parentInstanceId: parent, name: '卸载后改名', visible: false }))
    expect(projection.objects).toContainEqual(expect.objectContaining({ instanceId: copy, parentInstanceId: parent, visible: false }))
    expect(projection.streaming?.chunks[0]?.objectIds).toEqual([id, copy])

    const serialized = serializeSceneDefinitionToFourPackages(store.getScene())
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(serialized) },
      options: { sceneId, sceneType: 'local3d' },
    })
    expect(reopened.objects.find(object => object.id === id)).toMatchObject({ parentInstanceId: parent, name: '卸载后改名', visible: false })
    expect(reopened.streaming?.chunks[0]?.objectIds).toEqual([id, copy])
  })

  it('空业务分组进入 Unity 和四包，撤销和重做复用编号', async () => {
    const { host, unity } = await setup()
    setActiveSceneViewportHost(host)
    const id = await createEditorUnityGroup(host, () => true)
    expect(id).toBeTruthy()
    expect(host.getStore().getObject(id!)).toMatchObject({ type: 'group', name: '新建分组' })
    expect(host.getStore().getSelectedObjectId()).toBe(id)
    expect(unity.loadScene.mock.lastCall?.[0].objects).toContainEqual(expect.objectContaining({ instanceId: id, objectType: 'group' }))
    const serialized = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    expect(JSON.parse(serialized.threeDJson).components).toContainEqual(expect.objectContaining({ instanceId: id, targetType: 'group' }))
    const bus = host.getCommandBus()
    expect(bus.undo()).toBe(true)
    expect(host.getStore().getObject(id!)).toBeNull()
    expect(bus.redo()).toBe(true)
    expect(host.getStore().getObject(id!)?.id).toBe(id)
  })

  it('将三维资源交给正式创建链路，不再被二维阶段的占位提示拦截', () => {
    // 入口契约防止后续迁移再次留下硬编码返回；运行时行为由下方的集成用例覆盖。
    const canvas = readFileSync(new URL('../../../views/sceneEdit/SceneCenter/SceneCanvas/index.vue', import.meta.url), 'utf8')
    expect(canvas.includes('三维资源将在二维验收后接入 Unity')).toBe(false)
    expect(canvas).toContain('await createEditorUnityObject(')
  })
})

describe('等待 Unity 变换后保存', () => {
  // 只替换播放器通道，实际走提交事件、变换命令、快照和四包保全合并。
  it.each(['webgpu', 'cloud'] as const)('在 %s 上等待迟到的松手提交，并按实际保存快照更新历史', async mode => {
    const { host, runtime, create } = await setup('local3d', mode)
    const id = (await create())!
    const initial = host.getStore().getObject(id)!.transform
    const original = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    const threeD = JSON.parse(original.threeDJson)
    const deferred = { instanceId: 'unloaded', targetType: 'vendorModel', extension: { keep: true } }
    threeD.objects.push(deferred)
    const twoD = JSON.parse(original.twoDJson)
    twoD.vendorLayout = { keep: true }
    retainOriginalScenePackages(sceneId, { ...original, threeDJson: JSON.stringify(threeD), twoDJson: JSON.stringify(twoD) })

    let confirm!: () => void
    const waiting = new Promise<void>(resolve => { confirm = resolve })
    const listeners = new Map<string, (event: UnityEventEnvelope<unknown>) => void>()
    const request = vi.fn(async (method: string, envelope: UnityRequestEnvelope<unknown>) => {
      if (method === 'editor.v1.transform.flush') await waiting
      return { success: true, requestId: envelope.requestId, protocolVersion: 1, payload: {
        protocolVersion: 1,
        capabilities: { sceneTypes: ['local3d'], objectTypes: ['model'], gizmoModes: [], features: { 'transform.flush': true } },
      } }
    })
    const marker = vi.fn(() => 17)
    const transport = {
      connect: async () => {}, disconnect: async () => {}, notify: vi.fn(), request,
      ...(mode === 'cloud' ? { sendTransformInputMarker: marker } : {}),
      subscribe: (name: string, listener: (event: UnityEventEnvelope<unknown>) => void) => {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      },
    } as unknown as UnityTransport
    Object.assign(runtime, { transport })
    await (runtime as unknown as { connectProtocol(): Promise<void> }).connectProtocol()
    await host.replaceScene(host.getStore().getScene())
    setActiveSceneViewportHost(host)

    const tracker = createEditorSceneSaveStateTracker()
    tracker.bindStore(host.getStore(), host.getCommandBus())
    const attempt = tracker.beginSave()
    let checkpoint = attempt.checkpoint
    const saveAll = vi.fn(async (_body: Dim3dSceneSaveAllBody) => ({ code: 200, data: { sceneId, conflict: false } }))
    const save = saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll }, onSnapshot: () => { checkpoint = tracker.captureCheckpoint() },
    })
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('editor.v1.transform.flush', expect.anything()))
    const envelope = request.mock.calls.find(([method]) => method === 'editor.v1.transform.flush')![1]
    expect(envelope.payload).toEqual(mode === 'cloud' ? { inputMarker: 17 } : {})
    expect(marker).toHaveBeenCalledTimes(mode === 'cloud' ? 1 : 0)
    expect(saveAll).not.toHaveBeenCalled()
    expect(host.getStore().getObject(id)?.transform).toEqual(initial)

    // 与手柄提交同时在途的程序写入不能让真实松手事件被当成回声。
    Object.assign(runtime, { programmaticUpdates: new Set([id]) })
    listeners.get('editor.v1.transform.committed')!({
      protocolVersion: 1, sessionId: envelope.sessionId, sceneId, sceneGeneration: envelope.sceneGeneration,
      eventId: '拖拽结束', type: 'editor.v1.transform.committed',
      payload: { instanceId: id, source: 'gizmo', transform: { space: 'local', position: [2, 3, 4],
        rotation: { kind: 'quaternion', value: [0, 0, 0, 1] }, scale: [2, 2, 2] } },
    })
    confirm()
    await save

    const body = saveAll.mock.calls[0]![0]
    const objects = JSON.parse(body.threeDJson).objects
    expect(objects.find((item: { instanceId: string }) => item.instanceId === id).transform)
      .toMatchObject({ position: [2, 3, 4] })
    expect(objects).toContainEqual(deferred)
    expect(JSON.parse(body.twoDJson).vendorLayout).toEqual(twoD.vendorLayout)
    expect(body.dependenciesJson).toEqual(original.dependenciesJson)
    expect(tracker.markSaved(attempt, checkpoint).dirty).toBe(false)
    tracker.dispose()
  })

  it('播放器确认失败时保留草稿并阻止提交旧快照', async () => {
    const { host, runtime } = await setup()
    setActiveSceneViewportHost(host)
    vi.spyOn(runtime, 'flushTransformCommitsForSave').mockRejectedValue(new Error('等待三维输入确认超时'))
    const saveAll = vi.fn()
    await expect(saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll },
    })).rejects.toThrow('等待三维输入确认超时')
    expect(saveAll).not.toHaveBeenCalled()
  })
})

describe('双端相机保存和重开', () => {
  // 用真实保存入口、原始三维包合并与场景加载，只替换播放器读数和后端接口。
  it.each([
    ['local3d', 'webgpu', [-44, 2, 124], false],
    ['gis', 'cloud', [110, 19, 800], true],
  ] as const)('保存 %s 场景的实时相机并在 %s 播放器重开时恢复', async (type, mode, position, automaticClipping) => {
    const { host, unity } = await setup(type, mode)
    const camera: UnityCameraState = {
      position: [...position], orientation: { heading: 0.4, pitch: -0.6, roll: 0.1 },
      fov: 62, near: 0.3, far: 100000, automaticClipping,
    }
    const controlCamera = vi.fn(async () => camera)
    Object.assign(unity, { controlCamera, capabilities: { features: { 'camera.control': true } } })
    const original = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    const threeD = JSON.parse(original.threeDJson)
    threeD.baseConfig.camera = {
      kind: type === 'gis' ? 'cesium' : 'three', target: [0, 0, 0], near: 2, far: 900, vendorField: '保留',
    }
    retainOriginalScenePackages(sceneId, { ...original, threeDJson: JSON.stringify(threeD) })
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn(async (_body: Dim3dSceneSaveAllBody) => ({ code: 200, data: { sceneId, conflict: false } }))
    await saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll },
    })

    expect(controlCamera).toHaveBeenCalledExactlyOnceWith({ action: 'get' })
    const body = saveAll.mock.calls[0]![0]
    const savedCamera = JSON.parse(body.threeDJson).baseConfig.camera
    const clipping = automaticClipping ? {} : { near: camera.near, far: camera.far }
    expect(savedCamera).toEqual({
      kind: type === 'gis' ? 'cesium' : 'three', [type === 'gis' ? 'destination' : 'position']: [...position],
      orientation: camera.orientation, fov: camera.fov, ...clipping, vendorField: '保留',
    })
    expect(host.getStore().getScene().settings.camera).toBeUndefined()
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(body) },
      options: { sceneId, sceneType: type },
    })
    await host.replaceScene(reopened)
    expect(unity.loadScene).toHaveBeenLastCalledWith(expect.objectContaining({
      camera: expect.objectContaining({ position: camera.position, orientation: camera.orientation, fov: camera.fov, ...clipping }),
    }))
    expect(unity.loadScene.mock.lastCall![0].camera?.target).toBeUndefined()
    if (automaticClipping) expect(unity.loadScene.mock.lastCall![0].camera?.near).toBeUndefined()
  })

  it('实时相机读取失败时提示失败，避免提交旧相机并显示保存成功', async () => {
    const { host, unity } = await setup()
    Object.assign(unity, {
      controlCamera: vi.fn().mockRejectedValue(new Error('播放器连接超时')),
      capabilities: { features: { 'camera.control': true } },
    })
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn()
    await expect(saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll },
    })).rejects.toThrow('播放器连接超时')
    expect(saveAll).not.toHaveBeenCalled()
  })

  it('同编号场景重载后拒绝上一次相机读取的迟到回执', async () => {
    const { host, unity } = await setup()
    let respond!: (camera: UnityCameraState) => void
    const response = new Promise<UnityCameraState>(resolve => { respond = resolve })
    const controlCamera = vi.fn(() => response)
    Object.assign(unity, { controlCamera, capabilities: { features: { 'camera.control': true } } })
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn()
    const save = saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll },
    })
    await vi.waitFor(() => expect(controlCamera).toHaveBeenCalledWith({ action: 'get' }))
    await host.replaceScene(host.getStore().getScene())
    respond({
      position: [1, 2, 3], orientation: { heading: 1, pitch: 0, roll: 0 },
      fov: 60, near: 0.3, far: 1000, automaticClipping: false,
    })
    await expect(save).rejects.toThrow('相机所在场景已切换')
    expect(saveAll).not.toHaveBeenCalled()
  })
})

describe('模型拖拽到双端运行时', () => {
  /** 用播放器回报的真实相机字段验证整条拖放链路，包含浏览器缩放、运行投影和场景保存。 */
  it.each(['cloud', 'webgpu'] as const)('普通场景通过%s将两个释放点保存为不同地面坐标', async (mode) => {
    const { host, runtime, unity, model } = await setup('local3d', mode)
    const surface = {
      clientWidth: 800, clientHeight: 400,
      querySelector: () => null,
      getBoundingClientRect: () => ({ left: 200, top: 100, width: 400, height: 200 }),
    } as HTMLElement
    const controlCamera = vi.fn(async () => ({
      position: [10, 10, 20], orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      fov: 90, near: 0.1, far: 1000,
    }))
    Object.assign(runtime, { renderContainer: surface })
    if (mode === 'cloud') Object.assign(runtime, { video: { videoWidth: 400, videoHeight: 400, remove: vi.fn() } })
    Object.assign(unity, { controlCamera, capabilities: { features: { 'camera.control': true } } })
    const drop = (clientX: number, clientY: number) => createEditorUnityObject(model, { clientX, clientY }, {
      host, isActive: () => true,
      toRuntimeScreenPoint: point => getStagePointerCoordinate(point.clientX, point.clientY, surface),
    })
    // 云视频画面比舞台窄，相同画面比例的屏幕坐标向中心收拢；两侧留白不能放置模型。
    if (mode === 'cloud') await expect(drop(250, 150)).rejects.toThrow('没有可用的地面落点')
    const right = (await drop(mode === 'cloud' ? 450 : 500, 150))!
    const left = (await drop(mode === 'cloud' ? 350 : 300, 250))!
    const expected = mode === 'cloud' ? [[15, 0, 25], [5, 0, 15]] : [[20, 0, 25], [0, 0, 15]]
    const projection = unity.loadScene.mock.lastCall![0]
    const packages = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(packages) },
      options: { sceneId, sceneType: 'local3d' },
    })
    for (const [index, id] of [right, left].entries()) {
      const position = projection.objects.find(object => object.instanceId === id)!.transform.position
      expect(position).toEqual(expected[index]!.map(value => expect.closeTo(value)))
      expect(reopened.objects.find(object => object.id === id)?.transform).toMatchObject({ kind: 'local', position })
    }
    expect(controlCamera).toHaveBeenCalledTimes(2)
    expect(controlCamera).toHaveBeenCalledWith({ action: 'get' })
  })

  /** 地理场景仍读取引擎返回的地表经纬高，无需查询普通相机。 */
  it('地理场景继续使用引擎拾取的释放点', async () => {
    const { host, runtime, unity, model } = await setup('gis')
    const pickWorldPosition = vi.fn(async () => ({ kind: 'geo', position: [110.02, 19.03, 28] }))
    Object.assign(runtime, { renderContainer: { clientWidth: 800, clientHeight: 400 } })
    Object.assign(unity, { pickWorldPosition })
    const id = await createEditorUnityObject(model, { clientX: 500, clientY: 150 }, {
      host, isActive: () => true, toRuntimeScreenPoint: () => ({ x: 600, y: 100 }),
    })
    expect(pickWorldPosition).toHaveBeenCalledWith({ x: 600, y: 100 }, { width: 800, height: 400 })
    expect(unity.loadScene.mock.lastCall?.[0].objects).toContainEqual(expect.objectContaining({
      instanceId: id, transform: expect.objectContaining({ space: 'wgs84', position: [110.02, 19.03, 28] }),
    }))
  })

  it.each(['cloud', 'webgpu'] as const)('地理场景通过 %s 将基础几何体底部放在拾取地面', async (mode) => {
    const { host, runtime, unity } = await setup('gis', mode)
    const pickWorldPosition = vi.fn(async () => ({ kind: 'geo', position: [110.02, 19.03, 28] }))
    Object.assign(runtime, { renderContainer: { clientWidth: 800, clientHeight: 400 } })
    Object.assign(unity, { pickWorldPosition })
    const options = { host, isActive: () => true, toRuntimeScreenPoint: () => ({ x: 600, y: 100 }) }
    // 按播放器原生网格的中心离地高度判断：平面保留两厘米间隙，防止与地表深度重叠。
    const expected = new Map([
      ['BoxGeometry', 28.5], ['CapsuleGeometry', 29], ['CylinderGeometry', 29],
      ['PlaneGeometry', 28.02], ['SphereGeometry', 28.5],
    ])
    for (const item of geometryDataList) {
      const id = await createEditorUnityObject(item, { clientX: 500, clientY: 150 }, options)
      const height = expected.get(item.type)
      expect(height).toBeDefined()
      expect(host.getStore().getObject(id!)?.transform).toMatchObject({ kind: 'geo', altitudeMode: 'absolute', height })
      expect(unity.loadScene.mock.lastCall?.[0].objects).toContainEqual(expect.objectContaining({
        instanceId: id, transform: expect.objectContaining({ space: 'wgs84', position: [110.02, 19.03, height] }),
      }))
    }
    expect(pickWorldPosition).toHaveBeenCalledTimes(expected.size)
    const packages = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { contentJson: packages }, options: { sceneId, sceneType: 'gis' },
    })
    expect(reopened.objects.map(object => object.transform)).toEqual(host.getStore().getObjects().map(object => object.transform))
  })

  it('地理场景拖入几何体时未拾取到地表，不创建对象', async () => {
    const { host, runtime, unity } = await setup('gis')
    vi.spyOn(runtime, 'pickWorldPosition').mockResolvedValue(null)
    await expect(createEditorUnityObject(geometryDataList[0]!, { clientX: 500, clientY: 150 }, {
      host, isActive: () => true, toRuntimeScreenPoint: () => ({ x: 600, y: 100 }),
    })).rejects.toThrow('没有可用的地面落点')
    expect(host.getStore().getObjects()).toEqual([])
    expect(unity.loadScene).not.toHaveBeenCalled()
  })

  it.each([
    ['local3d', 'cloud'], ['local3d', 'webgpu'], ['gis', 'cloud'], ['gis', 'webgpu'],
  ] as const)('在%s场景通过%s创建、保存、撤销和重做同一模型', async (type, mode) => {
    const { host, unity, create } = await setup(type, mode)
    const id = await create()
    expect(id).toBeTruthy()
    const object = host.getStore().getObject(id!)!
    expect(object.asset).toMatchObject({ id: 'published-model', version: 'v1' })
    expect(host.getStore().getSelectedObjectId()).toBe(id)
    expect(unity.setSelection).toHaveBeenLastCalledWith(id)
    const draft = unity.loadScene.mock.calls[0]![0]
    expect(draft.resources).toEqual([{ resourceKey: 'published-model', assetId: 'published-model', kind: 'glb' }])
    expect(draft.objects[0]!.transform).toMatchObject({
      space: type === 'gis' ? 'wgs84' : 'local', position: type === 'gis' ? [110, 19, 5] : [0, 0, 0], scale: [1, 1, 1],
    })
    const packages = preserveUneditedThreeDDomain(sceneId, serializeSceneDefinitionToFourPackages(host.getStore().getScene()))
    expect(JSON.parse(packages.threeDJson).objects.map((item: { instanceId: string }) => item.instanceId)).toEqual([id])
    expect(JSON.parse(packages.dependenciesJson).resources[0]).toMatchObject({ assetId: 'published-model', owners: [{ domain: 'threeD', instanceId: id }] })
    expect(host.getCommandBus().getUndoSize()).toBe(1)
    host.getCommandBus().undo()
    await host.getBridge().flush()
    expect(host.getStore().getObject(id!)).toBeNull()
    const undone = preserveUneditedThreeDDomain(sceneId, serializeSceneDefinitionToFourPackages(host.getStore().getScene()))
    expect(JSON.parse(undone.threeDJson).objects).toEqual([])
    expect(JSON.parse(undone.dependenciesJson).resources).toEqual([])
    expect(unity.loadScene).toHaveBeenLastCalledWith(expect.objectContaining({ objects: [], resources: [] }))
    host.getCommandBus().redo()
    await host.getBridge().flush()
    expect(host.getStore().getObject(id!)).toMatchObject({ id, asset: object.asset })
    expect(unity.loadScene).toHaveBeenLastCalledWith(expect.objectContaining({ objects: [expect.objectContaining({ instanceId: id })] }))
  })

  it('同一资源重复拖入生成不同实例，但只登记一份资源', async () => {
    const { host, unity, create, model } = await setup()
    const first = await create({ ...model, modelType: DRAG_MODEL_ENUM.Model })
    const second = await create()
    expect(first).not.toBe(second)
    expect(host.getStore().getObjects()).toHaveLength(2)
    const latest = unity.loadScene.mock.calls.at(-1)![0]
    expect(latest.resources).toHaveLength(1)
    expect(latest.objects).toHaveLength(2)
  })

  it('正式保存服务提交的四包包含刚拖入的模型和依赖', async () => {
    const { host, create } = await setup()
    const id = await create()
    const saveAll = vi.fn(async () => ({ code: 200, data: { sceneId, conflict: false } }))
    await saveEditorSceneToDim3d(host.getStore().getScene(), { sceneId, lockToken: 'test-lock' }, {
      saveAll, createRequestId: () => 'drag-save',
    })
    const body = saveAll.mock.calls[0] as unknown as [Record<string, string>]
    expect(JSON.parse(body[0].threeDJson!).objects.map((item: { instanceId: string }) => item.instanceId)).toEqual([id])
    expect(JSON.parse(body[0].dependenciesJson!).resources[0].assetId).toBe('published-model')
  })

  it('新增模型时，正式保存同步同组旧几何体的草稿排序并可重开', async () => {
    const { host, create } = await setup()
    const primitiveId = await createEditorUnityObject(
      { name: '立方体', modelType: DRAG_MODEL_ENUM.Geometry, type: 'BoxGeometry', icon: '' },
      { clientX: 250, clientY: 180 }, { host, isActive: () => true },
    )
    const original = serializeSceneDefinitionToFourPackages(host.getStore().getScene())
    const threeD = JSON.parse(original.threeDJson)
    // 旧修订允许序号留空洞，打开后编辑仓库会将唯一的根级几何体重排为零。
    threeD.components[0].sortNo = 1
    threeD.components[0].vendorField = { keep: true }
    retainOriginalScenePackages(sceneId, { ...original, threeDJson: JSON.stringify(threeD) })
    const modelId = await create()
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn(async (_body: Dim3dSceneSaveAllBody) => ({ code: 200, data: { sceneId, conflict: false } }))
    await saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null, saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll, createRequestId: () => 'mixed-root-save' },
    })
    const [saved] = saveAll.mock.calls[0]!
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(saved) },
      options: { sceneId, resolvedAssetUrls: { 'published-model': '/model.glb' } },
    })
    expect(reopened.objects.map(({ id, order }) => [id, order])).toEqual([[primitiveId, 0], [modelId, 1]])
    expect(JSON.parse(saved.threeDJson).components[0]).toMatchObject({ sortNo: 0, vendorField: { keep: true } })
  })

  it('已保存模型在 Unity 会话重新编辑后，正式保存入口提交当前变换', async () => {
    const { host, create } = await setup()
    const id = (await create())!
    retainOriginalScenePackages(sceneId, serializeSceneDefinitionToFourPackages(host.getStore().getScene()))
    const transform = { kind: 'local' as const, position: [2, 0.5, 3] as [number, number, number],
      rotation: [0, 0.5, 0] as [number, number, number], scale: [1.5, 2, 1.25] as [number, number, number] }
    host.getCommandBus().execute(createUpdateObjectTransformCommand(id, transform))
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn(async () => ({ code: 200, data: { sceneId, conflict: false } }))
    await saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null,
      saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll, createRequestId: () => 'reopened-transform' },
    })
    const body = saveAll.mock.calls[0] as unknown as [Record<string, string>]
    expect(JSON.parse(body[0].threeDJson!).objects[0]).toMatchObject({ instanceId: id, transform })
  })

  it('现有节点换父级、同级重排和撤销后可经正式保存入口重开', async () => {
    const { host, unity, create } = await setup()
    const parent = (await create())!
    const first = (await create())!
    const second = (await create())!
    const store = host.getStore()
    const commands = host.getCommandBus()
    const original = serializeSceneDefinitionToFourPackages(store.getScene())
    const raw = JSON.parse(original.threeDJson)
    raw.objects.find((node: { instanceId: string }) => node.instanceId === first).vendorField = { keep: true }
    retainOriginalScenePackages(sceneId, { ...original, threeDJson: JSON.stringify(raw) })
    const initial = store.getObject(first)!.transform
    if (initial.kind !== 'local') throw new Error('需要本地坐标')
    commands.execute(createUpdateObjectTransformCommand(parent, {
      kind: 'local', position: [4, 0, 0], rotation: [0, 0, Math.PI / 2], scale: 2,
    }))
    commands.execute(createMoveSceneNodeCommand(store, first, parent)!)
    commands.execute(createMoveSceneNodeCommand(store, second, parent)!)
    await host.getBridge().flush()
    const calls = unity.loadScene.mock.calls.length
    commands.execute(createMoveSceneNodeCommand(store, second, parent, 0)!)
    await host.getBridge().flush()
    expect(unity.loadScene.mock.calls).toHaveLength(calls + 1)
    expect(commands.undo()).toBe(true)
    expect(store.getObject(first)?.order).toBe(0)
    expect(commands.redo()).toBe(true)
    expect(store.getObject(first)?.order).toBe(1)
    expect(() => createMoveSceneNodeCommand(store, parent, first)).toThrow('后代')
    const local = store.getObject(first)!.transform
    if (local.kind !== 'local') throw new Error('需要本地坐标')
    expect(4 - 2 * local.position[1]).toBeCloseTo(initial.position[0])
    expect(2 * local.position[0]).toBeCloseTo(initial.position[1])
    expect(local.rotation[2]).toBeCloseTo(initial.rotation[2] - Math.PI / 2)
    setActiveSceneViewportHost(host)
    const saveAll = vi.fn(async () => ({ code: 200, data: { sceneId, conflict: false } }))
    await saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null,
      saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll, createRequestId: () => 'reopened-hierarchy' },
    })
    const [saved] = saveAll.mock.calls[0] as unknown as [Record<string, string>]
    expect(JSON.parse(saved.threeDJson!).objects.find((node: { instanceId: string }) => node.instanceId === first))
      .toMatchObject({ parentInstanceId: parent, sortNo: 1, vendorField: { keep: true } })
    const restored = assembleSceneDefinitionFromRuntimeFragments({ manifest: {
      fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(saved),
    }, options: { sceneId, sceneType: 'local3d', resolvedAssetUrls: { 'published-model': '/model.glb' } } })
    expect(restored.objects.find((node) => node.id === first)).toMatchObject({ parentInstanceId: parent, order: 1, transform: JSON.parse(JSON.stringify(local)) })
    expect(restored.objects.find((node) => node.id === second)).toMatchObject({ parentInstanceId: parent, order: 0 })
    // 再以已保存的父子快照为基线，验证移到根时确实清除旧父级字段。
    retainOriginalScenePackages(sceneId, {
      sceneJson: saved.sceneJson!, threeDJson: saved.threeDJson!,
      twoDJson: saved.twoDJson!, dependenciesJson: saved.dependenciesJson!,
    })
    commands.execute(createMoveSceneNodeCommand(store, first, undefined)!)
    await host.getBridge().flush()
    await saveEditorSceneDefinition({
      widgetSceneFragment: null, sceneGlobalState: null,
      saveContext: { sceneId, lockToken: 'test-lock' },
      dim3dSaveOptions: { saveAll, createRequestId: () => 'reopened-root' },
    })
    const [detached] = saveAll.mock.calls[1] as unknown as [Record<string, string>]
    const detachedNode = JSON.parse(detached.threeDJson!).objects.find((node: { instanceId: string }) => node.instanceId === first)
    expect(detachedNode).not.toHaveProperty('parentInstanceId')
    expect(detachedNode.vendorField).toEqual({ keep: true })

  })

  it('换父级拒绝剪切、不可逆变换和锁定祖先', async () => {
    const { host, create } = await setup()
    const parent = (await create())!
    const child = (await create())!
    const store = host.getStore()
    const original = store.getObject(parent)!
    const transform = { kind: 'local' as const, position: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, Math.PI / 4] as [number, number, number], scale: [2, 1, 1] as [number, number, number] }
    store.upsertObject({ ...original, transform })
    expect(() => createMoveSceneNodeCommand(store, child, parent)).toThrow('剪切')
    store.upsertObject({ ...original, transform: { ...transform, scale: [0, 1, 1] } })
    expect(() => createMoveSceneNodeCommand(store, child, parent)).toThrow('无法求逆')
    store.upsertObject({ ...original, locked: true })
    expect(() => createMoveSceneNodeCommand(store, child, parent)).toThrow('锁定')
    expect(store.getObject(child)?.parentInstanceId).toBeUndefined()
  })

  it('加载失败移除本次对象和历史，恢复原选择，且后续拖拽仍能成功', async () => {
    const { host, unity, create } = await setup()
    const first = await create()
    unity.loadScene.mockRejectedValueOnce(new Error('资源包完整性校验失败'))
    await expect(create()).rejects.toThrow('资源包完整性校验失败')
    expect(host.getStore().getObjects().map((object) => object.id)).toEqual([first])
    expect(host.getStore().getSelectedObjectId()).toBe(first)
    expect(host.getCommandBus().getUndoSize()).toBe(1)
    expect(host.getCommandBus().getRedoSize()).toBe(0)
    expect(unity.loadScene).toHaveBeenLastCalledWith(expect.objectContaining({ objects: [expect.objectContaining({ instanceId: first })] }))
    expect(await create()).toBeTruthy()
    expect(host.getStore().getObjects()).toHaveLength(2)
  })

  it('缺少资源身份或不支持的几何体在写入状态前拒绝创建', async () => {
    const { host, unity, model, create } = await setup()
    await expect(create({ ...model, resourceAsset: undefined })).rejects.toThrow('稳定资源编号')
    await expect(createEditorUnityObject({ name: '圆环', type: 'TorusGeometry', modelType: DRAG_MODEL_ENUM.Geometry, icon: '' },
      { clientX: 0, clientY: 0 }, { host, isActive: () => true })).rejects.toThrow('暂不支持几何体')
    expect(host.getStore().getObjects()).toEqual([])
    expect(host.getCommandBus().getUndoSize()).toBe(0)
    expect(unity.loadScene).not.toHaveBeenCalled()
  })

  it('拖入未发布模型时沿用现有缺失提示，保留可保存配置', async () => {
    const { host, unity, create, onWarnings } = await setup()
    unity.loadScene.mockRejectedValueOnce(new Error('当前美术版本不存在资源键: model/published-model'))
    const id = await create()
    expect(host.getStore().getObject(id!)).not.toBeNull()
    expect(unity.setSelection).toHaveBeenLastCalledWith(null)
    expect(onWarnings).toHaveBeenLastCalledWith([expect.stringContaining('资源 published-model')])
    expect(unity.loadScene).toHaveBeenLastCalledWith(expect.objectContaining({ objects: [], resources: [] }))
  })

  it('页面卸载后不重新选中或写入已销毁宿主', async () => {
    const { host, unity, create } = await setup()
    let finish!: () => void
    let active = true
    unity.loadScene.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    const pending = create(undefined, () => active)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    active = false
    host.dispose()
    unity.setSelection.mockClear()
    finish()
    expect(await pending).toBeNull()
    expect(unity.setSelection).not.toHaveBeenCalled()
    expect(host.getCommandBus().getUndoSize()).toBe(0)
  })
})

describe('自定义打点组件', () => {
  it('历史 Marking 仍映射为标注', () => {
    const legacy = mapEditorCreationToSceneObject({ modelType: DRAG_MODEL_ENUM.Marking, name: '旧打点' })
    expect(legacy.type).toBe('annotation')
    expect(legacy.component).toBeUndefined()
  })

  const point = customDataList[0]!.children[0]! as { modelType: DRAG_MODEL_ENUM.Component; componentId: string; name: string }
  it.each(['local3d', 'gis'] as const)('%s 拖入、选中、保存恢复和撤销，保留真实落点', async type => {
    const { host, runtime, unity } = await setup(type)
    setActiveSceneViewportHost(host)
    runtime.capabilities.editing.component = true
    const position: [number, number, number] = [110, 19, 8]
    vi.spyOn(runtime, 'pickWorldPosition').mockResolvedValue({ kind: type === 'gis' ? 'geo' : 'local', position })
    const drop = () => createEditorUnityObject(point, { clientX: 2, clientY: 3 }, {
      host, isActive: () => true, toRuntimeScreenPoint: () => ({ x: 2, y: 3 }),
    })
    const lifecycle = vi.fn()
    const unsubscribe = runtime.subscribeObjectLifecycle(lifecycle)
    const a = (await drop())!
    const b = (await drop())!
    expect(a).not.toBe(b)
    expect(lifecycle).toHaveBeenCalledWith({ type: 'mounted', objectId: a })
    expect(lifecycle).toHaveBeenCalledWith({ type: 'mounted', objectId: b })
    expect(host.getStore().getSelectedObjectId()).toBe(b)
    expect(unity.createObject).toHaveBeenCalledTimes(2)
    expect(unity.createObject.mock.lastCall![0]).toMatchObject({
      instanceId: b, objectType: 'component', component: { componentId: 'point' }, transform: { position },
    })
    expect(unity.loadScene).not.toHaveBeenCalled()
    const config = { properties: { scale: 2 }, resourceIds: ['model/1'] }
    host.getCommandBus().execute(createUpdateLuaComponentCommand(a, config))
    await host.getBridge().flush()
    expect(unity.updateObject.mock.lastCall?.[0]).toMatchObject({ instanceId: a, component: config })
    expect(host.getStore().getObject(b)?.component?.properties).toEqual({})
    const packages = preserveUneditedThreeDDomain(sceneId, serializeSceneDefinitionToFourPackages(host.getStore().getScene()))
    const reopened = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { contentJson: packages }, options: { sceneId, sceneType: type },
    })
    expect(reopened.objects.map(o => o.id)).toEqual([a, b])
    expect(reopened.objects[0]!.component).toMatchObject({ componentId: 'point', schemaVersion: 1, ...config })
    host.getCommandBus().undo()
    await host.getBridge().flush()
    expect(host.getStore().getObject(a)?.component?.properties).toEqual({})
    host.getCommandBus().undo()
    await host.getBridge().flush()
    expect(unity.deleteComponent).toHaveBeenCalledWith(b)
    expect(lifecycle).toHaveBeenCalledWith({ type: 'unmounted', objectId: b })
    unsubscribe()
    expect(host.getStore().getObject(a)).toBeTruthy()
    host.getCommandBus().redo()
    await host.getBridge().flush()
    expect(unity.createObject.mock.lastCall![0].instanceId).toBe(b)
  })

  it('不支持新版协议或创建失败时不留下场景对象和命令', async () => {
    const { host, runtime, unity } = await setup()
    const drop = () => createEditorUnityObject(point, { clientX: 2, clientY: 3 }, { host, isActive: () => true })
    await expect(drop()).rejects.toThrow('不支持业务组件')
    runtime.capabilities.editing.component = true
    unity.createObject.mockRejectedValueOnce(new Error('COMPONENT_UNAVAILABLE'))
    await expect(drop()).rejects.toThrow('COMPONENT_UNAVAILABLE')
    expect(host.getStore().getObjects()).toEqual([])
    expect(host.getCommandBus().getUndoSize()).toBe(0)
  })
})
