import { describe, expect, it, vi } from 'vitest'
import { pointBinding } from '@/scene-platform/core/pointData'
import { createDefaultTransform, createEmptyScene } from '@/scene-core'
import type {
  UnityEventEnvelope,
  UnityRuntimeCapabilities,
  UnityTransport,
} from '@/unity-runtime'
import { JsonRpcUnityCloudRuntime, UNITY_EDITOR_PROTOCOL_VERSION } from '@/unity-runtime'

const capabilities: UnityRuntimeCapabilities = {
  sceneTypes: ['local3d'],
  objectTypes: ['model'],
  gizmoModes: ['translate', 'rotate', 'scale'],
  features: {},
}

type EventListener = (event: UnityEventEnvelope<unknown>) => void

type TransportOptions = {
  platform?: 'WebGL' | 'StandaloneWindows64'
  capabilities?: UnityRuntimeCapabilities
  responseProtocolVersion?: number
  responseRequestId?: string
  initializeSuccess?: boolean
  gizmoSuccess?: boolean
}

const createTransport = (options: TransportOptions = {}) => {
  const subscribers = new Map<string, EventListener>()
  const request = vi.fn(async (method: string, envelope: { requestId: string }) => ({
    protocolVersion: options.responseProtocolVersion ?? UNITY_EDITOR_PROTOCOL_VERSION,
    requestId: options.responseRequestId ?? envelope.requestId,
    success: method === 'editor.v1.session.initialize'
      ? options.initializeSuccess !== false
      : method !== 'editor.v1.gizmo.mode.set' || options.gizmoSuccess !== false,
    payload: method === 'editor.v1.session.initialize'
      ? {
          protocolVersion: UNITY_EDITOR_PROTOCOL_VERSION,
          platform: options.platform,
          capabilities: options.capabilities ?? capabilities,
        }
      : {},
    error: options.initializeSuccess === false
      ? { code: 'INITIALIZE_FAILED', message: '初始化失败' }
      : options.gizmoSuccess === false && method === 'editor.v1.gizmo.mode.set'
        ? { code: 'RUNTIME_BUSY', message: 'Runtime 忙碌' }
        : undefined,
  }))
  const transport: UnityTransport = {
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    request: request as UnityTransport['request'],
    notify: vi.fn(),
    subscribe: vi.fn((type, listener) => {
      subscribers.set(type, listener as EventListener)
      return () => subscribers.delete(type)
    }) as UnityTransport['subscribe'],
  }
  return { transport, request, subscribers }
}

const createEvent = (
  request: ReturnType<typeof vi.fn>,
  overrides: Partial<UnityEventEnvelope<{ instanceId: string | null }>> = {},
): UnityEventEnvelope<{ instanceId: string | null }> => {
  const loadEnvelope = request.mock.calls[1]?.[1] as {
    sessionId: string
    sceneId: string
    sceneGeneration: number
  }
  return {
    protocolVersion: UNITY_EDITOR_PROTOCOL_VERSION,
    sessionId: loadEnvelope.sessionId,
    sceneId: loadEnvelope.sceneId,
    sceneGeneration: loadEnvelope.sceneGeneration,
    eventId: 'event-1',
    type: 'editor.v1.selection.changed',
    payload: { instanceId: 'object-1' },
    ...overrides,
  }
}

