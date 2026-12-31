import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSceneDefinition, createSceneStore, type SceneObject, type ViewportHost } from '@/scene-platform'
import type { PointRuntimeNotification, PointStateSnapshot } from '@/scene-platform/core/pointRuntime'
import type { SceneObjectInteractionEvent } from '@/scene-platform/runtime/sceneRuntime'
import { ACTION_TYPE_ENUM, CONDITION_RULE_TYPE_ENUM, FIXED_VALUE_TYPE_ENUM, INTERACTIVE_EVENT_ENUM, JUDGMENT_TYPE_ENUM, OBJECT_TYPE_ENUM } from '@/enums/scenePanelEnum'
import type { ActionItem, ConditionItem, InteractionEvent } from '@/types/threeScene'
import { createEditorSceneObjectBehaviorRuntime } from '../editorSceneObjectBehaviorRuntime'
import { registerSceneRequestParameterHandler } from '../widgetRuntime/sceneDataRequestActions'
import { evaluateCondition } from '@/utils/renderScene/conditionRuntime'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { createDeleteSceneSubtreesCommand } from '@/scene-platform/commands/deleteSceneSubtreesCommand'

const cleanups: Array<() => void> = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.useRealTimers() })
const object = (id: string): SceneObject => ({ id, name: id, type: 'component', visible: true, locked: false, order: 0,
  transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  component: { componentId: 'point', coordinateMode: 'local', schemaVersion: 1, properties: {}, resourceIds: [] } })
const condition = (field: string, value: number | boolean): ConditionItem => ({ id: 'condition', status: true,
  sourceObjectType: OBJECT_TYPE_ENUM.ComponentDataValue, sourceComponentDataField: field,
  targetObjectType: OBJECT_TYPE_ENUM.FixedValue, targetFixedValueType: typeof value === 'number' ? FIXED_VALUE_TYPE_ENUM.Number : FIXED_VALUE_TYPE_ENUM.Boolean,
  targetFixedValue: value, judgmentType: JUDGMENT_TYPE_ENUM.Equal,
} as ConditionItem)
const rule = (actions: ActionItem[], conditions: ConditionItem[] = []): InteractionEvent => ({ id: 'rule', eventType: INTERACTIVE_EVENT_ENUM.Click, isOpen: true,
  conditionGroupList: [{ id: 'group', conditionGroupName: '条件', conditionBlokList: [{ id: 'block', conditionRuleType: CONDITION_RULE_TYPE_ENUM.All, conditionList: conditions, actionList: actions }] }],
})
/** 两个真实领域实例共享同名点位，运行时替身仅负责提供引擎回传。 */
function fixture(event: InteractionEvent, status?: InteractionEvent) {
  const a = { ...object('a'), metadata: { interactiveEvent: [event], statusList: status ? [status] : [] } }
  const b = { ...object('b'), metadata: { interactiveEvent: [event] } }
  const scene = createSceneDefinition({ id: '301', name: 'Point 验收', type: 'local3d', coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true }, objects: [a, b, object('target')] })
  const store = createSceneStore(scene), states = new Map<string, PointStateSnapshot>()
  let interaction: ((event: SceneObjectInteractionEvent) => void) | undefined
  const stateListeners = new Set<(event: PointRuntimeNotification) => void>()
  const setObjectVisible = vi.fn(() => true)
  const runtime = { setObjectVisible, getComponentState: (id: string) => states.get(id), queryComponentState: vi.fn(async () => undefined),
    subscribeObjectInteraction: (listener: typeof interaction) => { interaction = listener; return () => { interaction = undefined } },
    subscribeComponentEvent: (listener: (event: PointRuntimeNotification) => void) => { stateListeners.add(listener); return () => { stateListeners.delete(listener) } },
  }
  const host = { getStore: () => store, getRuntime: () => runtime } as unknown as ViewportHost
  const behavior = createEditorSceneObjectBehaviorRuntime({ getViewportHost: () => host }); cleanups.push(behavior.dispose)
  const emit = (id: string, data: Record<string, unknown>) => interaction?.({ objectId: id, eventType: 'click', metadata: { $pointEvent: data } })
  const state = (id: string, alarmCount: number) => { const data = { total: 2, alarmCount, ready: 2, loading: 0, failed: 0, inactive: 0, unbound: 0, limited: 0, lastError: '' }; states.set(id, { data, updatedAt: 1000 }); stateListeners.forEach(listener => listener({ instanceId: id, componentId: 'point', lease: 'lease', eventType: 'state.changed', sequence: 1, data, updatedAt: 1000 })) }
  return { behavior, store, scene, emit, state, stateListeners, setObjectVisible }
}

