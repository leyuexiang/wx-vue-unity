import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACTION_TYPE_ENUM, CONDITION_RULE_TYPE_ENUM, FIXED_VALUE_TYPE_ENUM, INTERACTIVE_EVENT_ENUM,
  JUDGMENT_TYPE_ENUM, MODEL_VALUE_TYPE_ENUM, OBJECT_TYPE_ENUM,
} from '@/enums/scenePanelEnum'
import { createSceneDefinition, MemorySceneRuntime, type SceneObject, type SceneType } from '@/scene-platform'
import type { SceneObjectInteractionEvent, SceneRuntime } from '@/scene-platform/runtime/sceneRuntime'
import InputConfig from '@/packages/components/Control/VInput/config'
import { useSceneWidgetStore } from '@/stores/sceneEditStore'
import type { ConditionItem, InteractionEvent } from '@/types/threeScene'
import { createEmptyDataConfig, type PublicRequestConfig } from '@/types/data-config'
import request from '@/request'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { createReadonlyPreviewWidgetOverlayHostPort, createReadonlyPreviewWidgetRuntimePort } from '../scenePreviewReadonlyAdapter'
import { createScenePreviewRuntimeLoader } from '../scenePreviewRuntimeLoader'
import type { FixedPublicationResources } from '../fixedScenePublication'
import { resetWidgetRuntimePorts, setWidgetRuntimePort } from '../widgetRuntime/ports'

// 使用隔离响应，保留真实的发布请求调度器、公共请求查找和实例映射。
vi.mock('@/request', () => ({ default: vi.fn() }))
const network = vi.mocked(request)

/** 保留保存、发布快照恢复和规则执行的真实实现，仅模拟播放器的事件通知与动作确认。 */
class PublicationTestRuntime extends MemorySceneRuntime {
  readonly applyPointRows = vi.fn<NonNullable<SceneRuntime['applyPointRows']>>().mockResolvedValue(undefined)

  /** 和网页播放器一致，业务组件随草稿创建，远处模型稍后才回报挂载。 */
  override async loadScene(scene: ReturnType<typeof createSceneDefinition>) {
    await super.loadScene(scene)
    for (const object of scene.objects) if (object.type === 'component') this.notifyObjectMounted(object.id)
  }
  private readonly listeners = new Set<(event: SceneObjectInteractionEvent) => void>()
  readonly setObjectVisibleAsync = vi.fn(async (id: string, visible: boolean) =>
    this.setObjectVisible(id, visible),
  )

