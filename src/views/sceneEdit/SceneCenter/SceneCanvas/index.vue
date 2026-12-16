<script setup lang="ts">
import { computed, getCurrentInstance, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import LayerDOM from './LayerDOM/index.vue'
import Loading from '@/components/Loading/index.vue'
import { useSceneStore, useSceneWidgetStore } from '@/stores/sceneEditStore'
import { createCreateObjectCommand, createDefaultThreeMapObject, createSceneDefinition, createViewportHost, type ViewportHost } from '@/scene-platform'
import { getStagePointerCoordinate } from '@/utils/renderScene/pointerCoordinate'
import { MITT_ON_KEY_ENUM, DRAG_MODEL_ENUM } from '@/enums'
import type { EditorCreationModel } from '@/integrations/scene/editorCreationRouter'
import { createEditorUnityObject } from '@/integrations/scene/editorUnityCreationAdapter'
import { clearEditorSceneSelection } from '@/integrations/scene/editorSceneSelectionAdapter'
import { copyEditorSceneSubtrees } from '@/integrations/scene/editorSceneSubtreeCopy'
import { deleteEditorSceneSubtrees } from '@/integrations/scene/editorSceneSubtreeDeletion'
import { shouldDeleteEditorSceneObjectByKeyboard, shouldDuplicateEditorSceneObjectByKeyboard } from '@/integrations/scene/editorSceneObjectMutationAdapter'
import { calculateSceneStageLayout } from '@/utils/sceneStage'
import { loadEditorSceneDefinition, loadEditorSceneDefinitionIntoHost } from '@/integrations/scene/editorSceneLoadAdapter'
import { ensureEditorGisDefaultImageryLayer } from '@/integrations/scene/editorGisDefaultLayerAdapter'
import { setActiveSceneViewportHost, clearActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import { createEditorSceneDataPollingController, type EditorSceneDataPollingController } from '@/integrations/scene/editorSceneDataPollingController'
import { createEditorSceneObjectBehaviorRuntime, type EditorSceneObjectBehaviorRuntime } from '@/integrations/scene/editorSceneObjectBehaviorRuntime'
import { createCommandBusWidgetCommandPort, createSceneApiWidgetRuntimePort,
  createSceneApiWidgetOverlayHostPort, setWidgetCommandPort, setWidgetRuntimePort,
  setWidgetOverlayHostPort, resetWidgetRuntimePorts, isWidgetPreview } from '@/integrations/scene/widgetRuntime'
import { applyEditorDim3dTemplate, type ApplyEditorDim3dTemplateInput } from '@/integrations/scene/editorDim3dTemplateApplyService'
import { releaseOriginalScenePackages, retainOriginalScenePackages } from '@/integrations/scene/twoDPackagePreservation'
import { serializeSceneDefinitionToFourPackages } from '@/integrations/scene/sceneFourPackage'
import { appLogger } from '@/utils/logger'
import { dispatchEditorHistory } from '@/integrations/scene/editorSceneUndoRedoAdapter'
import { beginEditorSceneOperation, editorSceneOperation } from '@/integrations/scene/editorSceneOperationGate'
import { runConfirmedEditorCommand } from '@/integrations/scene/editorSceneCommandTransaction'
import { createSnowflakeId } from '@/utils/snowflakeId'
import { UnityEditorSceneRuntime } from '@/unity-runtime/runtime/UnityEditorSceneRuntime'
import { isUnityRenderModeConfigured, unityRenderConfig, type UnityRenderMode } from '@/unity-runtime/renderMode'
import { createDim3dSceneChunkReadSession, type Dim3dSceneChunkReadSession } from '@/integrations/scene/dim3dSceneChunkReader'
import { bindDim3dSceneChunkProjection } from '@/integrations/scene/dim3dSceneChunkProjection'
import { ensureEnabledEditorSceneWeather } from '@/integrations/scene/editorSceneWeatherAdapter'
import { useVegetationViewportSelection } from '../../vegetationStructure'
import { STRUCTURE_SCENE_OBJECT_SELECTION_KEY } from '../../SceneLeftPanel/components/StructurePanel/structurePanelSelectionHelpers'

/** 画布编排二维覆盖层与双端三维运行时，资源创建统一进入各自的命令链路。 */
const emit = defineEmits<{
  sceneLoadStateChange: [state: 'loading' | 'ready' | 'failed']
  /** 仅转发当前画布的异常断开，由持锁的编辑页统一解锁并关闭页签。 */
  rendererDisconnected: [message: string]
}>()
const props = defineProps<{ renderMode: UnityRenderMode | null; revisionNo?: number; sceneLockLost?: boolean }>()
const route = useRoute()
const widgetStore = useSceneWidgetStore()
const sceneStore = useSceneStore()
const eventBus = getCurrentInstance()?.proxy?.$eventBus
const viewport = ref<HTMLElement>()
const stage = ref<HTMLElement>()
const renderSurface = ref<HTMLElement>()
const vegetationViewport = useVegetationViewportSelection(stage, renderSurface)
const sceneObjectSelection = inject(STRUCTURE_SCENE_OBJECT_SELECTION_KEY, null)
const dimensions = ref({ width: 0, height: 0 })
const loading = ref(true)
const buildProgress = ref<number>()
const runtimeMessage = ref('')
const runtimeWarnings = ref<string[]>([])
const loadError = ref('')
const reloadScene = () => window.location.reload()
let host: ViewportHost | null = null
let polling: EditorSceneDataPollingController | null = null
let objectBehaviorRuntime: EditorSceneObjectBehaviorRuntime | null = null
let disposed = false
let layoutFrame = 0
// 使用资源面板的完整载荷联合，避免把文件模型错误收窄成二维部件。
let drag: EditorCreationModel | null = null
let template: ApplyEditorDim3dTemplateInput | null = null
let observer: ResizeObserver | null = null
// 模板覆盖与模型创建共用操作门禁；卸载时立即释放，迟到任务不能阻塞下一编辑页。
let releaseCanvasOperation: (() => void) | null = null
let chunkSession: Dim3dSceneChunkReadSession | null = null
let chunkProjectionBinding: ReturnType<typeof bindDim3dSceneChunkProjection> | null = null
const sceneId = String(route.query.id ?? '')
const layout = computed(() => calculateSceneStageLayout(dimensions.value.width, dimensions.value.height, widgetStore.getWidgetCanvasConfig()))
const stageStyle = computed(() => ({ width: `${layout.value.width}px`, height: `${layout.value.height}px`,
  left: `${layout.value.left}px`, top: `${layout.value.top}px`, transform: `scale(${layout.value.scale})`, transformOrigin: 'top left' }))

/** 尺寸与坐标更新按帧合并，分栏变化和预览容器移动共用同一条坐标换算链。 */
const refreshLayout = () => {
  if (layoutFrame || disposed) return
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0
    const bounds = viewport.value?.getBoundingClientRect()
    if (bounds) dimensions.value = { width: bounds.width, height: bounds.height }
    void nextTick(() => { if (stage.value && !disposed) widgetStore.setBoundingClientRect(stage.value.getBoundingClientRect()) })
  })
}
const stopSceneDataPolling = () => { polling?.dispose(); polling = null }
const restartSceneDataPolling = async () => {
  if (disposed || !host) return
  if (!polling) polling = createEditorSceneDataPollingController({
    getViewportHost: () => host,
    projectSceneObjectForRuntime: (object) =>
      objectBehaviorRuntime?.applyPreviewOverridesToSceneObject(object) ?? object,
    onSceneObjectUpdated: (object) => objectBehaviorRuntime?.observeSceneObject(object),
  })
  await polling.start()
}

