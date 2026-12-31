/** 点位运行快照仅保存在当前连接，禁止写入场景和撤销历史。 */
export interface PointRuntimeState {
  total: number
  alarmCount: number
  ready: number
  loading: number
  failed: number
  inactive: number
  unbound: number
  limited: number
  lastError: string
}
export type PointEventType = 'click' | 'alarmEntered' | 'alarmCleared' | 'error'
export interface PointRuntimeNotification {
  instanceId: string
  componentId: 'point'
  lease: string
  sequence: number
  eventType: 'state.changed' | PointEventType
  data: Record<string, unknown>
  updatedAt: number
}
export interface PointStateSnapshot {
  data: PointRuntimeState
  updatedAt: number
}
/** 规则字段采用独立来源，不能与用户请求或数据映射混合。 */
export const pointStateFields = {
  total: '点位总数', alarmCount: '告警数', ready: '已就绪', loading: '加载中', failed: '加载失败',
  inactive: '已停用', unbound: '未绑定模型', limited: '超过显示上限', lastError: '最近错误', updatedAt: '最近更新时间',
}
export const pointEventFields = {
  id: '点位编号', entityId: '业务实体编号', entityType: '实体类型', name: '点位名称',
  alarmActive: '告警激活', alarmLevel: '告警等级', alarmMessage: '告警消息', instanceId: '标记实例编号',
  error: '错误消息', code: '错误码',
}
export const pointRuntimeSourceOptions = (includeEvent: boolean) =>
  ([ ['$pointState', pointStateFields, '组件状态'], ...(includeEvent ? [['$pointEvent', pointEventFields, '本次点位事件']] : []) ] as Array<[string, Record<string, string>, string]>)
    .flatMap(([source, fields, label]) => Object.entries(fields).map(([field, name]) => ({
      value: JSON.stringify([source, field]), field: source + '.' + field, label: label + ' · ' + name,
    })))
/** 只接受完整非负整数计数；异常通知不能污染最近一次有效状态。 */
export const isPointRuntimeState = (data: Record<string, unknown>): data is Record<string, unknown> & PointRuntimeState =>
  typeof data.lastError === 'string' &&
  ['total', 'alarmCount', 'ready', 'loading', 'failed', 'inactive', 'unbound', 'limited'].every(key =>
    Number.isSafeInteger(data[key]) && Number(data[key]) >= 0)

/** 运行字段只允许声明的标量；不能读取任意嵌套路径或借用其它组件数据。 */
export function readPointRuntimeField(context: Record<string, unknown> | undefined, source: string, field: string): unknown {
  const fields = source === '$pointEvent' ? pointEventFields : source === '$pointState' ? pointStateFields : null
  if (!fields || !Object.prototype.hasOwnProperty.call(fields, field)) return undefined
  const data = context?.[source]
  if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, field)) return undefined
  const value = (data as Record<string, unknown>)[field]
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    ? value : undefined
}
