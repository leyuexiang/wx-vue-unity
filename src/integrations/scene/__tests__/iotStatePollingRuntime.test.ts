import { describe, expect, it, vi } from 'vitest'
import type { SceneObject } from '@/scene-platform'
import { createDataConfigRequestItem, createEmptyDataConfig } from '@/types/data-config'
import { pointBinding, type PointDelivery } from '@/scene-platform/core/pointData'
import { getIotState } from '@/servers/manual/iot/api'
import { SceneDataPollingRuntime } from '../widgetRuntime/sceneDataPollingRuntime'

vi.mock('@/servers/manual/iot/api', () => ({
  getIotState: vi.fn(),
}))

const mockedGetIotState = vi.mocked(getIotState)

describe('三维实例物联网状态绑定', () => {
  it('点位图层按请求隔离物联网同名来源，复用场景授权，不修改根对象', async () => {
    mockedGetIotState.mockReset()
    const dataConfig = createEmptyDataConfig([{ id: 'p1' }])
    dataConfig.bindings = [pointBinding('id', 'id')]
    for (const key of ['isActive', 'isAlarm']) {
      // 两个传感器都返回 value，映射后才能合并。
      dataConfig.requests!.push(createDataConfigRequestItem({
        id: key,
        request: {
          type: 'adapter',
          config: { adapterId: 'iot-state', config: {
            deviceId: 'sensor', pointCode: key, delivery: 'polling', pollIntervalSeconds: 5,
          } },
        },
        bindings: [pointBinding(key, 'value')],
      }))
    }
    const object: SceneObject = {
      id: 'layer', name: '打点', type: 'component', visible: true, locked: false, order: 0,
      transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      component: { componentId: 'point', schemaVersion: 1, coordinateMode: 'local', properties: {}, resourceIds: [] },
      metadata: { dataConfig },
    }
    mockedGetIotState.mockImplementation(async (deviceId, pointCode) => ({
      eventId: pointCode, schemaVersion: '1.0', eventTime: '2026-11-13T03:28:00Z', tenantId: 2,
      deviceId, pointCode, value: pointCode === 'isActive', valueType: 'BOOLEAN',
    }))
    const delivered: PointDelivery[] = []
    const applySceneObject = vi.fn()
    const runtime = new SceneDataPollingRuntime({
      getSceneObjects: () => [object], getPublicRequests: () => [],
      getRequestGlobalConfig: () => ({ requestOriginUrl: '', requestInterval: null, requestIntervalUnit: 'second', requestParams: { Header: {} } }),
      getRuntimeContext: () => ({ sceneId: '42' }),
      applyPointRows: async (_, delivery) => { delivered.push(delivery) },
      applySceneObject,
    })
    try {
      await runtime.start()
      expect(mockedGetIotState).toHaveBeenCalledTimes(2)
      for (const code of ['isActive', 'isAlarm']) {
        expect(mockedGetIotState).toHaveBeenCalledWith('sensor', code, { sceneId: '42', objectId: 'layer' })
      }
      expect(delivered).toHaveLength(1)
      expect(delivered[0]?.source).toEqual([{ 'points.id': 'p1', 'points.isActive': true, 'points.isAlarm': false }])
      expect(applySceneObject).not.toHaveBeenCalled()
    } finally { runtime.dispose() }
  })

  it.each(['draft', 'published', 'anonymous'] as const)('按场景访问方式查询状态并复用运行态对象属性映射 (%s)', async (mode) => {
    mockedGetIotState.mockClear()
    const dataConfig = createEmptyDataConfig([{ value: true }])
    dataConfig.request = {
      type: 'adapter',
      config: {
        adapterId: 'iot-state',
        config: {
          deviceId: 'iot-resident-device-01', pointCode: 'temperature', delivery: 'polling', pollIntervalSeconds: 5,
        },
      },
    }
    dataConfig.requests![0]!.bindings = [{
      kind: 'object', targetPath: 'visible', sourceField: 'value', valueType: 'boolean',
    }]
    const object: SceneObject = {
      id: 'pump-01', name: '泵', type: 'model', visible: true, locked: false, order: 0,
      transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      metadata: {
        dataConfig,
      },
    }
    mockedGetIotState.mockResolvedValue({
      eventId: 'event-1', schemaVersion: '1.0', eventTime: '2026-11-13T03:28:00Z', tenantId: 2,
      deviceId: 'iot-resident-device-01', pointCode: 'temperature', value: false, valueType: 'BOOLEAN',
    })
    const applied: SceneObject[] = []
    const applyObject = vi.fn((next: SceneObject) => { applied.push(next) })
    const runtime = new SceneDataPollingRuntime({
      getSceneObjects: () => [object],
      getPublicRequests: () => [],
      getRequestGlobalConfig: () => ({ requestOriginUrl: '', requestInterval: null, requestIntervalUnit: 'second', requestParams: { Header: {} } }),
      getRuntimeContext: () => ({ sceneId: '42', publicPreview: mode !== 'draft' }),
      ...(mode === 'published' ? {
        getIotPublicationAccess: () => ({ publicationId: 'PUB-10', publicationTicket: 'test-ticket' }),
      } : {}),
      applySceneObject: applyObject,
    })

    try {
      await runtime.start()
      if (mode === 'anonymous') {
        expect(mockedGetIotState).not.toHaveBeenCalled()
        expect(applyObject).not.toHaveBeenCalled()
        return
      }
      expect(mockedGetIotState).toHaveBeenCalledWith('iot-resident-device-01', 'temperature', mode === 'published'
        ? { publicationId: 'PUB-10', publicationTicket: 'test-ticket', objectId: 'pump-01' }
        : { sceneId: '42', objectId: 'pump-01' })
      expect(applied.at(-1)?.visible).toBe(false)
      expect(applyObject).toHaveBeenCalledWith(expect.objectContaining({ visible: false }), { runtimeOnly: true })
      expect(object.visible).toBe(true)
    } finally {
      runtime.dispose()
    }
  })
})