const stopChunkProjection = () => {
  chunkProjectionBinding?.dispose()
  chunkProjectionBinding = null
  chunkSession = null
}

/**
 * 为当前固定修订建立只读分片会话。会话只在显式调用 loadSceneChunk 时请求后端，
 * 避免打开编辑页时把完整场景再次分页读取。
 */
const setupChunkProjection = (scene: ReturnType<typeof createSceneDefinition>) => {
  stopChunkProjection()
  const runtime = host?.getRuntime()
  const revisionNo = props.revisionNo
  if (!runtime?.applyLoadedInstanceProjection || typeof revisionNo !== 'number' || !Number.isInteger(revisionNo) || revisionNo < 1) return
  chunkSession = createDim3dSceneChunkReadSession({
    sceneId: scene.id,
    revisionNo,
    knownInstanceIds: scene.objects.map((object) => object.id),
  })
  chunkProjectionBinding = bindDim3dSceneChunkProjection(chunkSession, runtime)
}

/** 显式读取一个固定修订区块，并等待 Unity 表现投影完成。 */
const loadSceneChunk = async (chunkId: string) => {
  if (!chunkSession || !chunkProjectionBinding) throw new Error('当前场景未建立分片读取会话')
  if (!chunkId.trim()) throw new Error('区块编号不能为空')
  const result = await chunkSession.readPage({ chunkId: chunkId.trim(), includeRelations: true })
  await chunkProjectionBinding.flush()
  return result.state
}

