import { getDim3dOssFileById } from '@/servers/manual/dim3d/api/oss'
import {
  getDim3dModelInfo,
  pageDim3dModel,
  type Dim3dResourceBelong,
  type Dim3dModelPageVo,
} from '@/servers/manual/dim3d/api/model'
import {
  getDim3dDirectoryModelFileAccess,
  getDim3dModelFileAccess,
  getDim3dModelUploadSourceLabel,
  type Dim3dModelFileAccess,
  type Dim3dModelUploadSource,
} from '@/servers/manual/dim3d/api/resource'
import {
  createDim3dModelCategoryLabelMap,
  getDim3dModelCategoryDictionary,
  getDim3dModelCategoryLabel,
} from '@/servers/manual/dim3d/api/dictionary'
import { DRAG_MODEL_ENUM, MODEL_ENUM } from '@/enums'
import type { FileModel } from '@/types/threeScene'
import { getFileExtension } from '@/utils/utils'

/**
 * 资源面板折叠分组的通用结构。
 * 合并系统几何体与阶段三文件模型时保留子项的联合类型，避免用 `any` 丢失后续拖拽数据的类型约束。
 */
interface ResourceGroup<T> {
  name: string
  key: string
  children: T[]
}

/** 分组保留唯一目录编号，同一文件被多条目录引用时仍能独立渲染卡片。 */
export type ModelResourceGroup = ResourceGroup<ResolvedModelResource>

/** 解析后的阶段三模型，保留后端编号用于稳定 Vue key 和调试追踪。 */
export type ResolvedModelResource = FileModel & {
  /** 兼容资源面板现有卡片 key，使用模型记录编号而不是随机值。 */
  id: string
  resourceId: string
  /** 图形标记使用服务端来源枚举，历史数据缺失时保留为空。 */
  uploadSource: Dim3dModelUploadSource | null
  /** 完整来源用于悬停与辅助阅读，场景持久化继续使用稳定的文件资源编号。 */
  uploadSourceLabel: string
}

const normalizeText = (value: unknown) => String(value ?? '').trim()

/**
 * 系统资源和我的资源面板会分别调用分组加载函数；模块级 Promise 保证分类字典只请求一次。
 * 请求失败时清空缓存，后续重新进入面板仍可重试，不会永久记住一次性的网络错误。
 */
let modelCategoryLabelMapPromise: Promise<Map<string, string>> | undefined
const loadModelCategoryLabelMap = async () => {
  if (!modelCategoryLabelMapPromise) {
    modelCategoryLabelMapPromise = getDim3dModelCategoryDictionary()
      .then((response) =>
        createDim3dModelCategoryLabelMap(
          Array.isArray(response?.data) ? response.data : [],
        ),
      )
      .catch((error) => {
        modelCategoryLabelMapPromise = undefined
        throw error
      })
  }
  return modelCategoryLabelMapPromise
}

/**
 * 分页缺少文件身份时才补查同一目录详情。相同文件在本次面板加载内共用授权请求，
 * 下次加载重新查询，避免沿用上次替换前的修订和访问方式。
 */
const resolveModelFile = async (
  model: Dim3dModelPageVo,
  cache: Map<string, Promise<Dim3dModelFileAccess>>,
) => {
  let directory = model
  if (directory.resourceId == null && !normalizeText(directory.modelFileId)) {
    const modelId = normalizeText(model.id)
    if (!modelId) return null
    const detail = await getDim3dModelInfo(modelId, { suppressNotFoundNotification: true })
    if (detail?.code !== 200 || !detail.data || normalizeText(detail.data.id) !== modelId) return null
    directory = detail.data
  }
  const file = await getDim3dDirectoryModelFileAccess(directory, (id) => {
    let access = cache.get(id)
    if (!access) {
      access = getDim3dModelFileAccess(id)
      cache.set(id, access)
    }
    return access
  })
  // 只接受已有两种来源，兼容旧接口返回空值或其他历史来源。
  const declaredSource = file.uploadSource ?? directory.uploadSource ?? model.uploadSource
  const uploadSource = declaredSource === 'WEB' || declaredSource === 'UNITY_EDITOR' ? declaredSource : null
  return { file, uploadSource }
}

/** 按 ossId 查询模型封面，失败时返回空串并由卡片使用默认图。 */
const resolveCoverUrl = async (coverImageId: unknown) => {
  const id = normalizeText(coverImageId)
  if (!id) return ''
  const response = await getDim3dOssFileById(id, { suppressNotFoundNotification: true })
  const file = response?.data?.find((item) => normalizeText(item.ossId) === id)
  return normalizeText(file?.url)
}

