import { mapPointRows, pointBinding, type LuaCollection, type PointDelivery } from '@/scene-platform/core/pointData'
import { createDataConfigRequestItem } from '@/types/data-config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SceneObject } from '@/scene-platform'
import { createDefaultThreeMapObject, createSceneDefinition } from '@/scene-platform'
import { UnityEditorSceneRuntime } from '@/unity-runtime/runtime/UnityEditorSceneRuntime'
import {
  createEmptyDataConfig,
  createEmptyRequestGlobalConfig,
  customizeHttpRequest,
  type ComponentDataConfig,
  type PublicRequestConfig,
} from '@/utils/dataConfig'
import type {
  WidgetPreviewRemoteEntry,
  WidgetPreviewRemoteExecutionResult,
} from '../widgetDataRuntimeService'
import { SceneDataPollingRuntime } from '../sceneDataPollingRuntime'
import { getQuizRuntimeStatus } from '@/packages/components/Widget/Quiz/quizRuntimeStatus'
import QuizConfig from '@/packages/components/Widget/Quiz/config'
import { getSceneRequestParameterSourceConfig } from '../sceneDataRequestActions'

vi.mock('@/utils/dataConfig', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/utils/dataConfig')>()
  return {
    ...original,
    customizeHttpRequest: vi.fn(),
  }
})

const createAjaxEntry = (targetId: string): WidgetPreviewRemoteEntry => ({
  kind: 'widget',
  target: { id: targetId } as WidgetPreviewRemoteEntry['target'],
  intervalSeconds: 5,
  intervalUnit: 'second',
  requestType: 'ajax',
  requestId: 'request-1',
})

const createQuizEntry = (
  targetId: string,
  requestType: 'ajax' | 'public' = 'ajax',
): WidgetPreviewRemoteEntry => ({
  ...createAjaxEntry(targetId),
  // 使用实际部件配置，避免调度器读取缺失的组件元数据。
  target: { id: targetId, component: new QuizConfig() },
  requestType,
  ...(requestType === 'public' ? { publicRequestId: 'public-1' } : {}),
})

const createPublicDataConfig = (): ComponentDataConfig => {
  const dataConfig = createEmptyDataConfig()
  dataConfig.request = {
    type: 'public',
    config: { publicRequestId: 'public-1' },
  }
  dataConfig.bindings = [
    {
      kind: 'object',
      targetPath: 'visible',
      sourceField: 'visible',
      valueType: 'boolean',
    },
  ]
  return dataConfig
}

const createPublicRequest = (): PublicRequestConfig => ({
  id: 'public-1',
  name: '公共请求',
  requestHttpType: 'GET',
  requestInterval: 5,
  requestIntervalUnit: 'second',
  requestOriginUrl: 'https://example.test/',
  requestUrl: 'status',
  requestContentType: 'default',
  requestParamsBodyType: 'none',
  requestParams: {
    Params: {},
    Header: {},
    Body: { 'form-data': {}, 'x-www-form-urlencoded': {}, json: '', xml: '' },
  },
  requestSQLContent: { sql: '' },
})

