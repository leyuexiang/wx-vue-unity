import { describe, expect, it, vi } from 'vitest'
import { createEmptyScene, createDefaultTransform } from '@/scene-core'
import { JsonRpcUnityCloudRuntime, type UnityTransport, type UnityEventEnvelope } from '@/unity-runtime'
import type { PointRuntimeNotification } from '@/scene-platform/core/pointRuntime'

const state = (total = 2) => ({ total, alarmCount: 0, ready: total, loading: 0, failed: 0, inactive: 0, unbound: 0, limited: 0, lastError: '' })
/** 真实协议入口配合受控传输，精确重现重建和迟到响应。 */
async function fixture(events = true) {
  const listeners = new Map<string, (event: UnityEventEnvelope<unknown>) => void>()
  const leases = new Map<string, string>()
  // 按播放器实际可达性控制清场回执，区分已清理的远端根和断网时仍待重建的根。
  let failure: '声明缺失' | '模型失败' | '断网' | undefined
  const removed: string[] = []
  let clears = 0
  let count = 0, envelope: Record<string, unknown> = {}, statusReply: ((payload: Record<string, unknown>) => Promise<unknown>) | undefined
  const transport: UnityTransport = {
    connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined), notify: vi.fn(),
    subscribe: vi.fn((name, listener) => { listeners.set(name, listener as (event: UnityEventEnvelope<unknown>) => void); return () => { listeners.delete(name) } }) as UnityTransport['subscribe'],
    request: vi.fn(async (method, request) => {
      let payload: unknown = {}
      if (method === 'editor.v1.session.initialize') payload = { protocolVersion: 1, capabilities: {
        sceneTypes: ['local3d'], objectTypes: ['model'], gizmoModes: ['translate'],
        features: { 'component.control': true, 'component.root': true, 'component.events': events },
      } }
      if (method === 'editor.v1.scene.loadDraft') {
        envelope = request
        leases.clear()
      }
      if (method === 'editor.v1.scene.clear') {
        clears++
        if (failure === '断网') throw new Error('清场时连接已中断')
        leases.clear()
      }
      if (method === 'editor.v1.component.control') {
        const input = request.payload as Record<string, unknown>
        if (input.action === 'create') {
          if (input.instanceId === 'b' && failure === '模型失败') return {
            protocolVersion: 1, requestId: request.requestId, success: false,
            error: { code: 'RESOURCE_UNAVAILABLE', message: '默认模型不可用' },
          }
          leases.set(String(input.instanceId), 'lease_' + ++count)
          if (input.instanceId === 'b' && failure === '断网') throw new Error('创建回执丢失')
          payload = { componentId: 'point', instanceId: input.instanceId, lease: leases.get(String(input.instanceId)), properties: [], dataInputs: [], boundResources: [] }
          if (input.instanceId === 'b' && failure === '声明缺失') payload = { ...input, lease: leases.get('b') }
        } else if (input.action === 'remove') {
          const id = String(input.instanceId)
          if (leases.get(id) !== input.lease) throw new Error('租约不匹配')
          removed.push(id)
          leases.delete(id)
        } else if (input.action === 'status') payload = await statusReply?.(input)
      }
      return { protocolVersion: 1, requestId: request.requestId, success: true, payload }
    }) as UnityTransport['request'],
  }
  const runtime = new JsonRpcUnityCloudRuntime(transport)
  const objects = ['a', 'b'].map(instanceId => ({ instanceId, objectType: 'component' as const, name: instanceId,
    transform: createDefaultTransform(), visible: true, locked: false, properties: {}, resourceRefKeys: [],
    component: { componentId: 'point', schemaVersion: 1 as const, coordinateMode: 'local' as const, resourceIds: [], properties: {} },
  }))
  const scene = { ...createEmptyScene('301'), objects }
  await runtime.connect(); await runtime.loadScene(scene)
  const notification = (id: string, sequence: number, type: PointRuntimeNotification['eventType'] = 'state.changed', data = state() as Record<string, unknown>) => ({
    instanceId: id, componentId: 'point' as const, lease: leases.get(id)!, sequence, eventType: type, data, updatedAt: 1000 + sequence,
  })
  const emit = (payload: PointRuntimeNotification, extra: Record<string, unknown> = {}) => listeners.get('editor.v1.component.event')?.({
    ...envelope, ...extra, type: 'editor.v1.component.event', eventId: 'event-' + payload.sequence, payload,
  } as UnityEventEnvelope<unknown>)
  return { runtime, scene, objects, listeners, notification, emit, leases, removed,
    fail: (reason?: typeof failure) => { failure = reason }, clearCount: () => clears,
    setReply: (reply: NonNullable<typeof statusReply>) => { statusReply = reply } }
}

