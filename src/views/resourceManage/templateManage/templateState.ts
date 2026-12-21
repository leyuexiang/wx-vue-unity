import { readLightingGeoFrame, validLightingProfile, type LightingGeoAnchor, type LightingHeading } from '@/scene-core/model/lightingTemplate'
import type { Dim3dSceneFromTemplateBody, Dim3dSceneFromTemplateResult } from '@/servers/manual/dim3d/api/scene'
import {
  DIM3D_TEMPLATE_TYPE,
  getDim3dSceneTemplateInfo,
  readDim3dTemplateMetadata,
  type Dim3dTemplateMetadata,
  type Dim3dTemplatePageParams,
  type Dim3dTemplatePageVo,
  type Dim3dTemplateSaveScope,
  type Dim3dTemplateStatus,
  type Dim3dTemplateType,
} from '@/servers/manual/dim3d/api/template'
import { SCENE_CREATION_TYPE_OPTIONS } from '../../SceneManage/sceneType'

/** 模板页筛选状态拆分为草稿和已提交两层时共用的最小数据形态。 */
export interface TemplateListFilterState {
  search: string
  status: 'all' | Dim3dTemplateStatus
  category: string
  templateType: Dim3dTemplateType
}

/** 分页参数与筛选状态合并后的只读输入，便于页面和单元测试复用同一映射规则。 */
export interface TemplateListRequestState extends TemplateListFilterState {
  pageNum: number
  pageSize: number
}

/**
 * 将页面状态转换为模板分页接口参数。
 * “全部”只在用户界面存在，进入接口前必须折叠为 undefined，避免后端收到伪枚举导致结果异常。
 */
export function createTemplateListRequestParams(
  state: TemplateListRequestState,
): Dim3dTemplatePageParams {
  return {
    includeSnapshots: true,
    pageNum: state.pageNum,
    pageSize: state.pageSize,
    templateName: state.search.trim() || undefined,
    templateType: state.templateType,
    category: state.category.trim() || undefined,
    status: state.status === 'all' ? undefined : state.status,
  }
}

/**
 * 删除当前页最后一项时回退到上一页；其他情形保持当前页，防止删除操作无意义地重置筛选结果。
 */
export function getTemplatePageAfterDeletion(currentPage: number, currentItemCount: number) {
  return currentItemCount <= 1 && currentPage > 1 ? currentPage - 1 : currentPage
}

/**
 * 列表缺少主键时会生成本地渲染键。该函数用于拦截删除和上下线，避免把回退键误提交给后端。
 */
export function isTemplateBusinessId(id: unknown) {
  const normalizedId = String(id ?? '').trim()
  return Boolean(normalizedId) && !normalizedId.startsWith('template-missing-')
}

const TEMPLATE_SCOPE_LABELS: Readonly<Record<Dim3dTemplateSaveScope, string>> = {
  twoD: '2D',
  threeD: '3D',
  all: '2D+3D',
}

/** 卡片只在含三维内容时展示来源场景类型。纯二维模板的目标类型由创建人决定。 */
export function getTemplateSnapshotLabel({ saveScope, sceneType }: Dim3dTemplateMetadata) {
  if (!saveScope) return ''
  const scopeLabel = TEMPLATE_SCOPE_LABELS[saveScope]
  const typeLabel = saveScope !== 'twoD'
    ? SCENE_CREATION_TYPE_OPTIONS.find((option) => option.value === sceneType)?.label
    : undefined
  return typeLabel ? `${scopeLabel} · ${typeLabel}` : scopeLabel
}

/** 纯二维模板无须查询来源类型，含三维则必须从模板资料取得两项字段。 */
export function hasTemplateCreationMetadata({ saveScope, sceneType }: Dim3dTemplateMetadata) {
  return saveScope === 'twoD' || (saveScope !== undefined && sceneType !== undefined)
}

type TemplateSceneCreationPayload = Omit<Dim3dSceneFromTemplateBody, 'requestId'>

/** 缺失能力、旧服务或非布尔值都不能启用地理模式，按当前可创建的发布版判断。 */
export const canCreateLightingGis = (row: Dim3dTemplatePageVo, heading: LightingHeading = 0) =>
  row.lightingGisVerified === true && getLightingCreationVersion(row) !== undefined &&
  validLightingProfile(row.lightingProfile) && row.lightingProfile.geoHeadingDegrees.includes(heading) &&
  Array.isArray(row.lightingGeoHeadingDegrees) && row.lightingGeoHeadingDegrees.includes(heading)

/** 地理模式提交前把响应式表单复制为独立快照，使重试键与真实请求使用同一组数字。 */
export function createLightingGeoFields(anchor: LightingGeoAnchor, heading: LightingHeading = 0) {
  return readLightingGeoFrame(anchor, heading)
}

/** 旧目录没有平台或组合公告时不猜测支持范围。 */
function validLightingPlatforms(platforms: Dim3dTemplatePageVo['lightingPlatforms']) {
  return platforms === undefined || (Array.isArray(platforms) && platforms.length > 0 &&
    new Set(platforms).size === platforms.length &&
    platforms.every(value => value === 'WebGL' || value === 'StandaloneWindows64'))
}

function lightingPlatformLabel(platforms: Dim3dTemplatePageVo['lightingPlatforms']) {
  if (platforms === undefined) return ''
  if (!validLightingPlatforms(platforms)) return '平台信息无效'
  return platforms.length === 2 ? '网页和桌面' : platforms[0] === 'WebGL' ? '仅网页' : '仅桌面'
}