const toModelItem = async (
  model: Dim3dModelPageVo,
  coverCache: Map<string, Promise<string>>,
  fileCache: Map<string, Promise<Dim3dModelFileAccess>>,
): Promise<ResolvedModelResource | null> => {
  const resourceId = normalizeText(model.id)
  const modelFile = await resolveModelFile(model, fileCache)
  // 编号或地址任一缺失都不渲染卡片，防止拖入后生成无法冻结资源身份的场景或植被规则。
  if (!resourceId || !modelFile) return null

  const { file, uploadSource } = modelFile
  const managed = file.accessMode === 'MANAGED'
  const filePath = managed ? `unity-resource://${file.id}` : file.url
  const extension = managed ? '' : getFileExtension(filePath).toLowerCase() as MODEL_ENUM
  // 受管模型统一走播放器的资源描述协议，具体导入器由已校验的内容格式选择。
  const fileType = managed ? MODEL_ENUM.UNITY_MODEL
    : extension && extension !== MODEL_ENUM.UNITY_MODEL && Object.values(MODEL_ENUM).includes(extension) ? extension : MODEL_ENUM.GLB
  const coverId = normalizeText(model.coverImageId)
  let coverPromise = coverCache.get(coverId)
  if (!coverPromise) {
    coverPromise = resolveCoverUrl(coverId)
    coverCache.set(coverId, coverPromise)
  }
  const coverUrl = await coverPromise.catch(() => '')
  return {
    id: resourceId,
    name: normalizeText(model.modelName) || '未命名模型',
    modelType: DRAG_MODEL_ENUM.CustomModel,
    icon: coverUrl,
    filePath,
    fileType,
    resourceId,
    uploadSource,
    uploadSourceLabel: getDim3dModelUploadSourceLabel(uploadSource),
    // 草稿持久化受管资源编号，由播放器读取当前修订。发布时后端独立冻结修订。
    resourceAsset: { id: file.id, url: filePath, ...(managed ? {} : { version: file.id }) },
  }
}

/** 限制同时进行的详情、资源和封面请求数量，避免大分页把浏览器连接池和内存一次性占满。 */
const resolveRowsWithConcurrency = async (rows: Dim3dModelPageVo[], limit = 8) => {
  const result: Array<ResolvedModelResource | null> = Array(rows.length).fill(null)
  let cursor = 0
  const coverCache = new Map<string, Promise<string>>()
  const fileCache = new Map<string, Promise<Dim3dModelFileAccess>>()
  const worker = async () => {
    while (cursor < rows.length) {
      const index = cursor++
      try {
        result[index] = await toModelItem(rows[index], coverCache, fileCache)
      } catch {
        // 单个模型详情、资源或封面失败时跳过该卡片，其他分类仍继续显示。
        result[index] = null
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, rows.length) }, worker))
  return result
}

/**
 * 通过新 `/dim3d/model/page` 接口加载模型并按后端分类分组。
 * 请求适配器内部会注入阶段三 Authorization 和 ClientId，不再调用旧项目资源服务接口。
 */
const MODEL_PAGE_SIZE = 200

/** 按稳定编号顺序逐页读取。初页总数限定请求次数，目录变动产生的重复记录按编号合并。 */
async function loadModelRows(resourceBelong: Dim3dResourceBelong) {
  const params = { resourceBelong, status: 'ONLINE' as const, pageSize: MODEL_PAGE_SIZE, orderByColumn: 'id', isAsc: 'asc' }
  const first = await pageDim3dModel({ ...params, pageNum: 1 })
  const rows = new Map<string, Dim3dModelPageVo>()
  const collect = (page: Dim3dModelPageVo[]) => {
    for (const row of page) {
      const id = normalizeText(row.id)
      if (id && !rows.has(id)) rows.set(id, row)
    }
  }
  collect(first.rows ?? [])
  const pages = Math.ceil((first.total ?? first.rows?.length ?? 0) / MODEL_PAGE_SIZE)
  for (let pageNum = 2; pageNum <= pages; pageNum++) {
    const page = await pageDim3dModel({ ...params, pageNum })
    if (!page.rows?.length) break
    collect(page.rows)
  }
  return [...rows.values()]
}

export async function loadDim3dModelGroups(
  resourceBelong: Dim3dResourceBelong,
): Promise<ModelResourceGroup[]> {
  const [rows, categoryLabels] = await Promise.all([
    loadModelRows(resourceBelong),
    // 字典失败不阻断模型资源加载；没有中文映射时按已有 categoryName 或“未分类”降级。
    loadModelCategoryLabelMap().catch(() => new Map<string, string>()),
  ])
  const rowById = new Map(rows.map((row) => [normalizeText(row.id), row]))
  const resolved = (await resolveRowsWithConcurrency(rows)).filter(
    (item): item is ResolvedModelResource => Boolean(item),
  )
  const groups = new Map<string, ModelResourceGroup>()

  for (const item of resolved) {
    const source = rowById.get(item.resourceId)
    const category =
      getDim3dModelCategoryLabel(categoryLabels, source?.category, source?.categoryName) || '未分类'
    // 分类编码大小写差异不应生成两个折叠项，折叠标题始终使用字典中文名称。
    const key = `dim3d-model-${category.toLowerCase()}`
    let group = groups.get(key)
    if (!group) {
      group = { name: category, key, children: [] }
      groups.set(key, group)
    }
    group.children.push(item)
  }

  return [...groups.values()]
}

/**
 * 将动态模型分组并入既有内置分组，同名分类只保留一个折叠项。
 * 返回值保留内置子项与文件模型的联合类型，调用方可按各自拖拽上下文完成安全收窄。
 */
export function mergeModelResourceGroups<T>(
  base: ResourceGroup<T>[],
  dynamic: ModelResourceGroup[],
): ResourceGroup<T | ResolvedModelResource>[] {
  const merged: ResourceGroup<T | ResolvedModelResource>[] = base.map((group) => ({
    ...group,
    children: [...group.children],
  }))
  const byName = new Map(merged.map((group) => [group.name.trim().toLowerCase(), group]))
  for (const group of dynamic) {
    const normalizedName = group.name.trim().toLowerCase()
    const target = byName.get(normalizedName)
    if (target) target.children.push(...group.children)
    else {
      const copy = { ...group, children: [...group.children] }
      merged.push(copy)
      byName.set(normalizedName, copy)
    }
  }
  return merged
}