  subscribeObjectInteraction(listener: (event: SceneObjectInteractionEvent) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emitClick(objectId: string) {
    this.listeners.forEach((listener) => listener({ objectId, eventType: 'click' }))
  }

  /** 仅替代播放器挂载回执，仍由真实控制器批量恢复实例规则和资源。 */
  async preparePublishedObjects(ids: readonly string[]) {
    for (const object of await this.resolveObjectsForActivation(ids)) this.notifyObjectMounted(object.id)
  }

  releaseModel(id: string) { this.notifyObjectUnmounted(id) }

  get interactionListenerCount() {
    return this.listeners.size
  }
}

const visibilityAction = (targetId: string) => ({
  id: `隐藏-${targetId}`,
  actionType: ACTION_TYPE_ENUM.ModelVisibility,
  actionTargetUuid: targetId,
  modelVisibility: false,
})

const rule = (id: string, targetId: string, conditions: ConditionItem[] = []): InteractionEvent => ({
  id,
  eventName: id,
  eventType: INTERACTIVE_EVENT_ENUM.Click,
  isOpen: true,
  conditionGroupList: [{
    id: `组-${id}`,
    conditionBlokList: [{
      id: `块-${id}`, conditionList: conditions, conditionRuleType: CONDITION_RULE_TYPE_ENUM.All,
      actionList: [visibilityAction(targetId)],
    }],
  }],
})

const createPreview = (type: SceneType) => {
  // 两类场景分别用自身坐标系保存，再由固定发布入口还原对象与二维部件规则。
  const transform: SceneObject['transform'] = type === 'gis' ? {
    kind: 'geo', longitude: 104, latitude: 30, height: 0, heading: 0, pitch: 0, roll: 0,
    altitudeMode: 'absolute', scale: [1, 1, 1],
  } : { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
  const createObject = (id: string, metadata?: SceneObject['metadata']): SceneObject => ({
    id, name: id, type: 'primitive', visible: true, locked: false, order: 0, assetRefs: [],
    transform, metadata,
  })
  const component = new InputConfig()
  component.interactiveEvent = [rule('widget-rule', 'widget-target', [{
    id: '隐藏后允许二维联动', status: true,
    sourceObjectType: OBJECT_TYPE_ENUM.ModelValue,
    sourceModelValueType: MODEL_VALUE_TYPE_ENUM.Visibility,
    sourceModelValue: 'click-target',
    targetObjectType: OBJECT_TYPE_ENUM.FixedValue,
    targetFixedValueType: FIXED_VALUE_TYPE_ENUM.Boolean,
    targetFixedValue: false,
    judgmentType: JUDGMENT_TYPE_ENUM.Equal,
  }])]
  const scene = createSceneDefinition({
    id: 'preview-scene', name: '固定发布场景', type,
    objects: [
      createObject('source', {
        interactiveEvent: [rule('click-rule', 'click-target')],
        statusList: [rule('initial-rule', 'status-target')],
      }),
      createObject('click-target'),
      createObject('status-target'),
      createObject('widget-target'),
    ],
    settings: { editor: { widgetSceneFragment: {
      widgets: [{ id: 'widget', component }], widgetLayerTree: [],
    } } },
  })
  const runtime = new PublicationTestRuntime(type)
  const controller = createScenePreviewRuntimeLoader({
    sceneId: scene.id,
    container: {} as HTMLElement,
    fixedPublication: {
      ...serializeSceneDefinitionToFourPackages(scene), sceneId: scene.id,
      resources: {
        publicationId: 'PUB-1', apiBaseUrl: 'https://example.test', ticket: 'test',
        catalog: {}, downloadOrigins: [],
      },
    },
    runtimeFactory: () => runtime,
    applyWidgetFragment: (fragment) => { useSceneWidgetStore().totalWidgets = fragment.widgets },
  })
  return { controller, runtime }
}

afterEach(() => {
  network.mockReset()
  resetWidgetRuntimePorts()
  useSceneWidgetStore().totalWidgets = []
})

it('只读确认前关闭预览，迟到的确认不得再装载对象或注册交互', async () => {
  const { controller, runtime } = createPreview('local3d')
  let confirm!: () => void
  const mode = vi.spyOn(runtime, 'setEditingEnabled').mockImplementation(() => new Promise<void>(done => { confirm = done }))
  const load = vi.spyOn(runtime, 'loadScene')
  const pending = controller.load()
  try {
    await vi.waitFor(() => expect(mode).toHaveBeenCalledWith(false))
  } finally {
    controller.dispose()
    confirm?.()
    await pending
  }
  expect(load).not.toHaveBeenCalled()
  expect(runtime.interactionListenerCount).toBe(0)
})

describe.each([['地理场景', 'gis'], ['普通三维场景', 'local3d']] as const)('固定发布预览事件 · %s', (_name, type) => {
  it('恢复快照规则，执行初始状态、三维点击和二维联动，关闭后停止事件', async () => {
    const { controller, runtime } = createPreview(type)
    const getSceneApi = () => null
    try {
      const result = await controller.load()
      expect(result.scene?.objects[0]?.metadata?.interactiveEvent).toEqual([
        expect.objectContaining({ id: 'click-rule', isOpen: true }),
      ])
      // 使用页面的只读二维端口和预览顺序，覆盖真实二维规则通过播放器执行的链路。
      const widgets = createReadonlyPreviewWidgetRuntimePort(
        getSceneApi, undefined, controller.activateWidgets, controller.activateWidgetGroups,
        controller.prepareSceneObjects, result.actionRuntime,
      )
      setWidgetRuntimePort(widgets)
      await createReadonlyPreviewWidgetOverlayHostPort(getSceneApi).enterPreview()
      await controller.startObjectPreview()
      expect(runtime.setObjectVisibleAsync).toHaveBeenCalledWith('status-target', false)

      widgets.handleInteractiveEvent('widget', INTERACTIVE_EVENT_ENUM.Click)
      expect(runtime.setObjectVisibleAsync).not.toHaveBeenCalledWith('widget-target', false)
      runtime.emitClick('source')
      await vi.waitFor(() => expect(runtime.setObjectVisibleAsync).toHaveBeenCalledWith('click-target', false))
      widgets.handleInteractiveEvent('widget', INTERACTIVE_EVENT_ENUM.Click)
      await vi.waitFor(() => expect(runtime.setObjectVisibleAsync).toHaveBeenCalledWith('widget-target', false))
      expect(result.scene?.objects.find((object) => object.id === 'click-target')?.visible).toBe(true)
      expect(result.scene?.objects.find((object) => object.id === 'widget-target')?.visible).toBe(true)

      controller.dispose()
      runtime.setObjectVisibleAsync.mockClear()
      runtime.emitClick('source')
      widgets.handleInteractiveEvent('widget', INTERACTIVE_EVENT_ENUM.Click)
      expect(runtime.setObjectVisibleAsync).not.toHaveBeenCalled()
    } finally {
      if (!runtime.isDisposed) controller.dispose()
    }
    expect(runtime.interactionListenerCount).toBe(0)
  })

  it.each([true, false])('按实例恢复数据请求和事件，首屏打点等待授权，隐藏打点按需激活（目录完整=%s）', async complete => {
    const publicationId = 'PUB-20'
    const primary = new InputConfig()
    const secondary = new InputConfig()
    const buildPublicRequest = (id: string): PublicRequestConfig => ({
      id, name: id, requestOriginUrl: '', requestUrl: `/${id}`, requestHttpType: 'GET',
      requestInterval: 0, requestIntervalUnit: 'second', requestContentType: 'default',
      requestParamsBodyType: 'none', requestSQLContent: { sql: '' },
      requestParams: { Params: {}, Header: {}, Body: {} },
    })
    const createPublicBinding = (publicRequestId: string) => {
      const data = createEmptyDataConfig()
      data.request = { type: 'public', config: { publicRequestId } }
      return data
    }
    primary.dataConfig = createPublicBinding('widget-query')
    primary.dataConfig.bindings = [{ kind: 'widget', targetPath: 'value', sourceField: 'value', valueType: 'string' }]
    network.mockResolvedValue({ data: { value: '已加载组件数据' } })
    const pointData = createEmptyDataConfig([{ id: 'p1', position: [0, 0, 0] }])
    pointData.bindings = [{ kind: 'object-custom', sourceField: 'id', targetPath: 'points.id' },
      { kind: 'object-custom', sourceField: 'position', targetPath: 'points.position' }]
    const transform: SceneObject['transform'] = type === 'gis'
      ? { kind: 'geo', longitude: 104, latitude: 30, height: 0, heading: 0, pitch: 0, roll: 0, altitudeMode: 'absolute', scale: 1 }
      : { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
    const scene = createSceneDefinition({
      id: '100', name: '固定发布按需验证', type,
      objects: [{
        // 与远处模型共用分片接口，静态点位和事件只从打点实例自己的依赖恢复。
        id: '102', name: '打点', type: 'component', visible: true, locked: false, order: 1, transform,
        component: { componentId: 'point', schemaVersion: 1, coordinateMode: type === 'gis' ? 'geo' : 'local',
          properties: { scale: 1.25 }, resourceIds: ['unity-resource://990'] },
        metadata: { interactiveEvent: [rule('point-click', '102')], dataConfig: pointData },
      }, {
        id: '103', name: '隐藏打点', type: 'component', visible: false, locked: false, order: 2, transform,
        component: { componentId: 'point', schemaVersion: 1, coordinateMode: type === 'gis' ? 'geo' : 'local',
          properties: { resource_key: 'unity-resource://990' }, resourceIds: [] },
        metadata: { dataConfig: pointData },
      }, {
        id: '101', name: '远处模型', type: 'model', visible: true, locked: false, order: 0,
        transform, asset: { id: '990', kind: 'unity-model', url: 'unity-resource://990' },
        metadata: {
          dataConfig: createPublicBinding('model-query'),
          interactiveEvent: [rule('model-click', '101')],
        },
      }],
      settings: {
        publicRequests: [buildPublicRequest('widget-query'), buildPublicRequest('model-query')],
        editor: { widgetSceneFragment: {
          widgets: [{ id: '201', component: primary }, { id: '202', component: secondary }],
          widgetLayerTree: [{
            id: '203', type: 'group', name: '隐藏组', visible: false, locked: false, children: ['202'],
          }, { id: '201', type: 'widget' }],
        } },
      },
    })
    const packages = serializeSceneDefinitionToFourPackages(scene)
    // 模拟后端从依赖包按 owner.instanceId 分发，同一个实例的请求和事件随同一批次恢复。
    const dependencyPackage = JSON.parse(packages.dependenciesJson) as {
      resources: Array<{ resourceKey: string }>
      dataBindings: Array<{ owner: { instanceId: string } }>
      behaviors: Array<{ owner: { instanceId: string } }>
    }
    const frag = (fragmentType: string, contentJson: string) => ({
      publicationId, fragmentType, fragmentKey: fragmentType, contentJson,
    })
    const targets = JSON.parse(packages.threeDJson).components as Array<{ instanceId: string; resourceRefKeys: string[] }>
    const catalog: Record<string, FixedPublicationResources['catalog'][string]> = {}
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    const getDependencies = vi.fn(async (_id: string, ids: readonly string[]) => {
      // 模拟发布接口在实例批次校验通过后才填充授权目录，慢请求不能被播放器握手抢先。
      await delayed
      return { code: 200, data: ids.map((instanceId) => {
        const keys = targets.find(target => target.instanceId === instanceId)?.resourceRefKeys ?? []
        const resources = dependencyPackage.resources.filter(entry => keys.includes(entry.resourceKey))
        if (complete && resources.some(entry => entry.resourceKey === '990')) catalog['990'] = {
          resourceId: '990', revision: '1', contentHash: 'a', manifestSha256: 'b',
          contentFormat: 'model.gltf.v1', platform: 'WebGL', appCompatibility: '1.0.0', manifestPath: 'model.json',
        }
        return frag(`instance:${instanceId}`, JSON.stringify({
          instanceId, resources,
          dataBindings: dependencyPackage.dataBindings.filter(({ owner }) => owner.instanceId === instanceId),
          behaviors: dependencyPackage.behaviors.filter(({ owner }) => owner.instanceId === instanceId),
        }))
      }) }
    })
    const runtime = new PublicationTestRuntime(type)
    const mounted = vi.spyOn(runtime, 'mount')
    const loaded = vi.spyOn(runtime, 'loadScene')
    const controller = createScenePreviewRuntimeLoader({
      sceneId: scene.id, container: {} as HTMLElement, runtimeFactory: () => runtime,
      fixedPublication: {
        sceneId: scene.id, revisionNo: 1,
        sceneJson: packages.sceneJson, threeDJson: packages.threeDJson, twoDJson: packages.twoDJson,
        fragmentApi: {
          getSceneBasic: async () => ({ code: 200, data: frag('sceneBasic', packages.sceneJson) }),
          getThreeD: async () => ({ code: 200, data: frag('threeD', packages.threeDJson) }),
          getTwoD: async () => ({ code: 200, data: frag('twoD', packages.twoDJson) }),
          getDependencies,
        },
        resources: {
          publicationId, apiBaseUrl: 'https://example.test', ticket: 'test', downloadOrigins: [],
          catalog,
        },
      },
      applyWidgetFragment: (fragment) => { useSceneWidgetStore().totalWidgets = fragment.widgets },
      appendWidgetFragment: (fragment) => {
        const store = useSceneWidgetStore()
        store.totalWidgets = [...(store.totalWidgets ?? []), ...fragment.widgets]
      },
    })
    try {
      const pending = controller.load()
      try {
        await vi.waitFor(() => expect(getDependencies).toHaveBeenCalled())
        expect(mounted).not.toHaveBeenCalled()
      } finally {
        release()
        if (complete) await pending
        else await expect(pending).rejects.toThrow('发布目录缺少打点模型 990')
      }
      if (!complete) {
        expect(mounted).not.toHaveBeenCalled()
        expect(runtime.applyPointRows).not.toHaveBeenCalled()
        return
      }
      expect(catalog['990']?.resourceId).toBe('990')
      await controller.startObjectPreview()
      expect(getDependencies.mock.calls.map(([, ids]) => ids)).toEqual([['201', '102', '103']])
      const point = loaded.mock.calls[0]?.[0].objects.find(object => object.id === '102')
      expect(point?.asset).toBeUndefined()
      expect(point).toMatchObject({ type: 'component', component: { componentId: 'point', resourceIds: ['unity-resource://990'] },
        metadata: { dataConfig: { request: { type: 'static' }, bindings: expect.arrayContaining([expect.objectContaining({ targetPath: 'points.id' })]) } } })
      expect(runtime.applyPointRows).toHaveBeenCalledTimes(1)
      expect(runtime.applyPointRows).toHaveBeenCalledWith('102', expect.objectContaining({
        source: [{ id: 'p1', position: [0, 0, 0] }],
      }))
      runtime.emitClick('102')
      await vi.waitFor(() => expect(runtime.setObjectVisibleAsync).toHaveBeenCalledWith('102', false))
      expect(useSceneWidgetStore().totalWidgets?.map(({ id }) => id)).toEqual(['201'])
      expect(useSceneWidgetStore().totalWidgets?.[0].component.option.value).toBe('已加载组件数据')
      expect(network.mock.calls.map(([url]) => url)).toEqual(['/widget-query'])
      await controller.prepareSceneObjects(['103'])
      await vi.waitFor(() => expect(runtime.applyPointRows).toHaveBeenCalledWith('103', expect.anything()))
      await controller.activateWidgetGroups(['203'])
      expect(useSceneWidgetStore().totalWidgets?.map(({ id }) => id)).toEqual(['201', '202'])
      await controller.prepareSceneObjects(['101'])
      await vi.waitFor(() => expect(network.mock.calls.map(([url]) => url)).toContain('/model-query'))
      runtime.emitClick('101')
      await vi.waitFor(() => expect(runtime.setObjectVisibleAsync).toHaveBeenCalledWith('101', false))
      runtime.releaseModel('101')
      await controller.prepareSceneObjects(['101'])
      await controller.activateWidgetGroups(['203'])
      expect(getDependencies.mock.calls.map(([, ids]) => ids)).toEqual([['201', '102', '103'], ['202'], ['101']])
    } finally {
      controller.dispose()
    }
  })
})
