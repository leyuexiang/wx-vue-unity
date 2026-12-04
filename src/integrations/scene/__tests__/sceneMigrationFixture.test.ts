import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { parseSceneJsonFile } from '../sceneJsonFile'
import { createScenePreviewRuntimeLoader } from '../scenePreviewRuntimeLoader'
import { filterSceneFourPackageDocumentsForTemplate } from '../templateFourPackageFilter'

// 大型原始业务文件保留在外部，隔离验收时用环境变量指向原件或资源替换副本。
const fixturePath = process.env.SCENE_MIGRATION_FIXTURE

it.runIf(Boolean(fixturePath))('仓储场景可导入并复用同一四包裁剪三种模板', () => {
  const { documents } = parseSceneJsonFile(readFileSync(fixturePath!, 'utf8'))
  expect(documents.twoD.components).toHaveLength(1282)
  expect(documents.threeD.streaming.chunks).toHaveLength(24)
  expect(documents.dependencies.dataBindings).toHaveLength(489)
  expect(documents.scene.publicRequests).toHaveLength(41)
  expect(documents.scene.metadata).not.toHaveProperty('dataBindingOverflow')

  const complete = filterSceneFourPackageDocumentsForTemplate(documents, 'all')
  const twoD = filterSceneFourPackageDocumentsForTemplate(documents, 'twoD')
  const threeD = filterSceneFourPackageDocumentsForTemplate(documents, 'threeD')
  expect(complete.twoD.components).toHaveLength(1282)
  expect(complete.threeD.streaming.chunks).toHaveLength(24)
  expect(complete.dependencies.dataBindings).toHaveLength(489)
  expect(twoD.twoD.components).toHaveLength(1282)
  expect(twoD.threeD.streaming.chunks).toEqual([])
  expect(twoD.dependencies.dataBindings).toHaveLength(488)
  expect(threeD.twoD.components).toEqual([])
  expect(threeD.threeD.streaming.chunks).toHaveLength(24)
  expect(threeD.dependencies.dataBindings).toHaveLength(1)
  expect(documents.threeD.streaming.chunks).toHaveLength(24)
})

it.runIf(Boolean(fixturePath))('仓储场景的首屏只批量恢复有效组件和常驻实例', async () => {
  const { payload, documents } = parseSceneJsonFile(readFileSync(fixturePath!, 'utf8'))
  const sceneId = '1'
  const publicationId = 'PUB-1'
  const fragment = (fragmentType: string, contentJson: string) => ({
    publicationId, fragmentType, fragmentKey: fragmentType, contentJson,
  })
  // 只替换业务网络和画布连接，保留真实三包组装、批次协调与旧分组的显隐判定。
  const getDependencies = vi.fn(async (_release: string, ids: readonly string[]) => ({
    code: 200,
    data: ids.map((instanceId) => fragment(`instance:${instanceId}`, JSON.stringify({ instanceId }))),
  }))
  const render = vi.fn()
  const loader = createScenePreviewRuntimeLoader({
    container: {} as HTMLElement,
    sceneId,
    fixedPublication: {
      sceneId, revisionNo: 1, ...payload,
      fragmentApi: {
        getSceneBasic: async () => ({ code: 200, data: fragment('sceneBasic', payload.sceneJson) }),
        getThreeD: async () => ({ code: 200, data: fragment('threeD', payload.threeDJson) }),
        getTwoD: async () => ({ code: 200, data: fragment('twoD', payload.twoDJson) }),
        getDependencies,
      },
      resources: { apiBaseUrl: 'https://example.invalid', publicationId, ticket: 'test', downloadOrigins: [], catalog: {} },
    },
    applyWidgetFragment: render,
  })
  try {
    await loader.load()
    const calls = getDependencies.mock.calls.map(([, ids]) => ids)
    const requested = new Set(calls.flat())
    const allModelIds = documents.threeD.objects.map(({ instanceId }) => instanceId)
    expect(calls.every((ids) => ids.length <= 128)).toBe(true)
    expect(requested.size).toBe(calls.flat().length)
    expect(allModelIds.every((id) => !requested.has(id))).toBe(true)
    expect(render).toHaveBeenCalledTimes(1)
    // 样本的旧分组与组件自身显隐共同决定实际挂载量。
    expect(render.mock.calls[0]?.[0].widgets).toHaveLength(162)
  } finally {
    loader.dispose()
  }
})