/** 卸载一个已读取区块，只更新 Unity 表现集合，不修改 SceneStore。 */
const unloadSceneChunk = async (chunkId: string) => {
  if (!chunkSession || !chunkProjectionBinding) throw new Error('当前场景未建立分片读取会话')
  if (!chunkId.trim()) throw new Error('区块编号不能为空')
  chunkSession.unloadChunk(chunkId.trim())
  await chunkProjectionBinding.flush()
  return chunkSession.snapshot()
}

/**
 * 等比画布外的留白不属于视频，无法发送引擎拾取事件，因此在前端统一清选。
 * 模板的 self 限定只处理视口自身：视频、二维覆盖层及操作控件仍使用各自的点击链路，
 * 避免模型命中后又因事件冒泡被取消；预览、加载及编辑事务期间不改变选择。
 */
const clearSelectionFromViewportBlank = (event: MouseEvent) => {
  if (event.button !== 0 || disposed || !host || loading.value || isWidgetPreview() || editorSceneOperation.value) return
  sceneStore.setCurrentObjectLayerId(null)
  sceneStore.setSelectedThreeMapObjectId(null)
  // 领域选择同时驱动结构、属性面板及引擎操控器，不能只清空旧界面编号。
  void clearEditorSceneSelection({
    store: host.getStore(),
    bridge: host.getBridge(),
    setLegacySelectedObjectId: (objectId) => sceneStore.setCurrentTransformMaterialUuid(objectId),
    clearWidgetSelection: () => widgetStore.clearCurrentWidgetSelection(),
  }).catch((error) => {
    appLogger.warn('SceneCanvas', '画布留白清选同步失败', error)
    if (!disposed) ElMessage.error('取消选择同步失败，请重试')
  })
}

/** 事件总线保留来源资源卡片载荷，三维资源不得误创建为空白二维节点。 */
const startDrag = (value: unknown) => { drag = value as EditorCreationModel; template = null }
const cancelDrag = () => { drag = null; template = null }
const startTemplateDrag = (value: unknown) => { template = value as ApplyEditorDim3dTemplateInput; drag = null }

/** 地图接管画面，沿用参考工程的起点约定与同一场景只允许一个地图的命令校验。 */
const createChinaMap = async (target: ViewportHost) => {
  if (!target.getRuntime().capabilities.effects.threeMapTakeover) throw new Error('请更新播放器以使用中国3D地图')
  const store = target.getStore()
  const coordinate = store.getScene().coordinateSystem
  const object = createDefaultThreeMapObject(createSnowflakeId(), coordinate.kind === 'wgs84' ? {
    kind: 'geo', longitude: coordinate.defaultLongitude, latitude: coordinate.defaultLatitude, height: coordinate.defaultHeight,
    heading: 0, pitch: 0, roll: 0, scale: 1, altitudeMode: 'absolute',
  } : undefined)
  const applied = await runConfirmedEditorCommand(target, 'execute', createCreateObjectCommand(object),
    () => !disposed && host === target, () => store.setSelectedObjectId(object.id))
  return applied ? object.id : null
}

