import { afterEach, expect, it, vi } from 'vitest'
import { canReplaceModelFileFromWeb, getDim3dModelFileAccess } from '../resource'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/request.ts', () => ({ default: request }))
vi.mock('../auth', () => ({ getDim3dHeaders: () => ({}) }))
vi.mock('../constants', () => ({
  DIM3D_ADMIN_API: true,
  DIM3D_AMM_PREFIX: 'https://legacy.invalid/amm/',
  DIM3D_API_PREFIX: '/admin-api',
  DIM3D_PLATFORM_API_PREFIX: '/api',
}))
afterEach(() => request.mockReset())

it('受管模型保留完整字符串编号，不使用旧对象存储路径', async () => {
  const id = '2122892047650189313'
  request.mockResolvedValue({ code: 200, data: { id, accessMode: 'MANAGED', resourceRelativePath: 'private/model.glb' } })
  expect(await getDim3dModelFileAccess(id)).toEqual({ id, accessMode: 'MANAGED' })
  expect(request.mock.calls[0]?.[0]).toBe(`/api/dim3d/model/file-access/${id}`)
  expect(request.mock.calls[0]?.[1].skipPlatformPath).toBeFalsy()
})

/** 受管访问的来源与内容格式分别透传，原生包和交换格式均使用同一授权入口。 */
it.each([
  ['UNITY_EDITOR', 'unity.assetbundle.v1'],
  ['WEB', 'model.gltf.v1'],
  ['WEB', 'model.glb.v1'],
] as const)('保留文件授权返回的来源 %s 和内容格式 %s', async (uploadSource, contentFormat) => {
  const id = '2122892047650189313'
  const revision = '9007199254740993'
  request.mockResolvedValue({ code: 200, data: { id, accessMode: 'MANAGED', uploadSource, contentFormat, revision } })

  expect(await getDim3dModelFileAccess(id)).toEqual({ id, accessMode: 'MANAGED', uploadSource, contentFormat, revision })
})

it('只有服务端明确返回历史访问方式才拼接可信相对路径', async () => {
  request.mockResolvedValue({ code: 200, data: { id: '12', accessMode: 'LEGACY', resourceRelativePath: 'models/tree.glb' } })
  expect(await getDim3dModelFileAccess('12')).toEqual({
    id: '12', accessMode: 'LEGACY', url: 'https://legacy.invalid/amm/models/tree.glb',
  })
})

/** 新旧服务并行期间，目录已上线的模型仍可通过旧版受管发布记录加载。 */
it.each(['model.glb.v1', 'model.gltf.v1', 'unity.assetbundle.v1'])(
  '文件访问接口返回 405 时，用同编号的当前 %s 发布确认受管访问方式', async (contentFormat) => {
  const id = '2122892047650189313'
  request.mockRejectedValueOnce({ code: 405 })
  request.mockResolvedValueOnce({ code: 200, data: { resourceId: id, contentFormat, currentRevision: '4' } })

  expect(await getDim3dModelFileAccess(id)).toEqual({ id, accessMode: 'MANAGED', contentFormat, revision: '4' })
  expect(request).toHaveBeenNthCalledWith(2, `/admin-api/dim3d/resources/${id}/current`, expect.anything())
})

/** 旧接口也必须证明资源身份和模型格式，无法确认时不得尝试对象存储地址。 */
it('405 兼容路径遇到无效发布时拒绝加载', async () => {
  request.mockResolvedValueOnce({ code: 405 })
  request.mockResolvedValueOnce({ code: 200, data: { resourceId: '12', contentFormat: 'image.png.v1' } })

  await expect(getDim3dModelFileAccess('12')).rejects.toThrow('访问方式无效')
  expect(request).toHaveBeenCalledTimes(2)
})

it('权限、网络错误和不匹配资源均拒绝降级到旧存储', async () => {
  request.mockRejectedValueOnce(Object.assign(new Error('权限不足'), { status: 403 }))
  await expect(getDim3dModelFileAccess('12')).rejects.toThrow('权限不足')
  request.mockResolvedValueOnce({ code: 200, data: { id: '13', accessMode: 'MANAGED' } })
  await expect(getDim3dModelFileAccess('12')).rejects.toThrow('访问方式无效')
  request.mockResolvedValueOnce({ code: 404, msg: '文件不可见' })
  await expect(getDim3dModelFileAccess('12')).rejects.toThrow('文件不可见')
  expect(request).toHaveBeenCalledTimes(3)
})

/** 历史来源缺失时按明确格式保护原生包，网页交换格式和无元数据的旧文件继续可编辑。 */
it('只在网页替换受支持的文件', () => {
  expect(canReplaceModelFileFromWeb({ uploadSource: 'UNITY_EDITOR' })).toBe(false)
  expect(canReplaceModelFileFromWeb({ contentFormat: 'unity.assetbundle.v1' })).toBe(false)
  expect(canReplaceModelFileFromWeb({ uploadSource: 'WEB', contentFormat: 'model.glb.v1' })).toBe(true)
  expect(canReplaceModelFileFromWeb({ contentFormat: 'model.gltf.v1' })).toBe(true)
  expect(canReplaceModelFileFromWeb({})).toBe(true)
})