describe('Point 状态与事件协议', () => {
  it.each([
    ['声明缺失', '描述不完整'], ['模型失败', 'RESOURCE_UNAVAILABLE'], ['断网', '创建回执丢失'],
  ] as const)('第二个实例创建遇到%s，旧状态失效且重开只接受新租约', async (reason, message) => {
    const f = await fixture()
    try {
      const old = f.notification('a', 90)
      f.emit(old)
      f.fail(reason)
      await expect(f.runtime.loadScene(f.scene)).rejects.toThrow(message)
      expect(f.clearCount()).toBe(1)
      expect(f.removed).toEqual(reason === '声明缺失' ? ['b'] : [])
      if (reason !== '断网') expect(f.leases.size).toBe(0)
      for (const id of ['a', 'b']) {
        expect(f.runtime.getComponentDescription(id)).toBeUndefined()
        expect(f.runtime.getComponentState(id)).toBeUndefined()
      }
      // 断网时不能假定清场成功。恢复后重新投递完整草稿，并模拟旧根的迟到消息。
      const pending = reason === '断网' ? f.notification('a', 99) : undefined
      f.fail()
      await f.runtime.loadScene(f.scene)
      expect([...f.leases.keys()]).toEqual(['a', 'b'])
      f.emit(old)
      if (pending) f.emit(pending)
      expect(f.runtime.getComponentState('a')).toBeUndefined()
      f.emit(f.notification('a', 1))
      expect(f.runtime.getComponentState('a')?.data.total).toBe(2)
    } finally {
      await f.runtime.disconnect()
    }
  })

  it('缺少点位集合声明时拒绝下发，保留实例供诊断', async () => {
    const f = await fixture()
    try {
      await expect(f.runtime.applyPointRows('a', { source: [], bindings: [] })).rejects.toThrow('没有点位集合声明')
      expect(f.runtime.getComponentDescription('a')?.lease).toBe(f.leases.get('a'))
    } finally {
      await f.runtime.disconnect()
    }
  })

  it('按会话、代次、实例租约和递增序号隔离；拒绝无效聚合并返回快照副本', async () => {
    const f = await fixture(); const listener = vi.fn(); f.runtime.on('componentEvent', listener)
    f.emit(f.notification('a', 1)); f.emit(f.notification('b', 1, 'click', { id: 'same', entityId: 'b' }))
    f.emit(f.notification('a', 1)); f.emit({ ...f.notification('a', 2), lease: 'old' })
    f.emit(f.notification('a', 2), { sceneGeneration: 0 }); f.emit(f.notification('a', 2), { sessionId: 'old' })
    f.emit(f.notification('a', 2, 'state.changed', { ...state(), total: -1 }))
    f.emit(f.notification('a', 3, 'click', { id: 'same', entityId: 'a' }))
    expect(listener).toHaveBeenCalledTimes(3)
    expect(f.runtime.getComponentState('a')?.data.total).toBe(2)
    expect(f.runtime.getComponentState('b')).toBeUndefined()
    const snapshot = f.runtime.getComponentState('a')!; snapshot.data.total = 99
    expect(f.runtime.getComponentState('a')?.data.total).toBe(2)
    await f.runtime.disconnect(); expect(f.listeners.size).toBe(0)
  })
  it('较新点击先到时仍接纳查询状态，较旧查询不得覆盖更新后的状态', async () => {
    const f = await fixture(); let resolve!: (value: unknown) => void
    f.setReply(() => new Promise(done => { resolve = done }))
    const query = f.runtime.queryComponentState('a'); await vi.waitFor(() => expect(resolve).toBeDefined())
    f.emit(f.notification('a', 10, 'click', { id: 'same' })); resolve(f.notification('a', 9))
    await query; expect(f.runtime.getComponentState('a')?.data.total).toBe(2)
    resolve = undefined!; const later = f.runtime.queryComponentState('a'); await vi.waitFor(() => expect(resolve).toBeDefined())
    f.emit(f.notification('a', 12, 'state.changed', state(3))); resolve(f.notification('a', 11))
    await later; expect(f.runtime.getComponentState('a')?.data.total).toBe(3)
    await f.runtime.disconnect()
  })
  it('删除同名重建、切场及迟到查询不能复活旧状态', async () => {
    const f = await fixture(); const old = f.notification('a', 100); let resolve!: (value: unknown) => void
    f.setReply(() => new Promise(done => { resolve = done }))
    const query = f.runtime.queryComponentState('a'); await vi.waitFor(() => expect(resolve).toBeDefined())
    await f.runtime.deleteComponent('a'); await f.runtime.createObject(f.objects[0]!)
    f.emit(old); resolve(old); await query; expect(f.runtime.getComponentState('a')).toBeUndefined()
    f.emit(f.notification('a', 1)); expect(f.runtime.getComponentState('a')?.data.total).toBe(2)
    // 使用场景定义的正式编号，使这一步确实切换场景。
    const previous = f.notification('a', 200); await f.runtime.loadScene({ ...f.scene, id: '302' })
    f.emit(previous); expect(f.runtime.getComponentState('a')).toBeUndefined()
    await f.runtime.clearScene(); f.emit(f.notification('a', 300)); expect(f.runtime.getComponentState('a')).toBeUndefined()
    await f.runtime.disconnect()
  })
  it('错配的查询实例不能污染其他实例；旧播放器明确提示能力缺失', async () => {
    const f = await fixture(); f.setReply(async () => f.notification('b', 1))
    await expect(f.runtime.queryComponentState('a')).rejects.toThrow('有效的点位状态')
    expect(f.runtime.getComponentState('b')).toBeUndefined(); await f.runtime.disconnect()
    const old = await fixture(false)
    await expect(old.runtime.queryComponentState('a')).rejects.toThrow('尚未支持')
    await old.runtime.disconnect()
  })
})
