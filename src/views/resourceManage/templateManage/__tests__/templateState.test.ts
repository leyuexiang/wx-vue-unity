import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DIM3D_TEMPLATE_TYPE } from '@/servers/manual/dim3d/api/template'
import {
  assertCreatedTemplateScene,
  createLightingGeoFields,
  canCreateLightingGis,
  createTemplateListRequestParams,
  getTemplateSnapshotLabel,
  getLightingCreationVersion,
  getLightingTemplateLabel,
  prepareTemplateSceneCreationAttempt,
  resolveTemplateSnapshotMetadata,
} from '../templateState'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/request.ts', () => ({ default: request }))
vi.mock('@/servers/manual/dim3d/api/auth', () => ({ getDim3dHeaders: () => ({}) }))
vi.mock('@/servers/manual/dim3d/api/constants', () => ({ DIM3D_PLATFORM_API_PREFIX: '/api' }))

beforeEach(() => request.mockReset())

/** 管理端的全部状态包含下线记录，选择已下线时继续在合并目录中过滤。 */
it.each([['all', undefined], ['OFFLINE', 'OFFLINE']] as const)(
  '管理端保留 %s 状态查询',
  (status, expected) => {
    expect(createTemplateListRequestParams({
      status, search: '', category: '', templateType: DIM3D_TEMPLATE_TYPE.INDUSTRY,
      pageNum: 1, pageSize: 10,
    })).toMatchObject({ includeSnapshots: true, status: expected })
  },
)

describe('模板卡片及创建弹窗的快照资料', () => {
  it('合并分页缺字段时用模板业务编号补查，并校验返回的快照编号', async () => {
    // 保存范围和来源类型曾被合并列表省略；详情查询不能把快照场景编号当作目录编号。
    const row = { id: '8101', templateSceneId: '8201' }
    request.mockResolvedValueOnce({ data: { templateSceneId: '8201', saveScope: 'TWOD', sceneType: 'gis' } })

    const metadata = await resolveTemplateSnapshotMetadata(row)
    expect(request).toHaveBeenCalledWith('/api/dim3d/scene/template/info/8101', expect.anything())
    expect(metadata).toEqual({ saveScope: 'twoD', sceneType: 'gis' })
    expect(getTemplateSnapshotLabel(metadata)).toBe('2D')

    request.mockResolvedValueOnce({ data: { templateSceneId: '8202', saveScope: 'threeD', sceneType: 'local3d' } })
    const mismatched = await resolveTemplateSnapshotMetadata(row)
    expect(getTemplateSnapshotLabel(mismatched)).toBe('')
  })

  it('保持分页已有的三维范围并补齐来源场景类型', async () => {
    const row = { id: '8102', templateSceneId: '8202', saveScope: 'threeD' as const }
    request.mockResolvedValueOnce({ data: { templateSceneId: '8202', sourceSceneType: ' GIS ' } })

    const metadata = await resolveTemplateSnapshotMetadata(row)
    expect(getTemplateSnapshotLabel(metadata)).toBe('3D · GIS场景')
  })

  it('内容齐全的快照直接生成标签，文件型模板无需读取快照详情', async () => {
    const mixed = await resolveTemplateSnapshotMetadata({
      id: '8103', templateSceneId: '8203', saveScope: 'all', sceneType: 'local3d',
    })
    const file = await resolveTemplateSnapshotMetadata({ id: '8104' })
    expect(getTemplateSnapshotLabel(mixed)).toBe('2D+3D · 非GIS场景')
    expect(getTemplateSnapshotLabel(file)).toBe('')
    expect(request).not.toHaveBeenCalled()
  })
})

