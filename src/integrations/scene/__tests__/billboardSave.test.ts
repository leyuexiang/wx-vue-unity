import { expect, it } from 'vitest'
import { createDefaultBillboardConfig, createSceneDefinition, createCommandBus, createSceneStore, type SceneObject } from '@/scene-platform'
import { createUpdateBillboardCommand } from '@/scene-platform/commands/updateBillboardCommand'
import { getBuiltinSceneResourceUrl } from '../editorBuiltinResourceRegistry'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { preserveUneditedThreeDDomain } from '../twoDPackagePreservation'

it('在现有场景保存看板换图、清除、共享依赖和合并撤销', () => {
  const logo = getBuiltinSceneResourceUrl('billboard-logo')!
  const oldImage = { type: 'image' as const, align: 'left' as const, imageResourceKey: 'old', imageSrc: 'https://example.com/old.png' }
  const object: SceneObject = {
    id: 'panel', name: '看板', type: 'image', visible: true, locked: false, order: 0,
    asset: { id: 'builtin:billboard-logo', url: logo, kind: 'image' },
    transform: { kind: 'local', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    billboard: createDefaultBillboardConfig(logo),
  }
  object.billboard!.content.blocks.push(oldImage)
  const scene = createSceneDefinition({
    id: 'billboard-save', name: '看板保存', type: 'local3d', objects: [
      object,
      { ...object, id: 'other', order: 1, billboard: { ...object.billboard!, content: { blocks: [oldImage] } } },
    ],
    coordinateSystem: { kind: 'local', unit: 'meter', upAxis: 'Y', gridEnabled: true },
  })
  const store = createSceneStore(scene)
  const commands = createCommandBus(store)
  const original = serializeSceneDefinitionToFourPackages(scene)
  const next = structuredClone(store.getObject('panel')!.billboard!)
  next.content.blocks[1]!.imageSrc = ''
  next.content.blocks[3]!.imageResourceKey = 'new'
  next.content.blocks[3]!.imageSrc = 'https://example.com/new.png'
  const session = Symbol('编辑会话')
  commands.execute(createUpdateBillboardCommand('panel', next, session))
  commands.execute(createUpdateBillboardCommand('panel', { ...next, appearance: { ...next.appearance, width: 180 } }, session))
  const saved = preserveUneditedThreeDDomain(scene.id, serializeSceneDefinitionToFourPackages(store.getScene()),
    undefined, undefined, undefined, store.captureSaveEdits(), original)
  const panel = JSON.parse(saved.threeDJson).components.find((item: { instanceId: string }) => item.instanceId === 'panel')
  expect(panel.resourceRefKeys).toEqual(['new'])
  expect(panel.contentJson.billboard.appearance.width).toBe(180)
  expect(panel.contentJson.billboard.content.blocks[1].imageSrc).toBeNull()
  expect(panel.contentJson.billboard.content.blocks[3]).toMatchObject({ imageResourceKey: 'new', imageSrc: '' })
  const images = JSON.parse(saved.dependenciesJson).resources
  expect(images.find((item: { resourceKey: string }) => item.resourceKey === 'old').owners.map((owner: { instanceId: string }) => owner.instanceId))
    .toEqual(['other'])
  expect(images.find((item: { resourceKey: string }) => item.resourceKey === 'new').owners.map((owner: { instanceId: string }) => owner.instanceId))
    .toEqual(['panel'])
  const reopened = assembleSceneDefinitionFromRuntimeFragments({
    manifest: { fragmentType: 'manifest', fragmentKey: scene.id, contentJson: JSON.stringify(saved) },
    options: { sceneId: scene.id, resolvedAssetUrls: { new: '/resources/current.png' } },
  }).objects.find(item => item.id === 'panel')?.billboard
  expect(reopened?.content.blocks[1]?.imageSrc).toBe('')
  expect(reopened?.content.blocks[3]?.imageSrc).toBe('/resources/current.png')
  commands.undo()
  expect(store.getObject('panel')?.billboard).toEqual(scene.objects[0]?.billboard)
})