const drop = async (event: DragEvent) => {
  event.preventDefault()
  // 创建完成前禁止再次放置，保证异步失败时仍能精确补偿刚写入的那条命令。
  if (!host || disposed || isWidgetPreview() || loading.value || editorSceneOperation.value) { cancelDrag(); return }
  const bounds = stage.value?.getBoundingClientRect()
  if (!bounds || event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return
  const item = drag
  const templateItem = template
  let releaseOperation: (() => void) | null = null
  cancelDrag()
  try {
    if (templateItem) {
      // 未选择三维渲染方式时不能应用含三维内容的模板，避免只更新内存快照而没有运行端投影。
      // 已配置 Unity 渲染方式后统一进入模板应用服务，由服务负责类型校验、回放和失败补偿。
      if (templateItem.saveScope !== 'twoD' && !props.renderMode) {
        ElMessage.warning('含三维内容的模板需要先选择三维渲染方式')
        return
      }
      releaseOperation = beginEditorSceneOperation('template')
      releaseCanvasOperation = releaseOperation
      const confirmationMessage = templateItem.saveScope === 'twoD'
        ? '应用二维模板将按来源规则覆盖当前场景，并清空原有三维内容，是否继续？'
        : '应用模板将按来源规则覆盖当前场景，是否继续？'
      // 确认框挂载到页面根节点，显式复用上传场景文件的深色覆盖确认样式。
      await ElMessageBox.confirm(confirmationMessage, '应用模板', {
        type: 'warning',
        customClass: 'scene-edit-template-message-box',
        confirmButtonText: '确定',
        cancelButtonText: '取消',
      })
      stopSceneDataPolling()
      stopChunkProjection()
      const appliedScene = await applyEditorDim3dTemplate(templateItem, { host, isActive: () => !disposed })
      if (disposed) return
      // 用户明确选择整场景模板覆盖后，原三维包不再是当前编辑基线，不能在保存时恢复旧三维内容。
      retainOriginalScenePackages(sceneId, serializeSceneDefinitionToFourPackages(appliedScene))
      return
    }
    if (!item) return
    if (item.modelType !== DRAG_MODEL_ENUM.Widget) {
      if (!props.renderMode) { ElMessage.warning('请先选择三维渲染方式'); return }
      releaseOperation = beginEditorSceneOperation('createObject')
      releaseCanvasOperation = releaseOperation
      const activeHost = host
      const id = item.modelType === DRAG_MODEL_ENUM.Effect && item.effectType === 'three-map'
        ? await createChinaMap(activeHost)
        : await createEditorUnityObject(item, { clientX: event.clientX, clientY: event.clientY }, {
        host: activeHost, isActive: () => !disposed && host === activeHost,
        // 舞台会按编辑区缩放居中；先还原成舞台逻辑像素，再由 Runtime 按 Unity 画布尺寸归一化。
        toRuntimeScreenPoint: (point) => renderSurface.value
          ? getStagePointerCoordinate(point.clientX, point.clientY, renderSurface.value)
          : null,
      })
      // 二维选中与三维选中互斥；必须等待模型同步完成，失败时保留用户原有二维选择。
      if (id && !disposed) {
        widgetStore.setCurrentWidgetsIds([])
        widgetStore.setCurrentWidgetGroupId(null)
        ElMessage.success('三维资源已添加至场景')
      }
      return
    }
    const id = await widgetStore.createWidget(item, { clientX: event.clientX, clientY: event.clientY })
    if (id) widgetStore.setCurrentWidgetsIds([id])
  } catch (error) {
    if (!disposed && error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : '创建资源失败')
  } finally {
    releaseOperation?.()
    if (releaseCanvasOperation === releaseOperation) releaseCanvasOperation = null
    if (templateItem && templateItem.templateSceneId !== sceneId) releaseOriginalScenePackages(templateItem.templateSceneId)
    // 模板加载失败时也恢复数据调度，不能让一次失败覆盖操作永久停止已有二维请求。
    if (templateItem && !disposed) await restartSceneDataPolling()
  }
}

const replayHistory = (direction: 'undo' | 'redo') => dispatchEditorHistory(direction, {
  commandBus: host?.getCommandBus() ?? null,
  onApplied: () => eventBus?.emit(MITT_ON_KEY_ENUM.HISTORY_APPLIED, true),
  onError: (error) => ElMessage.error(error instanceof Error ? error.message : '历史回放失败，请检查场景状态'),
})

/** 同一个快捷键按当前选择交给二维仓库或三维复制事务。种植区域选中时两类对象都已清选。 */
const duplicateSelection = (event: KeyboardEvent, activeHost: ViewportHost) => {
  const store = activeHost.getStore()
  if (props.sceneLockLost || store.getScene().settings.readOnly === true) return
  const widgetIds = widgetStore.currentWidgetsIds ?? []
  const objectId = store.getSelectedObjectId()
  if (!widgetIds.length && !objectId) return
  event.preventDefault()
  // 长按只复制一次。三维多选须包含当前主选中编号，避免使用已经失效的结构面板多选状态。
  if (event.repeat) return
  if (widgetIds.length) widgetStore.duplicateWidgets(widgetIds)
  else if (objectId) {
    const selection = sceneObjectSelection?.value
    const ids = selection?.has(objectId) ? [...selection] : [objectId]
    void copyEditorSceneSubtrees(activeHost, ids).catch((error) => {
      if (!disposed && host === activeHost) ElMessage.warning(error instanceof Error ? error.message : '无法复制所选节点')
    })
  }
}

/** 捕获阶段先处理三维删除，画布和结构树共用当前场景仓库中的选中节点。 */
const handleDeleteSceneObjectKey = (event: KeyboardEvent) => {
  if (event.key !== 'Delete' || event.defaultPrevented || disposed || !host || loading.value ||
    props.sceneLockLost || isWidgetPreview() || editorSceneOperation.value) return
  if (!shouldDeleteEditorSceneObjectByKeyboard({
    key: event.key, target: event.target, composing: event.isComposing,
    ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
  }) || event.shiftKey) return

  const activeHost = host
  const store = activeHost.getStore()
  const objectId = store.getSelectedObjectId()
  if (!objectId || store.getScene().settings.readOnly || widgetStore.currentWidgetsIds?.length) return

  // 消费已命中的快捷键，避免播放器或二维部件再次处理。多选需包含主选中节点，防止误删旧选择。
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat) return
  const selection = sceneObjectSelection?.value
  const ids = selection?.has(objectId) ? [...selection] : [objectId]
  void deleteEditorSceneSubtrees(activeHost, ids).catch((error) => {
    if (!disposed && host === activeHost) ElMessage.warning(error instanceof Error ? error.message : '无法删除所选节点')
  })
}