describe('Point 规则求值与传参', () => {
  it('保存重开及撤销删除只恢复规则，编辑态不自动执行请求参数副作用', async () => {
    const action: ActionItem = { id: 'pass', actionType: ACTION_TYPE_ENUM.PassParameters, parameterTargetKind: 'model',
      actionTargetUuid: 'target', modelParameterMappings: [{ sourceRequestId: '$pointState', sourceField: 'total',
        targetProperty: '["request-1","Params",["total"]]' }] }
    const f = fixture(rule([action]), { ...rule([action]), id: 'status-rule' })
    const handler = vi.fn<Parameters<typeof registerSceneRequestParameterHandler>[0]>(async () => undefined)
    cleanups.push(registerSceneRequestParameterHandler(handler))
    const payload = serializeSceneDefinitionToFourPackages(f.scene)
    f.store.loadScene(assembleSceneDefinitionFromRuntimeFragments({ manifest: { contentJson: payload }, options: { sceneId: '301' } }))
    const command = createDeleteSceneSubtreesCommand(['a'], () => undefined)
    command.execute(f.store)
    command.undo(f.store)
    await f.behavior.observeSceneObject(f.store.getObject('a')!)
    f.state('a', 1)
    f.emit('a', { entityId: 'restored' })
    await vi.advanceTimersByTimeAsync(0)
    expect(f.store.getObject('a')?.metadata?.statusList).toHaveLength(1)
    expect(f.store.getObject('a')?.metadata?.interactiveEvent).toHaveLength(1)
    expect(handler).not.toHaveBeenCalled()
    expect(f.setObjectVisible).not.toHaveBeenCalled()
  })
  it.each([undefined, 'a', 'b'])('当前来源 %s 按本次点位事件传参，其他实例不可借用', async source => {
    const action: ActionItem = { id: 'pass', actionType: ACTION_TYPE_ENUM.PassParameters, parameterTargetKind: 'model', actionTargetUuid: 'target',
      ...(source ? { parameterSource: { kind: 'object', id: source } as const } : {}),
      modelParameterMappings: [{ sourceRequestId: '$pointEvent', sourceField: 'entityId', targetProperty: '["request-1","Params",["id"]]' }] }
    const f = fixture(rule([{ id: 'delay', actionType: ACTION_TYPE_ENUM.Delay, delayMs: 1000 }, action], [condition('$pointEvent.alarmActive', true)]))
    // 对照真实请求参数协议验证延迟传参。
    const handler = vi.fn<Parameters<typeof registerSceneRequestParameterHandler>[0]>(async () => undefined)
    cleanups.push(registerSceneRequestParameterHandler(handler))
    f.emit('a', { id: 'same', entityId: 'edit', alarmActive: true }); expect(handler).not.toHaveBeenCalled()
    await f.behavior.startPreview(); f.emit('a', { id: 'same', entityId: 'first', alarmActive: true })
    f.emit('b', { id: 'same', entityId: 'second', alarmActive: false })
    await vi.advanceTimersByTimeAsync(1000)
    // 其他实例没有本次事件值，传参动作必须整体跳过。
    if (source === 'b') expect(handler).not.toHaveBeenCalled()
    else { expect(handler).toHaveBeenCalledOnce(); expect(handler.mock.calls[0]?.[0]).toMatchObject({ assignments: [{ value: 'first' }] }) }
    expect(f.store.getObject('a')?.metadata).not.toHaveProperty('$pointEvent')
  })
  it('状态镜像驱动阈值边沿，取消预览释放订阅且不写入存档', async () => {
    const f = fixture(rule([]), rule([{ id: 'hide', actionType: ACTION_TYPE_ENUM.ModelVisibility, actionTargetUuid: 'target', modelVisibility: false }], [condition('$pointState.alarmCount', 1)]))
    await f.behavior.startPreview(); f.state('a', 1); await vi.advanceTimersByTimeAsync(0)
    expect(f.setObjectVisible).toHaveBeenCalledTimes(1)
    f.state('a', 1); await vi.advanceTimersByTimeAsync(0); expect(f.setObjectVisible).toHaveBeenCalledTimes(1)
    expect(f.store.getObject('a')?.metadata).not.toHaveProperty('$pointState')
    f.behavior.exitPreview(); expect(f.stateListeners.size).toBe(0)
    f.setObjectVisible.mockClear(); f.state('a', 0); f.state('a', 1); await vi.advanceTimersByTimeAsync(0); expect(f.setObjectVisible).not.toHaveBeenCalled()
  })
  it.each(['delete', 'exit', 'scene'])('等待期间 %s 后不会继续执行 Point 动作', async operation => {
    const f = fixture(rule([{ id: 'delay', actionType: ACTION_TYPE_ENUM.Delay, delayMs: 1000 }, { id: 'hide', actionType: ACTION_TYPE_ENUM.ModelVisibility, actionTargetUuid: 'target', modelVisibility: false }], [condition('$pointEvent.alarmActive', true)]))
    await f.behavior.startPreview(); f.emit('a', { alarmActive: true })
    if (operation === 'delete') f.store.removeObject('a')
    else if (operation === 'exit') f.behavior.exitPreview()
    else f.store.loadScene({ ...f.scene, id: '302' })
    f.setObjectVisible.mockClear(); await vi.advanceTimersByTimeAsync(1000); expect(f.setObjectVisible).not.toHaveBeenCalled()
  })
  it('允许零和 false，拒绝嵌套路径、非标量及其他组件冒充', () => {
    const point = { ...object('a'), metadata: { $pointState: { alarmCount: 0 }, $pointEvent: { alarmActive: false } } }
    const context = { kind: 'sceneObject' as const, sceneObject: point, store: { getObject: () => null } }
    expect(evaluateCondition(condition('$pointState.alarmCount', 0), context)).toBe(true)
    expect(evaluateCondition(condition('$pointEvent.alarmActive', false), context)).toBe(true)
    expect(evaluateCondition(condition('$pointState.alarmCount.value', 0), context)).toBe(false)
    expect(evaluateCondition(condition('$pointEvent.alarmActive', false), { ...context, sceneObject: { ...point, component: undefined } })).toBe(false)
  })
})
