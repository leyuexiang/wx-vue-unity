import { describe, expect, it } from 'vitest'
import type { SceneObject } from '@/scene-platform'
import {
  isEditorThreeDimensionalComponentObject,
  mapSceneObjectsToStructureContents,
  resolveEditorSceneObjectStructureCategory,
} from '../editorSceneObjectTree'

const createObject = (type: SceneObject['type']): SceneObject => ({
  id: 'point-1',
  name: '打点组件',
  type,
  visible: true,
  locked: false,
  order: 0,
  transform: {
    kind: 'local',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: 1,
  },
})

describe('结构树三维组件分类', () => {
  it('打点组件实例进入三维组件结构，而不是模型结构', () => {
    const point = {
      ...createObject('component'),
      component: {
        componentId: 'point',
        schemaVersion: 1 as const,
        coordinateMode: 'local' as const,
        resourceIds: [],
        properties: {},
      },
    }

    expect(isEditorThreeDimensionalComponentObject(point)).toBe(true)
    expect(resolveEditorSceneObjectStructureCategory(point)).toBe('three-dimensional-component')

    const [content] = mapSceneObjectsToStructureContents([point], new Map())
    expect(content?.userData?.sceneObjectStructureCategory).toBe('three-dimensional-component')
  })

  it('普通模型仍保留在模型结构', () => {
    const model = createObject('model')

    expect(isEditorThreeDimensionalComponentObject(model)).toBe(false)
    expect(resolveEditorSceneObjectStructureCategory(model)).toBe('model')
  })
})