/** 文本输入不抢占快捷键；选中组件的编辑事务继续交给来源仓库记录唯一历史。 */
const handleKey = (event: KeyboardEvent) => {
  // 门禁期间不允许快捷键穿插历史，否则创建失败补偿可能撤销到用户的其他操作。
  if (isWidgetPreview() || disposed || !host || loading.value || editorSceneOperation.value || event.defaultPrevented) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, .el-dialog, .el-drawer')) return
  const modifier = event.ctrlKey || event.metaKey
  if (modifier && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    void replayHistory(event.shiftKey ? 'redo' : 'undo')
    return
  }
  if (modifier && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    void replayHistory('redo')
    return
  }
  if (shouldDuplicateEditorSceneObjectByKeyboard({
    key: event.key, target: event.target, composing: event.isComposing,
    ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
  })) {
    duplicateSelection(event, host)
    return
  }
  const ids = widgetStore.currentWidgetsIds ?? []
  if ((event.key === 'Delete' || event.key === 'Backspace') && ids.length) { event.preventDefault(); widgetStore.deleteWidgets(ids) }
}

onMounted(async () => {
  eventBus?.on(MITT_ON_KEY_ENUM.MODEL_DRAG_START, startDrag)
  eventBus?.on(MITT_ON_KEY_ENUM.MODEL_DRAG_CANCEL, cancelDrag)
  eventBus?.on(MITT_ON_KEY_ENUM.TEMPLATE_DRAG_START, startTemplateDrag)
  eventBus?.on(MITT_ON_KEY_ENUM.TEMPLATE_DRAG_CANCEL, cancelDrag)
  window.addEventListener('keydown', handleDeleteSceneObjectKey, true)
  window.addEventListener('keydown', handleKey)
  observer = new ResizeObserver(refreshLayout)
  if (viewport.value) observer.observe(viewport.value)
  refreshLayout()
  emit('sceneLoadStateChange', 'loading')
  try {
    const result = await loadEditorSceneDefinition(sceneId)
    // 请求晚于卸载完成时，仓储刚保留的原始四包也必须释放。
    if (disposed || !stage.value || !renderSurface.value) { releaseOriginalScenePackages(sceneId); return }
    const isGis = route.query.sceneType === 'gis'
    let scene = result.scene ?? createSceneDefinition({ id: sceneId, name: '未命名场景', type: isGis ? 'gis' : 'local3d',
      coordinateSystem: isGis ? { kind: 'wgs84', defaultLongitude: 104.0668, defaultLatitude: 30.5728, defaultHeight: 0, terrainEnabled: false }
        : { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true } })
    if (props.renderMode) scene = ensureEnabledEditorSceneWeather(scene)
    if (props.renderMode && scene.type === 'gis') scene = await ensureEditorGisDefaultImageryLayer(scene)
    if (disposed) return
    if (props.renderMode && !isUnityRenderModeConfigured(props.renderMode)) {
      throw new Error('所选 Unity 渲染方式尚未完成部署配置')
    }
    host = createViewportHost({
      container: renderSurface.value,
      scene,
      ...(props.renderMode ? { runtimeFactory: (definition: typeof scene) => new UnityEditorSceneRuntime(definition.type, {
        mode: props.renderMode!,
        // 保存后父组件更新锁定修订，下一次投影直接使用新的授权上下文。
        getRevisionNo: () => props.revisionNo,
        cloudConfig: props.renderMode === 'cloud' ? {
          signalUrl: unityRenderConfig.cloud.signalUrl,
          appId: unityRenderConfig.cloud.appId,
          sceneKey: unityRenderConfig.cloud.sceneKey,
          ...(unityRenderConfig.cloud.connectionId ? { connectionId: unityRenderConfig.cloud.connectionId } : {}),
        } : undefined,
        webBootstrapUrl: props.renderMode === 'webgpu' ? unityRenderConfig.webgpu.bootstrapUrl : undefined,
        getHost: () => host,
        onStatus: (message) => { runtimeMessage.value = message },
        onBuildProgress: (percentage) => {
          // 只更新当前画布的加载动画，卸载后忽略迟到进度。
          if (!disposed && loading.value) buildProgress.value = percentage
        },
        onWarnings: (messages) => { runtimeWarnings.value = messages },
        onDisconnected: (message) => {
          // 卸载后的迟到通知不得影响后续编辑页；先停业务轮询，再交给父组件退出。
          if (disposed) return
          stopSceneDataPolling()
          emit('rendererDisconnected', message)
        },
      }) } : {}),
    })
    await host.mount()
    if (disposed) { host.dispose(); return }
    setActiveSceneViewportHost(host)
    objectBehaviorRuntime = createEditorSceneObjectBehaviorRuntime({ getViewportHost: () => host })
    sceneStore.setSceneApi(null)
    setWidgetCommandPort(createCommandBusWidgetCommandPort(() => host?.getCommandBus()))
    // 二维部件事件与三维模型事件共用当前 Runtime，保证跨二维/三维目标的动作能抵达真实引擎。
    setWidgetRuntimePort(
      createSceneApiWidgetRuntimePort(
        () => null,
        undefined,
        () => host?.getRuntime() ?? null,
      ),
    )
    const overlay = createSceneApiWidgetOverlayHostPort(() => null, () => host?.getRuntime() ?? null)
    setWidgetOverlayHostPort({
      ...overlay,
      refreshViewportLayout: refreshLayout,
      enterPreview: async () => {
        // 面板刚提交的配置须先投影到数据运行态，避免旧结果在进入瞬间触发一次错误状态动作。
        await restartSceneDataPolling()
        if (disposed) throw new Error('编辑器已关闭，无法进入预览')
        objectBehaviorRuntime?.preparePreview()
        try {
          await overlay.enterPreview()
          await objectBehaviorRuntime?.startPreview()
        } catch (error) {
          objectBehaviorRuntime?.exitPreview()
          throw error
        }
      },
      exitPreview: () => {
        objectBehaviorRuntime?.exitPreview()
        overlay.exitPreview()
      },
    })
    await loadEditorSceneDefinitionIntoHost(sceneId, { host, preloadedResult: result, skipSceneReplace: true, isActive: () => !disposed })
    if (disposed) return
    setupChunkProjection(scene)
    await restartSceneDataPolling()
    if (disposed) return
    host.getCommandBus().clear()
    emit('sceneLoadStateChange', 'ready')
    refreshLayout()
  } catch (error) {
    if (disposed) return
    objectBehaviorRuntime?.dispose()
    objectBehaviorRuntime = null
    clearActiveSceneViewportHost(host)
    host?.dispose()
    host = null
    appLogger.error('SceneCanvas', '场景加载失败', error)
    loadError.value = error instanceof Error ? error.message : '场景加载失败'
    ElMessage.error(loadError.value)
    emit('sceneLoadStateChange', 'failed')
  } finally { if (!disposed) loading.value = false }
})
watch(() => [widgetStore.widgetCanvasSize, layout.value.scale], refreshLayout, { deep: true })
watch(() => props.revisionNo, () => stopChunkProjection())
onBeforeUnmount(() => {
  disposed = true
  releaseCanvasOperation?.()
  releaseCanvasOperation = null
  stopSceneDataPolling()
  stopChunkProjection()
  observer?.disconnect()
  cancelAnimationFrame(layoutFrame)
  window.removeEventListener('keydown', handleDeleteSceneObjectKey, true)
  window.removeEventListener('keydown', handleKey)
  eventBus?.off(MITT_ON_KEY_ENUM.MODEL_DRAG_START, startDrag)
  eventBus?.off(MITT_ON_KEY_ENUM.MODEL_DRAG_CANCEL, cancelDrag)
  eventBus?.off(MITT_ON_KEY_ENUM.TEMPLATE_DRAG_START, startTemplateDrag)
  eventBus?.off(MITT_ON_KEY_ENUM.TEMPLATE_DRAG_CANCEL, cancelDrag)
  resetWidgetRuntimePorts()
  objectBehaviorRuntime?.dispose()
  objectBehaviorRuntime = null
  clearActiveSceneViewportHost(host)
  host?.dispose()
  host = null
  void widgetStore.loadSavedWidgets([], [])
  releaseOriginalScenePackages(sceneId)
})
defineExpose({ stopSceneDataPolling, restartSceneDataPolling, loadSceneChunk, unloadSceneChunk })
</script>
<template>
  <div
    ref="viewport"
    class="scene-edit-canvas-viewport"
    @mousedown.self="clearSelectionFromViewportBlank"
    @drop="drop"
    @dragover.prevent
    @pointerdown.capture="vegetationViewport.pointerDown"
    @pointermove.capture="vegetationViewport.pointerMove"
    @pointerup.capture="vegetationViewport.pointerUp"
    @pointercancel.capture="vegetationViewport.cancel"
    @pointerleave="vegetationViewport.cancel"
  >
    <div id="scene-render" ref="stage" class="scene-edit-canvas-stage" :style="stageStyle" :inert="!!props.renderMode && loading">
      <div v-show="!loadError" ref="renderSurface" class="scene-edit-render-surface" />
      <LayerDOM />
      <div v-if="props.renderMode && !loading && runtimeMessage && !loadError" class="scene-edit-render-status">{{ runtimeMessage }}</div>
      <div v-if="props.renderMode && runtimeWarnings.length && !loadError" class="scene-edit-render-warning" role="status">
        <div v-for="message in runtimeWarnings" :key="message">{{ message }}</div>
      </div>
      <div v-if="loadError" class="scene-edit-render-error" role="alert">
        <strong>场景未能加载</strong>
        <p>{{ loadError }}</p>
        <button type="button" @click="reloadScene">重新加载</button>
      </div>
    </div>
    <!-- 在等比舞台外遮住整个视口，分栏和舞台缩放不会改变加载动画尺寸。 -->
    <Loading v-if="props.renderMode" cover :loading="loading" :percentage="buildProgress" loading-text="正在加载场景" />
  </div>
  <Loading v-if="!props.renderMode" :loading="loading" />