describe('SceneDataPollingRuntime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(customizeHttpRequest).mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('单个首轮请求失败时仍注册其它请求，并在下一周期重试失败项', async () => {
    const entries = [createAjaxEntry('widget-1'), createAjaxEntry('widget-2')]
    const executeRemoteEntry = vi
      .fn<(entry: WidgetPreviewRemoteEntry) => Promise<WidgetPreviewRemoteExecutionResult | null>>()
      .mockImplementation(async (entry) => {
        if (entry.target.id === 'widget-1' && executeRemoteEntry.mock.calls.length <= 1) {
          throw new Error('首轮失败')
        }
        return null
      })
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      widgetDataService: {
        applyStaticDataConfigs: vi.fn(),
        collectRemoteEntries: () => entries,
        isQuizLoaded: () => false,
        executeRemoteEntry,
        applyRemoteExecutionResult: vi.fn(),
        getDataConfigForEntry: vi.fn(),
        applyRemoteResult: vi.fn(),
      },
    })

    await runtime.start()
    expect(executeRemoteEntry).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(5000)
    expect(executeRemoteEntry).toHaveBeenCalledTimes(4)
    runtime.dispose()
  })

  it('二维和三维引用同一公共接口时每个周期只请求一次并分发给全部目标', async () => {
    const publicDataConfig = createPublicDataConfig()
    const widgetEntry: WidgetPreviewRemoteEntry = {
      ...createAjaxEntry('widget-1'),
      requestType: 'public',
      publicRequestId: 'public-1',
    }
    const sceneObject: SceneObject = {
      id: 'object-1',
      name: '三维对象',
      type: 'model',
      visible: true,
      locked: false,
      order: 0,
      transform: {
        kind: 'local',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      metadata: { dataConfig: publicDataConfig },
    }
    const applyRemoteResult = vi.fn()
    const applySceneObject = vi.fn()
    vi.mocked(customizeHttpRequest).mockResolvedValue({ data: [{ visible: false }] })
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [createPublicRequest()],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      getSceneObjects: () => [sceneObject],
      applySceneObject,
      widgetDataService: {
        applyStaticDataConfigs: vi.fn(),
        collectRemoteEntries: () => [widgetEntry],
        isQuizLoaded: () => false,
        executeRemoteEntry: vi.fn(),
        applyRemoteExecutionResult: vi.fn(),
        getDataConfigForEntry: () => publicDataConfig,
        applyRemoteResult,
      },
    })

    await runtime.start()

    expect(customizeHttpRequest).toHaveBeenCalledTimes(1)
    expect(applyRemoteResult).toHaveBeenCalledTimes(1)
    expect(applySceneObject).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'object-1', visible: false }),
    )
    // 跨组件传参必须读取本轮请求结果，不能读取仍保留在编辑快照中的旧数据。
    expect(getSceneRequestParameterSourceConfig('object-1')?.dataset.source).toEqual([
      { visible: false },
    ])
    expect(getSceneRequestParameterSourceConfig('deleted-object')).toBeNull()

    await vi.advanceTimersByTimeAsync(5000)
    expect(customizeHttpRequest).toHaveBeenCalledTimes(2)
    runtime.dispose()
    // 生命周期结束即释放来源读端口，防止下一场景误读上一场景的对象编号。
    expect(getSceneRequestParameterSourceConfig('object-1')).toBeNull()
  })

  it('将接口新结果投影为地图飞线，并保留请求发出后的地图显隐', async () => {
    const map = createDefaultThreeMapObject('map-1')
    map.visible = false
    map.effect.params.flights.visible = true
    const dataConfig = createPublicDataConfig()
    const config = dataConfig.requests![0]!
    config.request = dataConfig.request
    config.threeMapRole = 'flight'
    config.mergeMode = 'replace'
    config.bindings = [
      { kind: 'three-map', datasetRole: 'flight', sourceField: 'from', targetField: 'sourceProvince', valueType: 'string' },
      { kind: 'three-map', datasetRole: 'flight', sourceField: 'to', targetField: 'targetProvince', valueType: 'string' },
    ]
    map.metadata = { ...map.metadata, dataConfig }
    const scene = createSceneDefinition({
      id: 'map-scene', name: '地图测试', type: 'local3d', objects: [map],
      coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true },
    })
    const renderer = { loadScene: vi.fn(), controlThreeMap: vi.fn() }
    const runtime = new UnityEditorSceneRuntime('local3d', { mode: 'webgpu', getHost: () => null, onStatus: vi.fn() })
    Object.assign(runtime, { unity: renderer })
    runtime.capabilities.effects.threeMapTakeover = true
    await runtime.loadScene(scene)
    await runtime.setObjectVisibleAsync(map.id, true)
    vi.mocked(customizeHttpRequest).mockResolvedValue({ data: [{ from: '北京', to: '广东' }] })
    const polling = new SceneDataPollingRuntime({
      getSceneObjects: () => scene.objects,
      getPublicRequests: () => [createPublicRequest()],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      applySceneObject: (object, options) => runtime.upsertObject(object, options),
    })
    try {
      await polling.start()
      expect(renderer.controlThreeMap).toHaveBeenLastCalledWith(expect.objectContaining({
        action: 'apply', params: expect.objectContaining({
          flights: expect.objectContaining({ routes: [expect.objectContaining({
            source: { mode: 'province', provinceName: '北京' },
            target: { mode: 'province', provinceName: '广东' },
          })] }),
        }),
      }))
      expect(scene.objects[0]?.visible).toBe(false)
    } finally {
      polling.dispose()
    }
  })

  it('销毁后清除定时器，并丢弃已发出请求的迟到结果', async () => {
    const entry = createAjaxEntry('widget-1')
    let resolveRequest!: (value: WidgetPreviewRemoteExecutionResult | null) => void
    const executeRemoteEntry = vi.fn(
      () =>
        new Promise<WidgetPreviewRemoteExecutionResult | null>((resolve) => {
          resolveRequest = resolve
        }),
    )
    const applyRemoteExecutionResult = vi.fn()
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      widgetDataService: {
        applyStaticDataConfigs: vi.fn(),
        collectRemoteEntries: () => [entry],
        isQuizLoaded: () => false,
        executeRemoteEntry,
        applyRemoteExecutionResult,
        getDataConfigForEntry: vi.fn(),
        applyRemoteResult: vi.fn(),
      },
    })

    const starting = runtime.start()
    /** 等待 start 完成本地静态数据阶段并真正发出首轮请求，再模拟页面立即销毁。 */
    await vi.advanceTimersByTimeAsync(0)
    expect(executeRemoteEntry).toHaveBeenCalledTimes(1)
    runtime.dispose()
    resolveRequest({
      kind: 'widget',
      target: entry.target,
      dataConfig: createEmptyDataConfig(),
      dimensions: ['value'],
      source: [{ value: 1 }],
      requestId: entry.requestId,
    })
    await starting
    await vi.advanceTimersByTimeAsync(5000)

    expect(applyRemoteExecutionResult).not.toHaveBeenCalled()
  })

  it('测验首份完整题库只请求一次，显式销毁后清理运行状态', async () => {
    const entry = createQuizEntry('quiz-once')
    let loaded = false
    const executeRemoteEntry = vi.fn(
      async (): Promise<WidgetPreviewRemoteExecutionResult> => ({
        kind: 'widget',
        target: entry.target,
        dataConfig: createEmptyDataConfig(),
        dimensions: [],
        source: [],
        requestId: entry.requestId,
      }),
    )
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      widgetDataService: {
        applyStaticDataConfigs: vi.fn(),
        collectRemoteEntries: () => [entry],
        executeRemoteEntry,
        applyRemoteExecutionResult: vi.fn(() => {
          loaded = true
        }),
        getDataConfigForEntry: vi.fn(),
        applyRemoteResult: vi.fn(),
        isQuizLoaded: () => loaded,
      },
    })

    await runtime.start()
    expect(executeRemoteEntry).toHaveBeenCalledTimes(1)
    expect(getQuizRuntimeStatus('quiz-once')).toMatchObject({ state: 'ready' })

    await vi.advanceTimersByTimeAsync(15000)
    expect(executeRemoteEntry).toHaveBeenCalledTimes(1)

    runtime.dispose()
    expect(getQuizRuntimeStatus('quiz-once')).toMatchObject({ state: 'idle' })
  })

  it('共享公共接口轮询继续更新其他部件，但不覆盖已加载的测验题库', async () => {
    const quizEntry = createQuizEntry('quiz-shared', 'public')
    const widgetEntry: WidgetPreviewRemoteEntry = {
      ...createAjaxEntry('widget-shared'),
      requestType: 'public',
      publicRequestId: 'public-1',
    }
    const publicDataConfig = createPublicDataConfig()
    // 公共传参可从测验目标发起，显式刷新须重新加载全部订阅，之后轮询继续保护答题。
    quizEntry.target.component.dataConfig = publicDataConfig
    const publicRequest = createPublicRequest()
    publicRequest.requestParams.Params.id = 'old'
    let quizLoaded = false
    const quizApplyRemoteResult = vi.fn(() => {
      quizLoaded = true
    })
    const widgetApplyRemoteResult = vi.fn()
    vi.mocked(customizeHttpRequest).mockResolvedValue({ data: [{ quizId: 'quiz-shared' }] })
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [publicRequest],
      getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      widgetDataService: {
        applyStaticDataConfigs: vi.fn(),
        collectRemoteEntries: () => [quizEntry, widgetEntry],
        executeRemoteEntry: vi.fn(),
        applyRemoteExecutionResult: vi.fn(),
        getDataConfigForEntry: () => publicDataConfig,
        applyRemoteResult: (entry) => {
          if (entry.target.id === quizEntry.target.id) quizApplyRemoteResult()
          else widgetApplyRemoteResult()
        },
        isQuizLoaded: () => quizLoaded,
      },
    })

    await runtime.start()
    expect(quizApplyRemoteResult).toHaveBeenCalledTimes(1)
    expect(widgetApplyRemoteResult).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    expect(customizeHttpRequest).toHaveBeenCalledTimes(2)
    expect(quizApplyRemoteResult).toHaveBeenCalledTimes(1)
    expect(widgetApplyRemoteResult).toHaveBeenCalledTimes(2)

    await runtime.passParameters({
      targetKind: 'widget',
      targetId: quizEntry.target.id,
      assignments: [{ targetProperty: '["request-1","Params",["id"],"public-1"]', value: 'new' }],
    })
    expect(customizeHttpRequest).toHaveBeenCalledTimes(3)
    expect(quizApplyRemoteResult).toHaveBeenCalledTimes(2)
    expect(widgetApplyRemoteResult).toHaveBeenCalledTimes(3)
    expect(vi.mocked(customizeHttpRequest).mock.lastCall?.[0].requestParams.Params.id).toBe('new')
    await vi.advanceTimersByTimeAsync(5000)
    expect(quizApplyRemoteResult).toHaveBeenCalledTimes(2)
    expect(widgetApplyRemoteResult).toHaveBeenCalledTimes(4)

    runtime.dispose()
  })
})

