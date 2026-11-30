import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACTION_TYPE_ENUM, CONDITION_RULE_TYPE_ENUM, FIXED_VALUE_TYPE_ENUM,
  INTERACTIVE_EVENT_ENUM, JUDGMENT_TYPE_ENUM, OBJECT_TYPE_ENUM,
} from '@/enums/scenePanelEnum'
import InputConfig from '@/packages/components/Control/VInput/config'
import { createSceneDefinition, createSceneStore, type SceneObject, type ViewportHost } from '@/scene-platform'
import { useSceneWidgetStore } from '@/stores/sceneEditStore'
import { createEmptyDataConfig } from '@/types/data-config'
import type { ActionItem, ConditionItem, InteractionEvent } from '@/types/threeScene'
import { createEditorSceneInteractionActionRuntimePort } from '../editorSceneInteractionActionRuntime'
import { createEditorSceneObjectBehaviorRuntime } from '../editorSceneObjectBehaviorRuntime'
import { parseSceneFourPackagePayload, serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { setWidgetPreviewState } from '../widgetRuntime/ports'
import { registerSceneRequestParameterHandler } from '../widgetRuntime/sceneDataRequestActions'
import { getWidgetEventRuntimeService } from '../widgetRuntime/widgetEventRuntimeService'

const cleanups: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers()
  setWidgetPreviewState(true)
})
afterEach(() => {
  cleanups.splice(0).forEach((dispose) => dispose())
  setWidgetPreviewState(false)
  vi.useRealTimers()
})

const delay: ActionItem = { id: 'timer', actionType: ACTION_TYPE_ENUM.Delay, delayMs: 1000 }
const hide = (id: string): ActionItem => ({
  id: 'hide-' + id, actionType: ACTION_TYPE_ENUM.ModelVisibility, actionTargetUuid: id, modelVisibility: false,
})
const clickRule = (actionList: ActionItem[]): InteractionEvent => ({
  id: 'event', eventType: INTERACTIVE_EVENT_ENUM.Click, isOpen: true,
  conditionGroupList: [{
    id: 'group', conditionGroupName: '规则',
    conditionBlokList: [{ id: 'block', conditionList: [], conditionRuleType: null, actionList }],
  }],
})
const model = (id: string): SceneObject => ({
  id, name: id, type: 'model', visible: true, locked: false, order: 0, assetRefs: [],
  transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
})

/** 通过真实对象事件和场景仓库触发，只有引擎输出使用替身以精确控制计时。 */
const objectFixture = async (actions: ActionItem[], initialStatus = false) => {
  const source = {
    ...model('source'),
    metadata: {
      dataConfig: createEmptyDataConfig(),
      ...(initialStatus ? { statusList: [clickRule(actions)] } : { interactiveEvent: [clickRule(actions)] }),
    },
  }
  const scene = createSceneDefinition({
    id: 'delay-scene', name: '等待回归', type: 'local3d',
    coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true },
    objects: [source, { ...model('first'), order: 1 }, { ...model('target'), order: 2 }],
  })
  const store = createSceneStore(scene)
  let click: (() => void) | undefined
  const setObjectVisible = vi.fn((_id: string, _visible: boolean) => true)
  const runtime = {
    setObjectVisible,
    subscribeObjectInteraction: (callback: (event: { objectId: string; eventType: 'click' }) => void) => {
      click = () => callback({ objectId: 'source', eventType: 'click' })
      return () => { click = undefined }
    },
  }
  const host = { getStore: () => store, getRuntime: () => runtime } as unknown as ViewportHost
  const behavior = createEditorSceneObjectBehaviorRuntime({ getViewportHost: () => host })
  cleanups.push(behavior.dispose)
  await behavior.startPreview()
  return { scene, store, behavior, setObjectVisible, click: () => click?.() }
}

