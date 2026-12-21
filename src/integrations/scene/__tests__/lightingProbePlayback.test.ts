import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { it, expect, vi } from 'vitest'
import { assembleSceneDefinitionFromRuntimeFragments } from '../sceneRuntimeFragmentAssembler'
import { serializeSceneDefinitionToFourPackages } from '../sceneFourPackage'
import { projectSceneForUnity } from '@/unity-runtime/runtime/projectSceneForUnity'
import { JsonRpcUnityCloudRuntime } from '@/unity-runtime/runtime/JsonRpcUnityCloudRuntime'
import type { UnityTransport } from '@/unity-runtime/connection/UnityTransport'
import type { UnityRequestEnvelope, UnitySceneSnapshotDto } from '@/unity-runtime/protocol/types'

/** 输入由三维服务的隔离数据库测试导出。输出为网页发送的完整业务载荷，供独立网页播放器回读。 */
const root = process.env.LIGHTING_PROBE_SCENARIOS
// 第二份模板保留首次固定的模型，单独验证其光照和场景身份。
const groups = ['b', 'c', 'd', 'e', ...(process.env.LIGHTING_PROBE_SHARED === '1' ? ['second'] : [])]
it.skipIf(!root).each(groups)('投影后端停发后第 3 修订及其副本 %s', async group => {
  const directory = resolve(root!, group)
  expect(directory.replaceAll('\\', '/')).toMatch(/^D:\/UnityProject\/jtyf-dts-webgpu\/artifacts\/Builds\/latest\/acceptance\//i)
  const sample = JSON.parse(readFileSync(join(directory, 'scenario.json'), 'utf8'))
  const required = sample.receipt.platformManifests.WebGL.requiredCapabilities
  const snapshots: Record<string, UnitySceneSnapshotDto> = {}
  let name = ''
  const request = vi.fn(async (method: string, envelope: UnityRequestEnvelope<UnitySceneSnapshotDto>) => {
    if (method.endsWith('loadDraft')) snapshots[name] = structuredClone(envelope.payload)
    const payload = method.endsWith('initialize')
      ? { protocolVersion: 1, platform: 'WebGL', capabilities: { sceneTypes: ['local3d'], features: {},
        lighting: { pluginVersion: 1, lightmapsModes: ['NonDirectional'], supportedCapabilities: required,
          supportedProfiles: [{ local: true, lightmapsMode: 'NonDirectional', requiredCapabilities: required, geoHeadingDegrees: [] }] } } }
      : {}
    return { protocolVersion: 1, requestId: envelope.requestId, success: true, payload }
  })
  const runtime = new JsonRpcUnityCloudRuntime({
    connect: vi.fn(), disconnect: vi.fn(), notify: vi.fn(), subscribe: () => () => {}, request,
  } as unknown as UnityTransport)
  await runtime.connect()
  try {
    for (const kind of ['first', 'original', 'copy']) {
      const row = kind === 'first' ? sample.first : sample[kind].scene
      const sceneId = row.sceneId
      const revisionNo = row.currentRevision.revisionNo
      const restore = (input: unknown) => assembleSceneDefinitionFromRuntimeFragments({
        manifest: { fragmentType: 'manifest', fragmentKey: sceneId, contentJson: JSON.stringify(input) }, options: { sceneId },
      })
      const first = restore(row.currentRevision)
      const scene = restore(serializeSceneDefinitionToFourPackages(restore(serializeSceneDefinitionToFourPackages(first))))
      expect(scene.objects[0]?.placementKey).toBe('placement-trial')
      expect(() => projectSceneForUnity(scene, true, true, { platform: 'StandaloneWindows64', revisionNo })).toThrow('网页')
      for (const path of ['draft', 'preview', 'initial']) {
        name = kind + '-' + path
        const input = projectSceneForUnity(scene, true, true, { platform: 'WebGL', revisionNo, preview: path !== 'draft' })
        await runtime.loadScene(input, path === 'initial' ? { publicationStreaming: true } : undefined)
        const wire = snapshots[name]!
        expect(wire.lightingTemplate).toMatchObject({
          platform: 'WebGL', requiredCapabilities: required, templateSceneId: sample.receipt.templateSceneId,
        })
        expect(wire.objects[0]!.transform.position).toEqual(kind === 'copy' ? [1, 0, 0] : [0, 0, 0])
        expect(wire.resources).toHaveLength(2)
        for (const pin of sample.original.catalog) expect(wire.resources).toContainEqual(expect.objectContaining({
          assetId: pin.resourceId, revision: pin.revision, contentHash: pin.contentHash, manifestSha256: pin.manifestSha256,
        }))
      }
    }
    if (process.env.LIGHTING_PROBE_EXPORT === '1') {
      writeFileSync(join(directory, 'playback.json'), JSON.stringify(snapshots, null, 2), { encoding: 'utf8', flag: 'wx' })
    }
  } finally { await runtime.disconnect() }
})
