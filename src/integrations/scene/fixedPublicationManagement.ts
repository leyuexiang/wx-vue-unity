import request from '@/request'
import type { LightingPlatform } from '@/scene-core/model/lightingTemplate'
import { authContext } from '@/auth/authContext'
import { DIM3D_PLATFORM_API_PREFIX } from '@/servers/manual/dim3d/api/constants'
import type { Dim3dSceneDetailVo } from '@/servers/manual/dim3d/api/scene'

export interface FixedPublicationCapabilities {
  protocol: 'fixed-ticket-v1'
  accessModes: Array<{ value: 'TICKET'; label: string }>
  ticketDefaultSeconds: number
  ticketMinSeconds: number
  ticketMaxSeconds: number
}
export interface FixedPublicationReceipt {
  sceneId: string
  publicationId: string
  revisionNo: number
  status: 'PUBLISHED'
  alreadyPublished?: boolean
}
export interface PublicationReadTicket {
  /** 仅旧网页票据可缺省平台，桌面签发与续期必须显式回传。 */
  platform?: LightingPlatform
  publicationId: string
  ticketId: string
  token: string
  scope: 'READ'
  expiresInSeconds: number
}

/** 固定发布管理按当前登录端分派，异步返回时再次确认会话仍有效。 */
async function call<T>(path: string, method = 'GET', params?: Record<string, unknown>): Promise<T> {
  const identity = authContext.get()
  if (!identity || !authContext.hasValidContext()) throw new Error('请先登录')
  const response = await request<{ code?: number; msg?: string; data?: T }>(`${DIM3D_PLATFORM_API_PREFIX}/dim3d/scene/${path}`, {
    method, params,
  })
  const current = authContext.get()
  if (!current || !authContext.hasValidContext() || current.accessToken !== identity.accessToken || current.tenantId !== identity.tenantId || current.platformType !== identity.platformType) {
    throw new Error('登录状态已变化，请重新打开发布窗口')
  }
  if (response.code !== 200 || response.data == null) throw new Error(response.msg || '发布管理请求失败')
  return response.data
}

const sceneIdValue = (id: string) => {
  if (!/^[1-9]\d{0,18}$/.test(id)) throw new Error('场景编号无效')
  return id
}
export const publicationIdValue = (id: string) => {
  if (!/^PUB-[1-9]\d{0,18}$/.test(id)) throw new Error('发布编号无效')
  return id
}

export async function getFixedPublicationCapabilities(): Promise<FixedPublicationCapabilities> {
  const data = await call<FixedPublicationCapabilities>('publication/capabilities')
  if (data.protocol !== 'fixed-ticket-v1' || !data.accessModes.some(mode => mode.value === 'TICKET') || data.ticketMinSeconds < 60 || data.ticketMaxSeconds > 3600 || data.ticketDefaultSeconds < data.ticketMinSeconds || data.ticketDefaultSeconds > data.ticketMaxSeconds) {
    throw new Error('当前服务没有提供可用的受控发布能力')
  }
  return data
}
export const getPublicationScene = (sceneId: string) => call<Dim3dSceneDetailVo>(`info/${sceneIdValue(sceneId)}`)

export async function publishCurrentScene(sceneId: string, revisionNo: number, requestId: string): Promise<FixedPublicationReceipt> {
  sceneIdValue(sceneId)
  if (!Number.isInteger(revisionNo) || revisionNo < 1 || !requestId.trim() || requestId.length > 110) throw new Error('发布确认参数无效')
  const data = await call<FixedPublicationReceipt>('publication/publish-current', 'POST', { sceneId, revisionNo, requestId })
  if (data.sceneId !== sceneId || data.revisionNo !== revisionNo || data.status !== 'PUBLISHED' || !/^PUB-[1-9]\d{0,18}$/.test(data.publicationId)) throw new Error('发布回执与确认版本不一致')
  return data
}