describe('Point 集合交付', () => {
  const fields: LuaCollection['fields'] = [
    { id: 'id', name: '编号', required: true, kind: 'text' },
    { id: 'name', name: '名称', required: true, kind: 'text' },
    { id: 'entityId', name: '实体', required: true, kind: 'text' },
    { id: 'position', name: '位置', required: true, kind: 'vector3' },
    { id: 'rotation', name: '旋转', kind: 'quaternion' },
    { id: 'isActive', name: '启用', kind: 'boolean' },
    { id: 'alarmLevel', name: '告警', kind: 'number' },
  ]
  const input: LuaCollection = { id: 'points', name: '点位', primaryKey: 'id', kind: 'array', fields }
  const bindings = fields.map(field => pointBinding(field.id, field.id === 'id' ? 'key' : field.id))
  const row = { key: 1, name: '车辆', entityId: 42, position: ['0', 2, -1], rotation: '0,0,0,1', isActive: 'false', alarmLevel: '2' }
  const convert = (source: PointDelivery['source']) => mapPointRows(input, { bindings, source })
  it('按 Lua 声明做字段转换，只发送映射字段', () => {
    expect(convert([{ ...row, resourceKey: '不允许行数据覆盖资源' }])).toEqual([{
      id: '1', name: '车辆', entityId: '42', position: { x: 0, y: 2, z: -1 },
      rotation: { x: 0, y: 0, z: 0, w: 1 }, isActive: false, alarmLevel: 2,
    }])
    expect(() => convert([row, { ...row, key: '1' }])).toThrow('重复')
    expect(() => convert([{ ...row, entityId: '' }])).toThrow('缺少')
    expect(() => convert([{ ...row, position: [0, Infinity, 2] }])).toThrow('位置')
    expect(() => convert([{ ...row, rotation: [0, 0, 0, 0] }])).toThrow('旋转')
    expect(() => convert(Array(1001).fill(row))).toThrow('1000')
    expect(convert(Array.from({ length: 1000 }, (_, key) => ({ ...row, key })))).toHaveLength(1000)
  })

  function setup(config: ComponentDataConfig) {
    config.bindings = bindings
    const object: SceneObject = {
      id: 'point_1', name: '打点', type: 'component', visible: true, locked: false, order: 0,
      component: { componentId: 'point', schemaVersion: 1, coordinateMode: 'local', properties: {}, resourceIds: [] },
      transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      metadata: { dataConfig: config },
    }
    const accepted: PointDelivery['source'][] = []
    const status = vi.fn()
    const applySceneObject = vi.fn()
    const runtime = new SceneDataPollingRuntime({
      getPublicRequests: () => [createPublicRequest()], getRequestGlobalConfig: createEmptyRequestGlobalConfig,
      getSceneObjects: () => [object], applySceneObject, onPointStatus: status,
      applyPointRows: async (_id, delivery) => { accepted.push(mapPointRows(input, delivery)) },
    })
    return { runtime, accepted, status, applySceneObject, object }
  }

  it('静态整批更新，失败保留成功快照，解绑清空，绝不改根变换', async () => {
    const config = createEmptyDataConfig([row, { ...row, key: 2 }])
    const { runtime, accepted, status, applySceneObject, object } = setup(config)
    try {
      await runtime.start()
      expect(accepted[0]).toHaveLength(2)
      await runtime.start()
      expect(accepted).toHaveLength(1)
      config.request = { type: 'static', config: { data: [row, row] } }
      await runtime.start()
      expect(status.mock.lastCall?.[1]?.error).toContain('重复')
      expect(accepted).toHaveLength(1)
      config.request = { type: 'static', config: { data: [null] } }
      await runtime.start()
      expect(accepted).toHaveLength(1)
      object.metadata = {}
      await runtime.start()
      expect(accepted[1]).toEqual([])
      expect(applySceneObject).not.toHaveBeenCalled()
    } finally { runtime.dispose() }
  })

  it('保留旧版映射，按行合并同名来源列，变更或移除副请求只重算一次', async () => {
    const config = createEmptyDataConfig([row, { ...row, key: 2 }])
    const { runtime, accepted, applySceneObject } = setup(config)
    // 首项使用旧版以路径为编号的映射，次项使用面板生成的独立行编号。
    config.bindings = bindings.slice(0, 4)
    const extra = createDataConfigRequestItem({
      id: 'alarm',
      request: { type: 'static', config: { data: [{ key: 3 }, { key: 4 }] } },
      bindings: [{ ...pointBinding('alarmLevel', 'key'), id: 'manual-1' }],
    })
    config.requests!.push(extra)
    try {
      await runtime.start()
      expect(accepted).toHaveLength(1)
      expect(accepted[0]).toMatchObject([{ id: '1', alarmLevel: 3 }, { id: '2', alarmLevel: 4 }])
      extra.request = { type: 'static', config: { data: [{ key: 0 }] } }
      await runtime.start()
      expect(accepted[1]?.[0]).toMatchObject({ id: '1', alarmLevel: 0 })
      expect(accepted[1]?.[1]).not.toHaveProperty('alarmLevel')
      config.requests!.pop()
      await runtime.start()
      expect(accepted).toHaveLength(3)
      expect(accepted[2]?.[0]).not.toHaveProperty('alarmLevel')
      expect(accepted[2]?.[1]).toMatchObject({ id: '2', entityId: '42' })
      expect(applySceneObject).not.toHaveBeenCalled()
    } finally { runtime.dispose() }
  })

  it('空白草稿不阻塞，公共接口返回前不下发半份集合，删除请求后忽略迟到结果', async () => {
    const config = createEmptyDataConfig([row])
    const { runtime, accepted } = setup(config)
    config.bindings = bindings.slice(0, 4)
    const extra = createDataConfigRequestItem({
      id: 'remote', request: createPublicDataConfig().request, bindings: [pointBinding('alarmLevel', '')],
    })
    config.requests!.push(extra)
    const request = vi.mocked(customizeHttpRequest)
    request.mockReset()
    try {
      await runtime.start()
      expect(request).not.toHaveBeenCalled()
      expect(accepted).toHaveLength(1)
      extra.bindings = [pointBinding('alarmLevel', 'key')]
      config.request = { type: 'static', config: { data: [{ ...row, key: 2 }] } }
      let resolve!: (value: unknown) => void
      request.mockImplementationOnce(() => new Promise(done => { resolve = done }) as ReturnType<typeof customizeHttpRequest>)
      const pending = runtime.start()
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
      expect(accepted).toHaveLength(1)
      config.requests!.pop()
      await runtime.start()
      resolve({ data: [{ key: 4 }] })
      await pending
      expect(accepted).toHaveLength(2)
      expect(accepted[1]?.[0]).toMatchObject({ id: '2' })
      expect(accepted[1]?.[0]).not.toHaveProperty('alarmLevel')
    } finally { runtime.dispose() }
  })

  it('数据集快照能与公共接口组合，快照失效时保留已确认点位', async () => {
    const config = createEmptyDataConfig([row])
    const { runtime, accepted, status } = setup(config)
    config.bindings = bindings.slice(0, 4)
    config.request = { type: 'dataset', config: { datasetProperty: null } }
    config.requests!.push(createDataConfigRequestItem({
      id: 'remote', request: createPublicDataConfig().request, bindings: [pointBinding('alarmLevel', 'key')],
    }))
    vi.mocked(customizeHttpRequest).mockResolvedValueOnce({ data: [{ key: 3 }] })
    try {
      await runtime.start()
      expect(accepted).toHaveLength(1)
      expect(accepted[0]?.[0]).toMatchObject({ id: '1', alarmLevel: 3 })
      config.dataset.source = []
      await runtime.start()
      expect(accepted).toHaveLength(1)
      expect(status.mock.lastCall?.[1]?.error).toContain('数据集')
    } finally { runtime.dispose() }
  })

  it('公共请求轮询失败保留旧集合，解绑后忽略迟到请求', async () => {
    vi.useFakeTimers()
    const config = createPublicDataConfig()
    const { runtime, accepted, status } = setup(config)
    const request = vi.mocked(customizeHttpRequest)
    request.mockResolvedValueOnce({ data: [row] })
    try {
      await runtime.start()
      expect(accepted[0]).toHaveLength(1)
      request.mockRejectedValueOnce(new Error('离线'))
      await vi.advanceTimersByTimeAsync(5000)
      expect(accepted).toHaveLength(1)
      expect(status.mock.lastCall?.[1]?.error).toBeTruthy()
      let resolve!: (value: unknown) => void
      request.mockImplementationOnce(() => new Promise(done => { resolve = done }) as ReturnType<typeof customizeHttpRequest>)
      await vi.advanceTimersByTimeAsync(5000)
      config.bindings = []
      await runtime.start()
      resolve({ data: [row] })
      await vi.advanceTimersByTimeAsync(1)
      expect(accepted).toHaveLength(2)
      expect(accepted[1]).toEqual([])
    } finally { runtime.dispose(); vi.useRealTimers() }
  })
})
