import { expect, it, vi } from 'vitest'
import { DIM3D_TEMPLATE_TYPE, type Dim3dTemplatePageParams } from '@/servers/manual/dim3d/api/template'
import { loadDim3dTemplateGroups } from '../templateResource'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/request.ts', () => ({ default: request }))
vi.mock('@/servers/manual/dim3d/api/auth', () => ({ getDim3dHeaders: () => ({}) }))
vi.mock('@/servers/manual/dim3d/api/constants', () => ({
  DIM3D_API_PREFIX: '/api',
  DIM3D_PLATFORM_API_PREFIX: '/api',
}))

it('编辑器的文件型和快照模板分页只返回已上线的资源', async () => {
  request.mockImplementation((path: string, { params }: { params?: Dim3dTemplatePageParams }) => {
    if (path.startsWith('/api/system/dict/data/type/')) {
      return { data: [{ dictValue: 'park', dictLabel: '智慧园区' }] }
    }
    if (path !== '/api/dim3d/template/page' && path !== '/api/dim3d/scene/template/page') {
      throw new Error(`意外的模板请求：${path}`)
    }

    const source = path.includes('/scene/') ? '快照' : '文件'
    const isIndustry = params?.templateType === DIM3D_TEMPLATE_TYPE.INDUSTRY
    // 每类放入一条下线记录和跨页的上线记录，模拟服务端先按状态筛选，再计算总数和当前页。
    const rows = isIndustry ? Array.from({ length: 102 }, (_, index) => ({
      id: String((source === '快照' ? 2000 : 1000) + index),
      templateSceneId: String((source === '快照' ? 4000 : 3000) + index),
      templateName: index === 0 ? `${source}下线模板` : `${source}上线模板${index}`,
      category: 'park',
      saveScope: 'all',
      sceneType: 'gis',
      status: index === 0 ? 'OFFLINE' : 'ONLINE',
    })) : []
    const visibleRows = params?.status ? rows.filter((row) => row.status === params.status) : rows
    const size = params?.pageSize ?? 100
    const offset = ((params?.pageNum ?? 1) - 1) * size
    return { data: { total: visibleRows.length, list: visibleRows.slice(offset, offset + size) } }
  })

  const groups = await loadDim3dTemplateGroups()
  expect(groups.map(({ name }) => name)).toEqual(['智慧园区'])
  const templates = groups.flatMap(({ children }) => children)
  const names = templates.map(({ name }) => name)
  expect(names).not.toContain('文件下线模板')
  expect(names).not.toContain('快照下线模板')
  expect(names).toHaveLength(202)
  expect(names).toEqual(expect.arrayContaining(['文件上线模板101', '快照上线模板101']))
  // 拖拽载荷保留快照目录编号，历史文件型记录继续使用原场景编号。
  expect(templates.find(({ name }) => name === '快照上线模板101')).toMatchObject({
    snapshotTemplateId: '2101',
    templateSceneId: '4101',
  })
  expect(templates.find(({ name }) => name === '文件上线模板101')).not.toHaveProperty('snapshotTemplateId')
})