describe('JsonRpcUnityCloudRuntime', () => {
  const plugin = { pluginVersion: 1, lightmapsModes: ['NonDirectional'], supportedCapabilities: ['baked-color'] }
  const template = { templateSceneId: '701', templateVersionNo: 1, lightingResourceKey: 'scene-lighting/gallery',
    platform: 'WebGL' as const, lightmapsMode: 'NonDirectional' as const, requiredCapabilities: ['baked-color'] }

  it.each([
    { platform: undefined, lighting: plugin, reason: '未知平台' },
    { platform: 'StandaloneWindows64' as const, lighting: plugin, reason: 'StandaloneWindows64' },
    { platform: 'WebGL' as const, lighting: undefined, reason: '未提供' },
    { platform: 'WebGL' as const, lighting: { ...plugin, pluginVersion: 2 }, reason: '版本不兼容' },
    { platform: 'WebGL' as const, lighting: { ...plugin, lightmapsModes: [] }, reason: 'NonDirectional' },
    { platform: 'WebGL' as const, lighting: { ...plugin, supportedCapabilities: [] }, reason: 'baked-color' },
  ])('握手失败时在发送光照草稿前拒绝，普通场景仍可加载 $reason', async ({ platform, lighting, reason }) => {
    const { transport, request } = createTransport({ platform, capabilities: { ...capabilities, lighting } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await expect(runtime.loadScene({ ...createEmptyScene('301'), lightingTemplate: template })).rejects.toThrow(reason)
    expect(request).toHaveBeenCalledTimes(1)
    await runtime.loadScene(createEmptyScene('302'))
    expect(request).toHaveBeenCalledTimes(2)
    await runtime.disconnect()
  })

  it.each([{ geoHeadingDegrees: undefined }, { geoHeadingDegrees: [0] }, { geoHeadingDegrees: [0, 90] }])('按地理转向握手限制 90° 草稿 %j', async ({ geoHeadingDegrees }) => {
    const { transport, request } = createTransport({ platform: 'WebGL', capabilities: {
      ...capabilities, sceneTypes: ['local3d', 'gis'], lighting: { ...plugin, geoHeadingDegrees: [0, 90],
        supportedProfiles: geoHeadingDegrees && [{ ...template, local: true, geoHeadingDegrees }] },
    } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const loading = runtime.loadScene({ ...createEmptyScene('301'), type: 'gis', revisionNo: 1,
      lightingTemplate: { ...template, geoAnchor: { longitude: 104, latitude: 30, height: 10 }, headingDegrees: 90 } })
    if (geoHeadingDegrees?.includes(90)) await loading
    else await expect(loading).rejects.toThrow('90°')
    expect(request).toHaveBeenCalledTimes(geoHeadingDegrees?.includes(90) ? 2 : 1)
    await runtime.disconnect()
  })

  it.each([['directional'], ['shadow-mask'], ['light-probes'], ['reflection-probes'],
    ['directional', 'shadow-mask', 'light-probes', 'reflection-probes']].map(keys => ({ keys })))(
    '扩展能力 $keys 只按单条完整组合和角度加载，不拼接其他条目', async ({ keys }) => {
      const lightmapsMode = keys.includes('directional') ? 'CombinedDirectional' as const : 'NonDirectional' as const
      const requiredCapabilities = ['baked-color', ...keys]
      const profile = { lightmapsMode, requiredCapabilities, local: true, geoHeadingDegrees: [0] }
      const { transport, request } = createTransport({ platform: 'WebGL', capabilities: {
        ...capabilities, sceneTypes: ['local3d', 'gis'], lighting: { ...plugin, lightmapsModes: [lightmapsMode],
          supportedCapabilities: requiredCapabilities, geoHeadingDegrees: [0, 90],
          supportedProfiles: [profile, { ...template, local: true, geoHeadingDegrees: [0, 90] }] },
      } })
      const runtime = new JsonRpcUnityCloudRuntime(transport)
      await runtime.connect()
      const lightingTemplate = { ...template, lightmapsMode, requiredCapabilities }
      await runtime.loadScene({ ...createEmptyScene('301'), revisionNo: 1, lightingTemplate })
      const loadGeo = (headingDegrees: 0 | 90) => runtime.loadScene({ ...createEmptyScene('302'), type: 'gis', revisionNo: 1,
        lightingTemplate: { ...lightingTemplate, geoAnchor: { longitude: 104, latitude: 30, height: 10 }, headingDegrees } })
      await loadGeo(0)
      await expect(loadGeo(90)).rejects.toThrow('90°')
      expect(request).toHaveBeenCalledTimes(3)
      await runtime.disconnect()
    })

  it.each([
    { angles: undefined, local: true, allowed: false },
    { angles: [0], local: false, allowed: false },
    { angles: [0, 90], local: true, allowed: true },
    { angles: [0, 90, 180], local: true, allowed: false },
  ])('扩展光照仅在精确声明的范围内可用 $angles', async ({ angles, local, allowed }) => {
    const requiredCapabilities = ['baked-color', 'reflection-probes']
    const lightingTemplate = { ...template, requiredCapabilities }
    const { transport, request } = createTransport({ platform: 'WebGL', capabilities: {
      ...capabilities, sceneTypes: ['local3d', 'gis'], lighting: { ...plugin,
        supportedCapabilities: requiredCapabilities, geoHeadingDegrees: [0, 90],
        supportedProfiles: angles && [{ ...lightingTemplate, local, geoHeadingDegrees: angles }] },
    } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const localLoad = runtime.loadScene({ ...createEmptyScene('301'), revisionNo: 1, lightingTemplate })
    if (allowed) await localLoad
    else await expect(localLoad).rejects.toThrow('本地光照')
    const geoLoad = runtime.loadScene({ ...createEmptyScene('302'), type: 'gis', revisionNo: 1,
      lightingTemplate: { ...lightingTemplate, geoAnchor: { longitude: 104, latitude: 30, height: 10 }, headingDegrees: 90 } })
    if (allowed) await geoLoad
    else await expect(geoLoad).rejects.toThrow('90°')
    expect(request).toHaveBeenCalledTimes(allowed ? 3 : 1)
    await runtime.disconnect()
  })

  it('两种单项均通过时仍须明确公告共存组合，旧播放器给出更新提示', async () => {
    const requiredCapabilities = ['baked-color', 'light-probes', 'reflection-probes']
    const profiles = requiredCapabilities.slice(1).map(key => ({
      ...template, requiredCapabilities: ['baked-color', key], local: true, geoHeadingDegrees: [],
    }))
    const { transport, request } = createTransport({ platform: 'WebGL', capabilities: { ...capabilities,
      lighting: { ...plugin, supportedCapabilities: requiredCapabilities, supportedProfiles: profiles } } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = { ...createEmptyScene('302'), lightingTemplate: { ...template, requiredCapabilities } }
    await expect(runtime.loadScene(scene)).rejects.toThrow('更新播放器')
    expect(request).toHaveBeenCalledTimes(1)
    await runtime.disconnect()
  })

  it('已验证光照能力与平台后将场景修订和光照身份发送到引擎', async () => {
    const { transport, request } = createTransport({ platform: 'WebGL', capabilities: { ...capabilities, lighting: plugin } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await runtime.loadScene({ ...createEmptyScene('301'), revisionNo: 3, lightingTemplate: template })
    expect(request).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({
      payload: expect.objectContaining({ sceneId: '301', revisionNo: 3, lightingTemplate: template }),
    }))
    await runtime.disconnect()
  })

  it('includes native vegetation in snapshots and explicitly clears it in later scenes', async () => {
    const { transport, request } = createTransport({ capabilities: { ...capabilities, features: { 'vegetation.instanced': true } } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = createEmptyScene('forest')
    const definition = { enabled: true, ruleSetId: 'forest' }
    scene.settings.vegetation = definition
    await runtime.loadScene(scene)
    expect(request).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({ payload: expect.objectContaining({ vegetation: definition }) }))
    await runtime.loadScene(createEmptyScene('empty'))
    expect(request).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({ payload: expect.objectContaining({ vegetation: null }) }))
    await runtime.controlVegetation({ action: 'get' })
    expect(request).toHaveBeenLastCalledWith('editor.v1.vegetation.control', expect.objectContaining({ sceneId: 'empty', sceneGeneration: 2, payload: { action: 'get' } }))
  })

  it('keeps old players compatible and explains why native vegetation controls need an update', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = createEmptyScene('legacy')
    scene.settings.vegetation = { enabled: true }
    await runtime.loadScene(scene)
    const payload = (request.mock.calls.at(-1)?.[1] as unknown as { payload: Record<string, unknown> }).payload
    expect(payload).not.toHaveProperty('vegetation')
    await expect(runtime.controlVegetation({ action: 'get' })).rejects.toThrow('播放器需要更新')
    expect(request).not.toHaveBeenCalledWith('editor.v1.vegetation.control', expect.anything())
  })

  it('can apply camera settings while a live camera read is awaiting its response', async () => {
    const { transport, request } = createTransport({ capabilities: { ...capabilities, features: { 'camera.control': true } } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('camera'))
    const reply = request.getMockImplementation()!
    let finishRead!: () => void
    const readGate = new Promise<void>(resolve => { finishRead = resolve })
    request.mockImplementationOnce(async (...args) => {
      await readGate
      return reply(...args)
    })

    const read = runtime.controlCamera({ action: 'get' })
    await Promise.resolve()
    const edit = runtime.controlCamera({ action: 'apply', config: { fov: 45 } })
    try {
      await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('editor.v1.camera.control', expect.objectContaining({
        payload: { action: 'apply', config: { fov: 45 } },
      })))
    } finally {
      finishRead()
      await Promise.all([read, edit])
    }
  })

  it('sends geographic origins and layers to a GIS-capable player', async () => {
    const { transport, request } = createTransport({ capabilities: { ...capabilities, sceneTypes: ['local3d', 'gis'] } })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = createEmptyScene('geo')
    scene.type = 'gis'
    scene.geospatial = { origin: [110, 19, 0], terrainEnabled: false, layers: [] }
    await runtime.loadScene(scene)
    expect(request).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({
      payload: expect.objectContaining({ sceneType: 'gis', geospatial: scene.geospatial }),
    }))
  })

  it('rejects a GIS scene before sending it to an older local-only player', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = createEmptyScene('geo')
    scene.type = 'gis'
    await expect(runtime.loadScene(scene)).rejects.toThrow('请更新对应端的播放器')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('negotiates capabilities and sends a versioned scene load', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('scene-1'))
    expect(runtime.capabilities?.sceneTypes).toEqual(['local3d'])
    expect(request).toHaveBeenNthCalledWith(
      2,
      'editor.v1.scene.loadDraft',
      expect.objectContaining({
        protocolVersion: UNITY_EDITOR_PROTOCOL_VERSION,
        sceneId: 'scene-1',
        sceneGeneration: 1,
        payload: {
          sceneId: 'scene-1',
          revisionNo: 0,
          sceneType: 'local3d',
          objects: [],
          resources: [],
        },
      }),
    )
  })

  it('sends supported gizmo modes to Unity and keeps select mode local', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()

    await runtime.setGizmoMode('select')
    expect(request).toHaveBeenCalledOnce()

    await runtime.setGizmoMode('rotate')
    expect(request).toHaveBeenNthCalledWith(
      2,
      'editor.v1.gizmo.mode.set',
      expect.objectContaining({ payload: { mode: 'rotate' } }),
    )

    await runtime.setGizmoMode('scale')
    expect(request).toHaveBeenNthCalledWith(
      3,
      'editor.v1.gizmo.mode.set',
      expect.objectContaining({ payload: { mode: 'scale' } }),
    )
  })

  it('rejects gizmo modes that Unity did not advertise', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    runtime.capabilities = { ...capabilities, gizmoModes: ['translate'] }

    await expect(runtime.setGizmoMode('rotate')).rejects.toThrow('不支持 Gizmo 模式')
    expect(request).toHaveBeenCalledOnce()
  })

  it('reports Unity failures when changing gizmo mode', async () => {
    const { transport } = createTransport({ gizmoSuccess: false })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await expect(runtime.setGizmoMode('translate')).rejects.toThrow('Runtime 忙碌')
  })

  it('loads and clears the current Unity scene without changing the web scene store', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('scene-1'))
    await runtime.clearScene()
    expect(request).toHaveBeenNthCalledWith(3, 'editor.v1.scene.clear', expect.objectContaining({
      sceneId: 'scene-1',
      sceneGeneration: 2,
      payload: {},
    }))
  })

  it('sends selection and object transform edits against the current scene generation', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    const scene = createEmptyScene('scene-1')
    const object = {
      instanceId: 'object-1',
      objectType: 'primitive' as const,
      name: '演示立方体',
      visible: true,
      locked: false,
      transform: createDefaultTransform(),
      resourceRefKeys: [],
      properties: { primitiveType: 'cube' },
    }
    scene.objects.push(object)

    await runtime.connect()
    await runtime.loadScene(scene)
    runtime.setSelection(object.instanceId)
    await runtime.updateObject({ ...object, transform: { ...object.transform, position: [1, 2, 3] } })

    expect(transport.notify).toHaveBeenCalledWith('editor.v1.selection.set', expect.objectContaining({
      sceneId: 'scene-1',
      sceneGeneration: 1,
      payload: { instanceId: 'object-1' },
    }))
    expect(request).toHaveBeenNthCalledWith(3, 'editor.v1.object.update', expect.objectContaining({
      sceneId: 'scene-1',
      sceneGeneration: 1,
      payload: expect.objectContaining({ instanceId: 'object-1', transform: expect.objectContaining({ position: [1, 2, 3] }) }),
    }))
  })

  it('disconnects and removes event subscriptions when initialization fails', async () => {
    const { transport, subscribers } = createTransport({ initializeSuccess: false })
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await expect(runtime.connect()).rejects.toThrow('初始化失败')
    expect(transport.disconnect).toHaveBeenCalledOnce()
    expect(subscribers.size).toBe(0)
    expect(runtime.capabilities).toBeNull()
  })

  it('rejects mismatched response protocol versions and request ids', async () => {
    const wrongVersion = createTransport({ responseProtocolVersion: 2 })
    await expect(new JsonRpcUnityCloudRuntime(wrongVersion.transport).connect())
      .rejects.toThrow('响应协议版本不兼容')

    const wrongRequest = createTransport({ responseRequestId: 'wrong-request' })
    await expect(new JsonRpcUnityCloudRuntime(wrongRequest.transport).connect())
      .rejects.toThrow('requestId')
  })

  it('accepts only current protocol, session and scene generation events', async () => {
    const { transport, request, subscribers } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    const listener = vi.fn()
    runtime.on('selectionChanged', listener)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('scene-1'))

    const selectionListener = subscribers.get('editor.v1.selection.changed')
    expect(selectionListener).toBeDefined()
    selectionListener?.(createEvent(request))
    selectionListener?.(createEvent(request, { protocolVersion: 2 }))
    selectionListener?.(createEvent(request, { sceneGeneration: 0 }))
    selectionListener?.(createEvent(request, { sessionId: 'stale-session' }))

    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith({ instanceId: 'object-1' })
  })

  it('routes only current-session Unity preview clicks to the object interaction event', async () => {
    const { transport, request, subscribers } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    const listener = vi.fn()
    runtime.on('objectInteraction', listener)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('scene-1'))

    const clickListener = subscribers.get('editor.v1.object.interaction')
    expect(clickListener).toBeDefined()
    const current = createEvent(request)
    clickListener?.({ ...current, type: 'editor.v1.object.interaction', payload: { instanceId: 'object-1', eventType: 'click' } })
    clickListener?.({ ...current, type: 'editor.v1.object.interaction', sceneGeneration: 0, payload: { instanceId: 'object-1', eventType: 'click' } })

    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith({ instanceId: 'object-1', eventType: 'click' })
  })

  it('sends edit and preview mode changes through the negotiated Unity command channel', async () => {
    const { transport, request } = createTransport()
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    await runtime.loadScene(createEmptyScene('scene-1'))
    await runtime.setMode('preview')

    expect(request).toHaveBeenLastCalledWith('editor.v1.runtime.mode.set', expect.objectContaining({
      sceneId: 'scene-1',
      sceneGeneration: 1,
      payload: { mode: 'preview' },
    }))
  })
})