export function getLightingTemplateLabel(row: Dim3dTemplatePageVo) {
  if (!row.publishedVersionNo) return '尚未发布'
  const platform = lightingPlatformLabel(row.lightingPlatforms)
  const profile = row.lightingProfile
  if (profile === undefined) return platform || '光照模板'
  if (!validLightingProfile(profile)) return '光照能力信息无效'
  const names: Record<string, string> = {
    directional: '方向贴图', 'shadow-mask': '阴影遮罩', 'light-probes': '光照探针', 'reflection-probes': '烘焙反射探针',
  }
  const combination = profile.requiredCapabilities.slice(1).map(key => names[key]).join(' + ') || '基础颜色图'
  return [platform, combination, profile.local ? '' : '暂停创建'].filter(Boolean).join(' · ')
}

/** 光照模板仅从美术发布目录创建，不把当前编辑版或未上线版本当成可用版本。 */
export function getLightingCreationVersion(row: Dim3dTemplatePageVo): number | undefined {
  if (!validLightingPlatforms(row.lightingPlatforms)) return
  if (row.lightingProfile !== undefined && (!validLightingProfile(row.lightingProfile) || !row.lightingProfile.local)) return
  const version = row.publishedVersionNo
  return row.templateType === DIM3D_TEMPLATE_TYPE.LIGHTING && row.sourceType === 'ART_BAKED' &&
    row.status === 'ONLINE' && typeof version === 'number' && Number.isSafeInteger(version) && version > 0 &&
    readSceneReceiptId(row.templateSceneId) ? version : undefined
}

export interface TemplateSceneCreationAttempt {
  payloadKey: string
  requestId: string
}

/**
 * 使用页面实际发送的完整请求体判断重试。省略的可选字段与 JSON 传输一致，
 * 模板场景或任何已提交的表单字段变化时都重新申请请求号。
 */
export function prepareTemplateSceneCreationAttempt(
  payload: TemplateSceneCreationPayload,
  previous: TemplateSceneCreationAttempt | undefined,
  createRequestId: () => string,
): TemplateSceneCreationAttempt {
  const payloadKey = JSON.stringify(payload)
  return previous?.payloadKey === payloadKey ? previous : { payloadKey, requestId: createRequestId() }
}

/** 发布与草稿使用同一种十进制场景编号。长编号按原始字符串校对，拒绝已丢失精度的数字。 */
const readSceneReceiptId = (value: unknown): string | undefined => {
  // 回执来自网络，先检查实际类型，避免单元素数组被隐式转换成有效编号。
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return /^[1-9]\d{0,18}$/.test(id) ? id : undefined
}

/** 校对新场景的编号和类型。服务回显来源或场景种类时也要与本次提交相符。 */
export function assertCreatedTemplateScene(
  payload: TemplateSceneCreationPayload,
  result: Dim3dSceneFromTemplateResult | undefined,
  message?: string,
): void {
  const sceneId = readSceneReceiptId(result?.sceneId)
  if (!result || !sceneId) throw new Error(message || '接口未返回有效的新场景编号')
  if (result.sceneType !== payload.targetSceneType) throw new Error('新场景类型与所选类型不一致，请检查服务版本')
  // 版本化创建必须回显来源和发布版本，旧模板未提交版本时仍兼容历史回执。
  if (payload.templateVersionNo !== undefined &&
      (result.templateVersionNo !== payload.templateVersionNo || result.templateSceneId == null)) {
    throw new Error('新场景的来源模板或发布版本与所选版本不一致')
  }
  // 新合同的编号必须是原始十进制字符串，初始实例严格从修订一开始。
  if (payload.templateVersionNo !== undefined && (result.sceneKind !== 'INSTANCE' || result.revisionNo !== 1 ||
    ![result.sceneId, result.templateSceneId, result.revisionId].every(id =>
      typeof id === 'string' && id === readSceneReceiptId(id)))) {
    throw new Error('光照模板实例回执缺少有效的场景身份或初始修订')
  }
  // 较早的响应可以省略这两个字段。服务已回显时必须匹配，兼容数字和字符串形式的短编号。
  if (result.templateSceneId != null && readSceneReceiptId(result.templateSceneId) !== payload.templateSceneId) {
    throw new Error('新场景的来源模板与所选模板不一致，请检查服务版本')
  }
  // 模板和实例共用场景编号，即使旧回执未提供种类，也不能把模板本身当作新实例。
  if (sceneId === payload.templateSceneId || (result.sceneKind != null && result.sceneKind !== 'INSTANCE')) {
    throw new Error('接口未返回可编辑的场景实例')
  }
}

/** 分页值优先，详情仅补齐缺项。快照编号用于核对身份，详情接口使用模板业务编号。 */
export async function resolveTemplateSnapshotMetadata(
  row: Dim3dTemplatePageVo,
): Promise<Dim3dTemplateMetadata> {
  const metadata = readDim3dTemplateMetadata(row)
  const templateSceneId = String(row.templateSceneId ?? '').trim()
  if (!templateSceneId || !isTemplateBusinessId(row.id) || hasTemplateCreationMetadata(metadata)) return metadata

  const { data } = await getDim3dSceneTemplateInfo(String(row.id).trim(), {
    params: { includeRevision: false },
    suppressNotFoundNotification: true,
  })
  if (!data || String(data.templateSceneId ?? '').trim() !== templateSceneId) return metadata
  const detail = readDim3dTemplateMetadata(data)
  return {
    saveScope: metadata.saveScope ?? detail.saveScope,
    sceneType: metadata.sceneType ?? detail.sceneType,
  }
}