</template>
<style scoped>
.scene-edit-canvas-viewport { position: relative; width: 100%; height: 100%; overflow: hidden; background: var(--scene-edit-canvas-bg, #17191d); }
.scene-edit-canvas-stage { position: absolute; overflow: hidden; background: #1f2937; }
.scene-edit-render-surface { position: absolute; inset: 0; }
.scene-edit-render-status { position: absolute; z-index: 2; left: 50%; bottom: 24px; transform: translateX(-50%); padding: 8px 14px; color: #fff; background: rgb(0 0 0 / 68%); border-radius: 6px; pointer-events: none; }
.scene-edit-render-warning { position: absolute; z-index: 2; top: 12px; left: 50%; transform: translateX(-50%); max-width: 80%; padding: 8px 14px; color: #ffda8a; background: rgb(48 37 15 / 92%); border: 1px solid #806126; border-radius: 6px; pointer-events: none; }
.scene-edit-render-error { position: absolute; z-index: 3; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; color: #fff; background: rgb(20 28 31 / 92%); text-align: center; }
.scene-edit-render-error p { max-width: 520px; margin: 12px 20px 20px; color: #d5e3e2; }
.scene-edit-render-error button { padding: 8px 18px; color: #fff; background: #51a195; border: 0; border-radius: 4px; cursor: pointer; }
</style>
