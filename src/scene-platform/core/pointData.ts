import type { ComponentDataBindingRule, ComponentDataRequestItem, CustomObjectBindingRule } from '@/types/data-config'

export interface LuaField {
  id: string
  name: string
  kind: 'boolean' | 'number' | 'text' | 'vector3' | 'quaternion'
  required?: boolean
}
export interface LuaProperty extends LuaField {
  value: string | number | boolean
  default: string | number | boolean
  bindable: boolean
}
export interface LuaCollection {
  id: string
  name: string
  kind: 'array'
  primaryKey: string
  fields: LuaField[]
}
export interface LuaInputs {
  properties: LuaProperty[]
  dataInputs: LuaCollection[]
  boundResources: string[]
}

export type PointSource = Record<string, unknown>[]
export type PointDelivery = {
  isCurrent?: () => boolean
  source: PointSource
  bindings: ComponentDataBindingRule[]
}
export type PointStatus = { count?: number; error?: string }

/** 保留现有对象扩展映射格式，带集合前缀的字段只交给 Point 消费。 */
export const isPointBinding = (rule: ComponentDataBindingRule): rule is CustomObjectBindingRule =>
  rule.kind === 'object-custom' && typeof rule.targetPath === 'string' && rule.targetPath.startsWith('points.')

/** 共享表格中新增行可只选目标。草稿不参与交付，避免空行阻塞其它请求。 */
export const hasPointSource = (rule: ComponentDataBindingRule): rule is CustomObjectBindingRule =>
  isPointBinding(rule) && typeof rule.sourceField === 'string' && Boolean(rule.sourceField.trim())

/**
 * 和看板一样按行号对齐。各列先按所属请求映射，再合成一个集合，
 * 防止不同请求的同名来源列相互覆盖。最终仍由 Lua 声明校验主键、类型和必填项。
 */
export function composePointDelivery(items: ComponentDataRequestItem[]): PointDelivery {
  if (items.length === 1) return { source: items[0]!.dataset.source, bindings: items[0]!.bindings }
  const bindings: CustomObjectBindingRule[] = []
  const targets = new Set<string>()
  const source: PointSource = []
  for (const item of items) {
    const rules = item.bindings.filter(hasPointSource)
    if (!rules.length) continue
    const rows = item.dataset.source
    if (rows.length > 1000) throw new Error('点位数据必须为数组，最多 1000 行')
    for (const rule of rules) {
      if (targets.has(rule.targetPath)) throw new Error('点位字段重复映射：' + rule.targetPath)
      targets.add(rule.targetPath)
      bindings.push({ ...rule, sourceField: rule.targetPath })
    }
    rows.forEach((row, index) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('第 ' + (index + 1) + ' 行需要对象')
      const merged = source[index] ??= {}
      for (const rule of rules) {
        if (Object.prototype.hasOwnProperty.call(row, rule.sourceField)) merged[rule.targetPath] = row[rule.sourceField]
      }
    })
  }
  return { source, bindings }
}

export function pointBinding(field: string, sourceField: string): CustomObjectBindingRule {
  const targetPath = 'points.' + field
  return { kind: 'object-custom', id: targetPath, targetPath, sourceField, valueType: 'string' }
}

function numeric(raw: unknown) {
  if (typeof raw === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())) raw = Number(raw)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error('需要有限数值')
  return raw
}

function convert(field: LuaField, raw: unknown) {
  switch (field.kind) {
    case 'text':
      if (typeof raw === 'string' || typeof raw === 'boolean' || Number.isFinite(raw)) return String(raw).trim()
      throw new Error('需要文本或编号')
    case 'boolean': {
      const value = typeof raw === 'string' ? raw.trim().toLowerCase() : raw
      if (value === true || value === 1 || value === '1' || value === 'true') return true
      if (value === false || value === 0 || value === '0' || value === 'false') return false
      throw new Error('需要 true、false、1 或 0')
    }
    case 'number': {
      const n = numeric(raw)
      if (field.id === 'alarmLevel' && (!Number.isInteger(n) || n < 0 || n > 4)) throw new Error('需要 0～4 的整数')
      if (field.id === 'alarmTime' && (n < 0 || n > 31536000)) throw new Error('告警延迟超出范围')
      return n
    }
    case 'quaternion':
    case 'vector3': {
      const rotation = field.kind === 'quaternion'
      const axes = rotation ? ['x', 'y', 'z', 'w'] : ['x', 'y', 'z']
      const data = typeof raw === 'string' ? raw.split(',') : raw
      if (!data || typeof data !== 'object' || (Array.isArray(data) && data.length !== axes.length))
        throw new Error('需要 ' + axes.join(', ') + ' 分量')
      const values = axes.map((axis, i) => numeric(Array.isArray(data) ? data[i] : (data as Record<string, unknown>)[axis]))
      if (rotation && (Math.abs(Math.hypot(...values) - 1) > 0.001 || values.some(n => Math.abs(n) > 1)))
        throw new Error('需要单位四元数')
      if (values.some(n => Math.abs(n) > (field.id === 'scale' ? 1e5 : 1e8))) throw new Error('分量超出范围')
      return { x: values[0], y: values[1], z: values[2], ...(rotation ? { w: values[3] } : {}) }
    }
    default: throw new Error('不支持的字段类型')
  }
}

/** 整批校验后一次发送。输入仅允许根局部坐标，不把地理经纬度隐式当作米。 */
export function mapPointRows(input: LuaCollection, { source, bindings }: PointDelivery): PointSource {
  if (input?.id !== 'points' || input.kind !== 'array' || !input.fields?.some(f => f.id === input.primaryKey && f.required))
    throw new Error('当前 Lua 包缺少点位集合或主键声明')
  if (!Array.isArray(source) || source.length > 1000) throw new Error('点位数据必须为数组，最多 1000 行')
  if (!source.length) return []
  // 兼容旧版固定映射和共享表格的空白草稿，重复目标不能静默覆盖。
  const mappings = new Map<string, string>()
  for (const rule of bindings) {
    if (!hasPointSource(rule)) continue
    if (mappings.has(rule.targetPath)) throw new Error('点位字段重复映射：' + rule.targetPath)
    mappings.set(rule.targetPath, rule.sourceField)
  }
  const fields = input.fields.map(field => {
    const key = mappings.get('points.' + field.id)
    if (!key && field.required) throw new Error('请映射' + field.name)
    return { field, key }
  })
  const ids = new Set<unknown>()
  return source.map((row, index) => {
    const result: Record<string, unknown> = {}
    const prefix = '第 ' + (index + 1) + ' 行'
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(prefix + '需要对象')
    for (const { field, key } of fields) {
      if (!key) continue
      const raw = Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined
      if (raw == null || (typeof raw === 'string' && !raw.trim())) {
        if (field.required) throw new Error(prefix + '缺少' + field.name)
        continue
      }
      try { result[field.id] = convert(field, raw) }
      catch (error) { throw new Error(prefix + field.name + '，' + (error as Error).message) }
    }
    const id = result[input.primaryKey]
    if (ids.has(id)) throw new Error(prefix + '点位编号重复，' + String(id))
    ids.add(id)
    return result
  })
}
