import { describe, expect, it, vi } from 'vitest'
import { createSceneDefinition } from '@/scene-platform'
import { createEmptyScene } from '@/scene-core'
import { projectSceneForUnity } from '../runtime/projectSceneForUnity'
import { JsonRpcUnityCloudRuntime } from '../runtime/JsonRpcUnityCloudRuntime'
import { UnityEditorSceneRuntime } from '../runtime/UnityEditorSceneRuntime'
import type { UnityTransport } from '../connection/UnityTransport'
import type { UnityEventEnvelope, UnityPublicationStreamingDelta, UnityRequestEnvelope } from '../protocol/types'

describe('Unity草稿分块策略', () => {
  it('保留显式关闭和原区块定义，投影不修改源场景', () => {
    const scene = createSceneDefinition({ id: 'stream', name: '分块策略', type: 'local3d',
      coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true } })
    scene.streaming = { groups: [], chunks: [], options: { enabled: false, maxLoadingJobs: 2, unloadDelayMs: 5000 } }
    const before = JSON.stringify(scene)
    expect(projectSceneForUnity(scene).streaming).toEqual(scene.streaming)
    expect(JSON.stringify(scene)).toBe(before)
  })

  it('按编辑器上下文复用已有覆盖规则', () => {
    const scene = createSceneDefinition({ id: 'stream', name: '分块策略', type: 'local3d',
      coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true } })
    scene.streaming = { groups: [], chunks: [], options: { enabled: true, maxLoadingJobs: 4 },
      runtimeOverrides: { editor: { maxLoadingJobs: 1 }, preview: { maxLoadingJobs: 2 } } }
    expect(projectSceneForUnity(scene).streaming?.options?.maxLoadingJobs).toBe(1)
    expect(scene.streaming.options?.maxLoadingJobs).toBe(4)
  })

  it('经真实协议组装发送策略，不能停留在前端对象', async () => {
    const request = vi.fn(async (method: string, envelope: { requestId: string }) => ({
      protocolVersion: 1, requestId: envelope.requestId, success: true,
      payload: method === 'editor.v1.session.initialize' ? { protocolVersion: 1,
        capabilities: { sceneTypes: ['local3d'], objectTypes: ['model'], gizmoModes: [], features: {} } } : {},
    }))
    const transport = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}),
      request, notify: vi.fn(), subscribe: vi.fn(() => () => {}) } as unknown as UnityTransport
    const runtime = new JsonRpcUnityCloudRuntime(transport)
    await runtime.connect()
    const scene = createEmptyScene('stream')
    scene.streaming = { groups: [], chunks: [], options: { enabled: false } }
    await runtime.loadScene(scene)
    expect(request).toHaveBeenLastCalledWith('editor.v1.scene.loadDraft', expect.objectContaining({
      payload: expect.objectContaining({ streaming: scene.streaming }),
    }))
    await runtime.disconnect()
  })

  it('固定发布从首个候选通知起按代次接收调度，并携带当前票据提交增量', async () => {
    const callbacks = new Map<string, (message: UnityEventEnvelope<unknown>) => void>()
    const request = vi.fn(async (method: string, envelope: UnityRequestEnvelope<unknown>) => ({
      protocolVersion: 1, requestId: envelope.requestId, success: true,
      payload: method === 'editor.v1.session.initialize' ? {
        protocolVersion: 1, capabilities: { sceneTypes: ['local3d'], objectTypes: ['model'], gizmoModes: [],
          features: { 'scene.publicationResources': true, 'scene.publicationStreaming': true } },
      } : method === 'editor.v1.scene.loadDraft' ? { streamingCandidates: ['21'] }
        : { mountedInstanceIds: ['21'], unmountedInstanceIds: [] },
    }))
    const transport = {
      connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), request, notify: vi.fn(),
      subscribe: vi.fn((type, callback) => { callbacks.set(type, callback); return () => callbacks.delete(type) }),
    } as unknown as UnityTransport
    const runtime = new JsonRpcUnityCloudRuntime(transport, {
      publicationId: 'PUB-21', ticket: 'initial', apiBaseUrl: 'https://publication.test',
      downloadOrigins: ['https://downloads.test'], catalog: {},
    })
    const candidates = vi.fn()
    runtime.on('streamingCandidates', candidates)
    await runtime.connect()
    try {
      await runtime.loadScene(createEmptyScene('stream'), { publicationStreaming: true })
      const [, loaded] = request.mock.calls.at(-1)!
      expect(loaded.payload).toMatchObject({ publicationStreaming: true })
      expect(candidates.mock.calls).toEqual([[{ instanceIds: ['21'] }]])
      const event: UnityEventEnvelope<{ instanceIds: string[] }> = {
        protocolVersion: 1, type: 'editor.v1.scene.streamingCandidates', eventId: '21',
        sceneId: loaded.sceneId, sessionId: loaded.sessionId, sceneGeneration: loaded.sceneGeneration - 1,
        payload: { instanceIds: ['22'] },
      }
      callbacks.get(event.type)?.(event)
      expect(candidates).toHaveBeenCalledTimes(1)
      callbacks.get(event.type)?.({ ...event, sceneGeneration: loaded.sceneGeneration })
      expect(candidates).toHaveBeenLastCalledWith({ instanceIds: ['22'] })

      const delta = { activateInstanceIds: ['21'], releaseInstanceIds: [], pinInstanceIds: ['21'],
        catalog: {}, ticket: 'renewed' }
      await expect(runtime.applyPublicationStreamingDelta(delta)).resolves.toMatchObject({
        mountedInstanceIds: ['21'], unmountedInstanceIds: [],
      })
      expect(request).toHaveBeenLastCalledWith('editor.v1.scene.applyStreamingDelta', expect.objectContaining({
        sceneGeneration: loaded.sceneGeneration, payload: delta,
      }))
    } finally {
      await runtime.disconnect()
    }
  })

  it.each([false, true])('镜头切换丢弃旧候选，保留隐藏实例的回执为 %s', async (retainsVisuals) => {
    const modelA = { id: '21', name: '模型甲', type: 'model' as const, visible: true, locked: false, order: 0,
      transform: { kind: 'local' as const, position: [0, 0, 0] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number], scale: 1 },
      asset: { id: '991', kind: 'unity-model' as const, url: 'unity-resource://991' } }
    const modelB = { ...modelA, id: '22', name: '模型乙', order: 1 }
    const scene = createSceneDefinition({
      id: 'stream', name: '模型切换', type: 'local3d', objects: [modelA, modelB],
      coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true },
    })
    const callbacks = new Map<string, (message: UnityEventEnvelope<unknown>) => void>()
    const playerMounted = new Set<string>()
    const applyDelta = (delta: UnityPublicationStreamingDelta) => {
      if (!retainsVisuals) return {
        mountedInstanceIds: delta.activateInstanceIds, unmountedInstanceIds: delta.releaseInstanceIds,
      }
      const mountedInstanceIds = delta.activateInstanceIds.filter((id) => !playerMounted.has(id))
      const shownInstanceIds = delta.activateInstanceIds.filter((id) => playerMounted.has(id))
      mountedInstanceIds.forEach((id) => playerMounted.add(id))
      return { mountedInstanceIds, shownInstanceIds, hiddenInstanceIds: delta.releaseInstanceIds, unmountedInstanceIds: [] }
    }
    const request = vi.fn(async (method: string, envelope: UnityRequestEnvelope<unknown>) => {
      const payload = method === 'editor.v1.session.initialize' ? {
        protocolVersion: 1, capabilities: { sceneTypes: ['local3d'], objectTypes: ['model'], gizmoModes: [],
          features: { 'scene.publicationResources': true, 'scene.publicationStreaming': true } },
      } : method === 'editor.v1.scene.loadDraft' ? { streamingCandidates: [modelA.id] }
        : method === 'editor.v1.scene.applyStreamingDelta' ? applyDelta(envelope.payload as UnityPublicationStreamingDelta) : {}
      return { protocolVersion: 1, requestId: envelope.requestId, success: true, payload }
    })
    const transport = {
      connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), request, notify: vi.fn(),
      subscribe: vi.fn((type, callback) => { callbacks.set(type, callback); return () => callbacks.delete(type) }),
    } as unknown as UnityTransport
    const runtime = new UnityEditorSceneRuntime('local3d', {
      mode: 'webgpu', getHost: () => null, onStatus: vi.fn(),
      publicationStreaming: true, publicationResources: {
        publicationId: 'PUB-21', ticket: 'initial', apiBaseUrl: 'https://publication.test',
        downloadOrigins: ['https://downloads.test'], catalog: {
          991: { resourceId: '991', revision: '1', contentHash: 'hash', manifestSha256: 'sha256',
            contentFormat: 'model.gltf.v1', platform: 'WebGL', appCompatibility: '1.0.0', manifestPath: 'model.json' },
        },
      },
    })
    // 只替换通道连接层。候选、依赖、增量以及驻留确认均由实际前端桥处理。
    Object.assign(runtime, { transport })
    const adapter = runtime as unknown as { connectProtocol: () => Promise<void> }
    let releaseFirstFetch = () => {}
    const firstFetch = new Promise<void>((resolve) => { releaseFirstFetch = resolve })
    const hydration = vi.fn(async (ids: readonly string[]) => {
      if (ids.includes(modelA.id)) await firstFetch
      return scene.objects.filter((object) => ids.includes(object.id))
    })
    runtime.setObjectActivationResolver(hydration)
    const lifecycle = vi.fn()
    runtime.subscribeObjectLifecycle(lifecycle)
    try {
      await adapter.connectProtocol()
      await runtime.loadScene(scene)
      const load = request.mock.calls.find(([method]) => method === 'editor.v1.scene.loadDraft')![1]
      expect(hydration).not.toHaveBeenCalled()
      runtime.startPublishedObjectStreaming()
      await vi.waitFor(() => expect(hydration).toHaveBeenCalledWith([modelA.id]))
      const candidateEvent = (instanceIds: string[]) => callbacks.get('editor.v1.scene.streamingCandidates')?.({
        protocolVersion: 1, type: 'editor.v1.scene.streamingCandidates', eventId: 'candidate-event',
        sessionId: load.sessionId, sceneId: load.sceneId, sceneGeneration: load.sceneGeneration, payload: { instanceIds },
      })
      candidateEvent([modelB.id])
      releaseFirstFetch()
      await vi.waitFor(() => expect(lifecycle).toHaveBeenCalledWith({ type: 'mounted', objectId: modelB.id }))
      expect(lifecycle).not.toHaveBeenCalledWith({ type: 'mounted', objectId: modelA.id })
      const deltas = () => request.mock.calls.filter(([method]) => method === 'editor.v1.scene.applyStreamingDelta')
        .map(([, envelope]) => envelope.payload as UnityPublicationStreamingDelta)
      candidateEvent([])
      await vi.waitFor(() => expect(deltas().at(-1)).toMatchObject({
        releaseInstanceIds: [modelB.id], reportVisibilityChanges: true,
      }))
      if (retainsVisuals) {
        expect(lifecycle.mock.calls).toEqual([[{ type: 'mounted', objectId: modelB.id }]])
        // 隐藏期间依然是原实例，业务显隐可以更新锚点，不会触发实例重建。
        expect(await runtime.setObjectVisibleAsync(modelB.id, false)).toBe(true)
        expect(request).toHaveBeenCalledWith('editor.v1.object.update', expect.objectContaining({
          payload: expect.objectContaining({ instanceId: modelB.id, visible: false }),
        }))
        candidateEvent([modelB.id])
        await vi.waitFor(() => expect(deltas().at(-1)).toMatchObject({ activateInstanceIds: [modelB.id], catalog: {} }))
        expect(hydration.mock.calls).toEqual([[[modelA.id]], [[modelB.id]]])
        expect(lifecycle.mock.calls).toEqual([[{ type: 'mounted', objectId: modelB.id }]])
      } else {
        await vi.waitFor(() => expect(lifecycle).toHaveBeenCalledWith({ type: 'unmounted', objectId: modelB.id }))
      }
      expect(request.mock.calls.filter(([method]) => method === 'editor.v1.scene.loadDraft')).toHaveLength(1)
    } finally {
      releaseFirstFetch()
      runtime.dispose()
    }
  })
})