describe('独立等待动作', () => {
  it('普通动作保持即时反馈，计时到点才按序执行后续动作', async () => {
    const fixture = await objectFixture([hide('first'), delay, hide('target')])
    fixture.click()
    expect(fixture.setObjectVisible.mock.calls).toEqual([['first', false]])
    await vi.advanceTimersByTimeAsync(999)
    expect(fixture.setObjectVisible).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.setObjectVisible.mock.calls).toEqual([['first', false], ['target', false]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['退出并重进', '源解绑', '禁用规则', '来源批量删除并恢复', '目标删除并恢复', '场景切换'])(
    '%s 时同步移除计时器并禁止执行旧动作',
    async (scenario) => {
      const fixture = await objectFixture([delay, hide('target')])
      const { store, scene, behavior, setObjectVisible } = fixture
      fixture.click()
      expect(vi.getTimerCount()).toBe(1)
      switch (scenario) {
        case '退出并重进':
          behavior.exitPreview()
          await behavior.startPreview()
          break
        case '源解绑': {
          const source = store.getObject('source')!
          const { dataConfig: _removedBinding, ...metadata } = source.metadata!
          store.upsertObject({ ...source, metadata })
          break
        }
        case '禁用规则': {
          const source = store.getObject('source')!
          store.upsertObject({ ...source, metadata: { ...source.metadata, interactiveEvent: [] } })
          break
        }
        case '来源批量删除并恢复': {
          const source = store.getObject('source')!
          store.removeObjectBatch(new Set(['source']))
          store.upsertObject(source)
          break
        }
        case '目标删除并恢复': {
          const target = store.getObject('target')!
          store.removeObject('target')
          store.upsertObject(target)
          break
        }
        case '场景切换':
          store.loadScene({ ...scene, id: 'replacement' })
          break
      }
      expect(vi.getTimerCount()).toBe(0)
      setObjectVisible.mockClear()
      await vi.advanceTimersByTimeAsync(1100)
      expect(setObjectVisible).not.toHaveBeenCalled()
    },
  )

  it('无效的历史等待配置跳过整段后续动作', async () => {
    const fixture = await objectFixture([{ ...delay, delayMs: 0 }, hide('target')])
    fixture.click()
    await vi.advanceTimersByTimeAsync(1000)
    expect(vi.getTimerCount()).toBe(0)
    expect(fixture.setObjectVisible).not.toHaveBeenCalled()
  })

  it('后续条件块使用点击当时的条件结果，等待期间的新数据不会改写它', async () => {
    const fixture = await objectFixture([delay])
    const source = fixture.store.getObject('source')!
    const event = clickRule([delay])
    event.conditionGroupList![0].conditionBlokList.push({
      id: 'after',
      conditionRuleType: CONDITION_RULE_TYPE_ENUM.All,
      conditionList: [{
        id: 'temperature', status: true,
        sourceObjectType: OBJECT_TYPE_ENUM.ComponentDataValue, sourceComponentDataField: 'temperature',
        targetObjectType: OBJECT_TYPE_ENUM.FixedValue, targetFixedValueType: FIXED_VALUE_TYPE_ENUM.Number,
        targetFixedValue: 80, judgmentType: JUDGMENT_TYPE_ENUM.GreaterThan,
      }] as ConditionItem[],
      actionList: [hide('target')],
    })
    fixture.store.upsertObject({ ...source, metadata: { ...source.metadata, interactiveEvent: [event] } })
    await fixture.behavior.observeSceneObject({ ...source, metadata: { dataConfig: createEmptyDataConfig([{ temperature: 90 }]) } })
    fixture.click()
    await fixture.behavior.observeSceneObject({ ...source, metadata: { dataConfig: createEmptyDataConfig([{ temperature: 50 }]) } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(fixture.setObjectVisible).toHaveBeenCalledWith('target', false)
  })

  it('计时状态独立续跑，进入预览可立即完成', async () => {
    const fixture = await objectFixture([delay, hide('target')], true)
    expect(fixture.setObjectVisible).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fixture.setObjectVisible).toHaveBeenCalledWith('target', false)
  })

  it.each(['正常完成', '删除显式来源', '退出并重进', '端口销毁'])(
    '二维点击从触发时捕获显式实时输入并受生命周期约束：%s',
    async (scenario) => {
      const store = useSceneWidgetStore()
      const button = new InputConfig()
      const input = new InputConfig()
      button.interactiveEvent = [clickRule([delay, {
        id: 'apply', actionType: ACTION_TYPE_ENUM.PassParameters, parameterTargetKind: 'model',
        actionTargetUuid: 'target', parameterSource: { kind: 'widget', id: 'source' },
        modelParameterMappings: [{ sourceRequestId: 'request-1', sourceField: 'value', targetProperty: '["request-1","Params",["id"]]' }],
      }])]
      store.totalWidgets = [{ id: 'button', component: button }, { id: 'source', component: input }]
      store.setWidgetRuntimeValue('source', 'value', '触发值')
      const handler = vi.fn(async () => undefined)
      cleanups.push(registerSceneRequestParameterHandler(handler))
      const port = createEditorSceneInteractionActionRuntimePort({ getSceneApi: () => null })
      cleanups.push(() => port.dispose?.())
      const pending = getWidgetEventRuntimeService().handleWidgetInteractiveEvent('button', INTERACTIVE_EVENT_ENUM.Click, port)
      expect(vi.getTimerCount()).toBe(1)
      store.setWidgetRuntimeValue('source', 'value', '最新值')
      if (scenario === '删除显式来源') {
        store.totalWidgets = [{ id: 'button', component: button }]
        store.totalWidgets = [{ id: 'button', component: button }, { id: 'source', component: input }]
      } else if (scenario === '退出并重进') {
        setWidgetPreviewState(false)
        setWidgetPreviewState(true)
      } else if (scenario === '端口销毁') {
        port.dispose?.()
      }
      if (scenario !== '正常完成') expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(1000)
      await pending
      if (scenario === '正常完成') {
        expect(handler).toHaveBeenCalledOnce()
        expect(handler).toHaveBeenCalledWith(expect.objectContaining({
          assignments: [expect.objectContaining({ value: '触发值' })],
        }))
      } else {
        expect(handler).not.toHaveBeenCalled()
      }
    },
  )

  it('四包序列化及解析保留等待字段和已有动作顺序', async () => {
    const fixture = await objectFixture([delay, hide('target')])
    const payload = serializeSceneDefinitionToFourPackages(fixture.scene)
    const documents = parseSceneFourPackagePayload(payload)
    expect(documents.dependencies.behaviors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        behaviorKey: 'event',
        conditionGroups: [expect.objectContaining({
          actions: expect.arrayContaining([
            expect.objectContaining({ actionType: 'delay', config: expect.objectContaining({ delayMs: 1000 }) }),
          ]),
        })],
      }),
    ]))
    const restored = assembleSceneDefinitionFromRuntimeFragments({
      manifest: { fragmentType: 'manifest', fragmentKey: fixture.scene.id, contentJson: JSON.stringify(payload) },
      options: { sceneId: fixture.scene.id },
    })
    expect(restored.objects.find((object) => object.id === 'source')?.metadata?.interactiveEvent)
      .toEqual([clickRule([delay, hide('target')])])
  })
})