describe('组件控制协议', () => {
  it('按实例租约交付整批点位，重投影只回放最近成功结果，显式重开不继承', async () => {
    const { transport } = createTransport({ capabilities: { ...capabilities,
      features: { 'component.control': true, 'component.root': true } } })
    const send = transport.request
    const applied: Array<Record<string, unknown>> = []
    let generation = 0
    transport.request = vi.fn(async (method, envelope) => {
      if (method !== 'editor.v1.component.control') return send(method, envelope)
      const payload = envelope.payload as Record<string, unknown>
      const response = { success: true, requestId: envelope.requestId, protocolVersion: 1 }
      if (payload.action === 'create') return { ...response, payload: { ...payload, properties: [],
        dataInputs: [{ id: 'points', kind: 'array', primaryKey: 'id', fields: [
          { id: 'id', name: '点位编号', required: true, kind: 'text' },
          { id: 'position', name: '位置', required: true, kind: 'vector3' },
        ] }], boundResources: [], lease: 'point_' + ++generation } }
      if (payload.action === 'apply') {
        applied.push(payload)
        if (applied.length === 2) return { ...response, success: false, error: { code: 'INVALID_PAYLOAD', message: '点位无效' } }
      }
      return { ...response, payload: {} }
    }) as UnityTransport['request']
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    const scene = createEmptyScene('303')
    scene.objects = [{ instanceId: 'p', objectType: 'component', name: '打点', properties: {},
      resourceRefKeys: [], transform: createDefaultTransform(), visible: true, locked: false,
      component: { componentId: 'point', coordinateMode: 'local', schemaVersion: 1, properties: {}, resourceIds: [] } }]
    await runtime.connect()
    await runtime.loadScene(scene)
    const delivery = { source: [{ key: 3, location: [2, 1, 0] }],
      bindings: [pointBinding('id', 'key'), pointBinding('position', 'location')] }
    await runtime.applyPointRows('p', delivery)
    expect(applied[0]).toEqual({ action: 'apply', instanceId: 'p', lease: 'point_1', inputId: 'points',
      rows: [{ id: '3', position: { x: 2, y: 1, z: 0 } }] })
    await expect(runtime.applyPointRows('p', { ...delivery, source: [...delivery.source, ...delivery.source] }))
      .rejects.toThrow('重复')
    await runtime.applyPointRows('p', { ...delivery, isCurrent: () => false })
    expect(applied).toHaveLength(1)
    await expect(runtime.applyPointRows('p', { source: [], bindings: [] })).rejects.toThrow('INVALID_PAYLOAD')
    await runtime.loadScene(scene, { preserveComponentRows: true })
    expect(applied[2]).toEqual({ ...applied[0], lease: 'point_2' })
    await runtime.loadScene(scene)
    expect(applied).toHaveLength(3)
    await runtime.disconnect()
  })

  it('双实例隔离、切场重建、旧请求拒绝和清场', async () => {
    const { transport } = createTransport({ capabilities: { ...capabilities,
      features: { 'component.control': true, 'component.root': true } } })
    const send = transport.request
    const calls: Array<Record<string, unknown>> = []
    let count = 0
    transport.request = vi.fn(async (method, envelope) => {
      if (method !== 'editor.v1.component.control') return send(method, envelope)
      const payload = envelope.payload as Record<string, unknown>
      calls.push(payload)
      return { success: true, requestId: envelope.requestId, protocolVersion: 1,
        payload: { ...payload, properties: [{ id: 'scene_id', value: '301', default: '' }, { id: 'scale', value: 1, default: 1 }],
          dataInputs: [], boundResources: [], lease: 'lease_' + ++count } }
    }) as UnityTransport['request']
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    const scene = createEmptyScene('301')
    const objects = ['a', 'b'].map(instanceId => ({ instanceId, objectType: 'component' as const, name: '打点',
      properties: {}, resourceRefKeys: [], transform: createDefaultTransform(), visible: true, locked: false,
      component: { componentId: 'point', coordinateMode: 'local' as const, schemaVersion: 1 as const, properties: {}, resourceIds: [] } }))
    await runtime.connect()
    await runtime.loadScene({ ...scene, objects })
    expect(send).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({ payload: expect.objectContaining({ objects: [] }) }))
    const a = objects[0]!
    const edited = { ...a, component: { ...a.component, properties: { scale: 2 }, resourceIds: ['model/1'] } }
    await runtime.updateObject(edited)
    expect(calls[2]).toMatchObject({ action: 'configure', instanceId: 'a', lease: 'lease_1' })
    expect(calls[2]!.properties).toEqual({ scale: 2 })
    expect(runtime.getComponentDescription('b')?.boundResources).toEqual([])
    const snapshot = runtime.getComponentDescription('a')!
    snapshot.lease = 'forged'
    await runtime.updateObject({ ...edited, visible: false })
    expect(calls[3]).toMatchObject({ lease: 'lease_1', root: { visible: false } })
    expect(calls[3]!.properties).toEqual({})
    expect(calls[3]).not.toHaveProperty('resourceIds')
    await runtime.updateObject(a)
    expect(calls[4]).toMatchObject({ properties: { scale: 1 }, resourceIds: [] })
    await runtime.deleteComponent('b')
    expect(calls[5]).toEqual({ action: 'remove', instanceId: 'b', lease: 'lease_2' })
    expect(runtime.getComponentDescription('b')).toBeUndefined()
    const reloading = runtime.loadScene({ ...scene, objects: [a] })
    const stale = runtime.updateObject(a)
    await reloading
    await expect(stale).rejects.toThrow('SCENE_GENERATION_MISMATCH')
    expect(runtime.getComponentDescription('a')?.lease).not.toBe('lease_1')
    await runtime.clearScene()
    expect(runtime.getComponentDescription('a')).toBeUndefined()
    await runtime.disconnect()
  })
})
