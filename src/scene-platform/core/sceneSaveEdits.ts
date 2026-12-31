/** 可在原四包上合并的编辑字段。选择和运行端投影不进入此范围。 */
export const sceneObjectSaveFields = ['name', 'visible', 'locked', 'layerId', 'order', 'billboard', 'component'] as const
export const sceneObjectSaveMetadataKeys = [
  'pickable', 'modelCollision', 'dataConfig', 'statusList', 'interactiveEvent', 'deviceId', 'deviceBinding',
] as const
export const sceneLayerSaveFields = ['name', 'visible', 'locked', 'order'] as const
export type SceneObjectSaveField = typeof sceneObjectSaveFields[number] | typeof sceneObjectSaveMetadataKeys[number]
export type SceneLayerSaveField = typeof sceneLayerSaveFields[number] | 'presence'
/** 相机视角可随一次保存单独采集，合并时仅接管基础配置中的相机字段。 */
export type SceneSaveDomain = 'settings' | 'gis' | 'camera' | 'cameraPaths' | 'vegetation' | 'streamingPolicy'

export interface SceneSaveEdits {
  readonly objects: ReadonlyMap<string, ReadonlySet<SceneObjectSaveField>>
  readonly layers: ReadonlyMap<string, ReadonlySet<SceneLayerSaveField>>
  readonly domains?: ReadonlySet<SceneSaveDomain>
  readonly effects?: ReadonlySet<string>
}