describe('从模板创建场景的请求和回执', () => {
  const payload = {
    templateSceneId: '8201', name: '模板实例', targetSceneType: 'local3d' as const, sceneDesc: '展厅',
  }

  it.each([
    { extra: [], label: '基础颜色图' },
    { extra: ['light-probes'], label: '光照探针' },
    { extra: ['reflection-probes'], label: '烘焙反射探针' },
    { extra: ['light-probes', 'reflection-probes'], label: '光照探针 + 烘焙反射探针' },
  ])('目录和创建弹窗展示网页完整光照组合 $label', ({ extra, label }) => {
    const row = { templateType: DIM3D_TEMPLATE_TYPE.LIGHTING, sourceType: 'ART_BAKED' as const, status: 'ONLINE' as const,
      templateSceneId: '8201', publishedVersionNo: 1, lightingPlatforms: ['WebGL' as const],
      lightingProfile: { lightmapsMode: 'NonDirectional' as const, requiredCapabilities: ['baked-color', ...extra],
        local: true, geoHeadingDegrees: [] } }
    expect(getLightingTemplateLabel(row)).toBe(`仅网页 · ${label}`)
    expect(getLightingCreationVersion(row)).toBe(1)
    expect(getLightingTemplateLabel({ ...row, lightingPlatforms: ['StandaloneWindows64'] })).toBe(`仅桌面 · ${label}`)
    expect(getLightingTemplateLabel({ ...row, lightingPlatforms: ['WebGL', 'StandaloneWindows64'] })).toBe(`网页和桌面 · ${label}`)
    expect(getLightingCreationVersion({ ...row, lightingPlatforms: [] })).toBeUndefined()
    expect(getLightingCreationVersion({ ...row, lightingPlatforms: ['WebGL', 'WebGL'] })).toBeUndefined()
    const withdrawn = { ...row, lightingProfile: { ...row.lightingProfile, local: false } }
    expect(getLightingTemplateLabel(withdrawn)).toBe(`仅网页 · ${label} · 暂停创建`)
    expect(getLightingCreationVersion(withdrawn)).toBeUndefined()
  })

  it('仅使用已发布美术版本并校验版本化回执的初始修订与编号类型', () => {
    const row = { templateType: DIM3D_TEMPLATE_TYPE.LIGHTING, sourceType: 'ART_BAKED', status: 'ONLINE',
      templateSceneId: '8201', currentVersionNo: 4, publishedVersionNo: 3 } as const
    expect(getLightingCreationVersion(row)).toBe(3)
    expect(canCreateLightingGis(row)).toBe(false)
    expect(canCreateLightingGis({ ...row, lightingGisVerified: true })).toBe(false)
    // 工作台基础光照只有普通场景能力，空朝向列表不能阻止使用已发布版本创建。
    const localOnly = { ...row, lightingProfile: { lightmapsMode: 'NonDirectional' as const,
      requiredCapabilities: ['baked-color'], local: true, geoHeadingDegrees: [] },
      lightingGisVerified: false, lightingGeoHeadingDegrees: [] }
    expect(getLightingCreationVersion(localOnly)).toBe(3)
    expect(canCreateLightingGis(localOnly)).toBe(false)
    expect(canCreateLightingGis({ ...localOnly, lightingGisVerified: true, lightingGeoHeadingDegrees: [0] })).toBe(false)
    const lightingProfile = { lightmapsMode: 'NonDirectional' as const, requiredCapabilities: ['baked-color', 'light-probes'],
      local: true, geoHeadingDegrees: [0] }
    const mapped = { ...row, lightingProfile, lightingGisVerified: true, lightingGeoHeadingDegrees: [0, 90] }
    expect(canCreateLightingGis(mapped)).toBe(true)
    expect(canCreateLightingGis(mapped, 90)).toBe(false)
    expect(canCreateLightingGis({ ...mapped, lightingProfile: { ...lightingProfile, geoHeadingDegrees: [0, 90] } }, 90)).toBe(true)
    expect(getLightingCreationVersion({ ...mapped, lightingProfile: { ...lightingProfile, local: false } })).toBeUndefined()
    expect(canCreateLightingGis({ ...row, lightingGisVerified: true, lightingGeoHeadingDegrees: [] })).toBe(false)
    expect(canCreateLightingGis({ ...row, lightingGisVerified: false, lightingGeoHeadingDegrees: [0, 90] })).toBe(false)
    expect(canCreateLightingGis({ ...row, lightingGisVerified: true, status: 'OFFLINE' })).toBe(false)
    expect(getLightingCreationVersion({ ...row, status: 'OFFLINE' })).toBeUndefined()
    expect(getLightingCreationVersion({ ...row, sourceType: 'BUSINESS_SCENE' })).toBeUndefined()
    const input = { ...payload, templateVersionNo: 3 }
    const receipt = { templateSceneId: '8201', templateVersionNo: 3, sceneId: '9101', sceneType: 'local3d',
      revisionId: '9301', revisionNo: 1, sceneKind: 'INSTANCE' } as const
    expect(() => assertCreatedTemplateScene(input, receipt)).not.toThrow()
    for (const change of [{ templateSceneId: undefined }, { templateSceneId: 8201 }, { templateVersionNo: 4 },
      { sceneKind: undefined }, { revisionId: '' }, { revisionNo: 2 }, { sceneId: 9101 }]) {
      expect(() => assertCreatedTemplateScene(input, { ...receipt, ...change })).toThrow()
    }
    const previous = prepareTemplateSceneCreationAttempt(input, undefined, () => 'first')
    expect(prepareTemplateSceneCreationAttempt({ ...input, templateVersionNo: 4 }, previous, () => 'new').requestId).toBe('new')
  })

  it('地图锚点采用绝对高程和烘焙朝向，校验经纬度，修改锚点后重新申请请求号', () => {
    const anchor = { longitude: 120, latitude: 30, height: -5 }
    const input = { ...payload, templateVersionNo: 3, targetSceneType: 'gis' as const, ...createLightingGeoFields(anchor) }
    expect(input.headingDegrees).toBe(0)
    const first = prepareTemplateSceneCreationAttempt(input, undefined, () => 'a')
    anchor.height = 8
    expect(input.geoAnchor.height).toBe(-5)
    expect(prepareTemplateSceneCreationAttempt({ ...input, ...createLightingGeoFields(anchor) }, first, () => 'b').requestId).toBe('b')
    expect(() => createLightingGeoFields({ ...anchor, latitude: 91 })).toThrow('纬度')
    expect(() => createLightingGeoFields({ ...anchor, longitude: -181 })).toThrow('经度')
    expect(() => createLightingGeoFields({ ...anchor, height: NaN })).toThrow('高程')
    expect(prepareTemplateSceneCreationAttempt({ ...input, headingDegrees: 90 }, first, () => 'c').requestId).toBe('c')
  })

  it('重试同一份请求时复用编号，忽略传输时省略的可选字段', () => {
    const createRequestId = vi.fn(() => 'create-1')
    const first = prepareTemplateSceneCreationAttempt(payload, undefined, createRequestId)
    const retry = prepareTemplateSceneCreationAttempt({ ...payload, sceneCategory: undefined }, first, createRequestId)
    expect(retry.requestId).toBe('create-1')
    expect(createRequestId).toHaveBeenCalledTimes(1)
  })

  it.each([
    { templateSceneId: '8202' },
    { name: '另一个实例' },
    { targetSceneType: 'gis' as const },
    { sceneDesc: '更新后的展厅' },
    { sceneCategory: '展馆' },
  ])('请求内容变更后生成新编号，变更为 %j', (change) => {
    const first = prepareTemplateSceneCreationAttempt(payload, undefined, () => 'create-1')
    const retry = prepareTemplateSceneCreationAttempt({ ...payload, ...change }, first, () => 'create-2')
    expect(retry.requestId).toBe('create-2')
  })

  it('兼容只有场景编号和类型的旧回执，以及数字形式的短编号', () => {
    expect(() => assertCreatedTemplateScene(payload, { sceneId: '9101', sceneType: 'local3d' })).not.toThrow()
    expect(() => assertCreatedTemplateScene(payload, {
      sceneId: 9101, templateSceneId: 8201, sceneKind: 'INSTANCE', sceneType: 'local3d',
    })).not.toThrow()
  })

  it('拒绝缺少场景编号、场景类型不符、模板编号不符或回执实际指向模板的情况', () => {
    const result = { sceneId: '9101', templateSceneId: '8201', sceneType: 'local3d' } as const
    expect(() => assertCreatedTemplateScene(payload, { ...result, sceneId: ' ' })).toThrow('接口未返回有效的新场景编号')
    expect(() => assertCreatedTemplateScene(payload, { ...result, sceneType: 'gis' })).toThrow('新场景类型')
    expect(() => assertCreatedTemplateScene(payload, { ...result, templateSceneId: '8202' })).toThrow('来源模板')
    // 模拟运行时返回偏离接口声明的数据，确认页面会拒绝模板种类的回执。
    const malformedResult = JSON.parse(JSON.stringify({ ...result, sceneKind: 'TEMPLATE' }))
    expect(() => assertCreatedTemplateScene(payload, malformedResult)).toThrow('可编辑的场景实例')
  })

  it.each(['8201', 8201])('旧回执未标明种类时仍拒绝与来源模板同号的实例 %j', (sceneId) => {
    expect(() => assertCreatedTemplateScene(payload, { sceneId, sceneType: 'local3d' })).toThrow('可编辑的场景实例')
  })

  it('拒绝能被隐式转换为有效编号的数组以及非正整数', () => {
    // 模拟接口返回类型不符的原始数据，两个编号都不能通过数组转字符串绕过校验。
    const result = { sceneId: '9101', sceneType: 'local3d' } as const
    for (const sceneId of [JSON.parse('[9101]'), 0, -1, 1.5]) {
      expect(() => assertCreatedTemplateScene(payload, { ...result, sceneId })).toThrow('接口未返回有效的新场景编号')
    }
    expect(() => assertCreatedTemplateScene(payload, { ...result, templateSceneId: JSON.parse('[8201]') }))
      .toThrow('来源模板')
  })

  it('按字符串精确校对长编号，并拒绝超过安全整数范围的数字回执', () => {
    const longIdPayload = { ...payload, templateSceneId: '9223372036854775806' }
    const result = { sceneId: '9223372036854775805', templateSceneId: '9223372036854775806', sceneType: 'local3d' } as const
    expect(() => assertCreatedTemplateScene(longIdPayload, result)).not.toThrow()
    expect(() => assertCreatedTemplateScene(longIdPayload, { ...result, templateSceneId: '9223372036854775807' }))
      .toThrow('来源模板')
    expect(() => assertCreatedTemplateScene(longIdPayload, { ...result, sceneId: Number.MAX_SAFE_INTEGER + 1 }))
      .toThrow('接口未返回有效的新场景编号')
  })
})