/** 签发接口共用业务码 403。只识别服务端已知的许可证错误，普通无签发权限仍可手填获授票据。 */
export function resolvePublicationTicketFailure(error: unknown) {
  const response = error as { code?: unknown; msg?: unknown } | null
  if (response?.code === 403 && response.msg === 'license 已过期，请联系授权') {
    return { state: 'error', message: '服务端许可证已过期，无法签发预览票据。请联系管理员续期后刷新页面。' } as const
  }
  return { state: 'need-ticket', message: '无法自动获取访问凭证，请输入管理员提供的短期只读凭证。' } as const
}

export async function issuePublicationTicket(publicationId: string, expiresInSeconds = 300,
  platform: LightingPlatform = 'WebGL'): Promise<PublicationReadTicket> {
  publicationIdValue(publicationId)
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 3600) throw new Error('凭证有效期必须在 60 到 3600 秒之间')
  // 固定发布预览页使用内嵌网页播放器，首次签发与后续续期均绑定同一构建平台。
  const ticket = await call<PublicationReadTicket>(`publication/${publicationId}/ticket`, 'POST', { expiresInSeconds, platform })
  if (ticket.publicationId !== publicationId || ticket.scope !== 'READ' || !/^TKT-[1-9]\d{0,18}$/.test(ticket.ticketId) || !/^[A-Za-z0-9_-]{40,256}$/.test(ticket.token) || ticket.expiresInSeconds !== expiresInSeconds) throw new Error('发布凭证响应无效')
  if ((ticket.platform === undefined ? 'WebGL' : ticket.platform) !== platform) {
    throw new Error(`发布凭证回执平台与请求的 ${platform} 不一致`)
  }
  return ticket
}
export const revokePublicationTicket = (ticketId: string) => {
  if (!/^TKT-[1-9]\d{0,18}$/.test(ticketId)) throw new Error('凭证编号无效')
  return call<boolean>(`publication/ticket/${ticketId}`, 'DELETE')
}
export const revokeFixedPublication = (publicationId: string) => call<boolean>(`publication/${publicationIdValue(publicationId)}/revoke`, 'POST')

/** 只使用无凭据的固定发布编号生成地址；浏览器部署子路径由当前应用配置给出。 */
export function fixedPublicationPath(publicationId: string): string {
  const base = String(import.meta.env.BASE_URL || '/dts/').replace(/\/?$/, '/')
  return `${base}scenePreview?publicationId=${encodeURIComponent(publicationIdValue(publicationId))}`
}

/** 自动签发的预览凭证只在本页续期；失败不重建场景，关闭或身份变化后停止。 */
export function renewManagedPreviewTicket(initial: PublicationReadTicket, options: {
  issue?: typeof issuePublicationTicket
  onTicket: (ticket: PublicationReadTicket) => void
  onExpired: () => void
}) {
  const identity = authContext.get()
  let current = initial
  // 首次签发决定整个预览会话的构建目标，续期绝不根据新响应切换平台。
  const platform = initial.platform ?? 'WebGL'
  let deadline = Date.now() + initial.expiresInSeconds * 1000
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); timer = undefined }
  const schedule = (delay: number) => { timer = setTimeout(() => { void renew() }, delay) }
  const renew = async () => {
    const auth = authContext.get()
    if (stopped) return
    if (!identity || !auth || auth.accessToken !== identity.accessToken || auth.tenantId !== identity.tenantId || auth.platformType !== identity.platformType || !authContext.hasValidContext() || Date.now() >= deadline) {
      stop(); options.onExpired(); return
    }
    try {
      const next = await (options.issue ?? issuePublicationTicket)(current.publicationId, current.expiresInSeconds, platform)
      if (stopped) return
      if (next.publicationId !== initial.publicationId || (next.platform === undefined ? 'WebGL' : next.platform) !== platform) {
        throw new Error('续期凭证不属于当前发布或平台')
      }
      current = next; deadline = Date.now() + next.expiresInSeconds * 1000
      options.onTicket(next)
      schedule(Math.max(1000, next.expiresInSeconds * 1000 - 30000))
    } catch {
      if (stopped) return
      if (Date.now() >= deadline) { stop(); options.onExpired() }
      else schedule(Math.min(5000, deadline - Date.now()))
    }
  }
  schedule(Math.max(1000, initial.expiresInSeconds * 1000 - 30000))
  return stop
}
