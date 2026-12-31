import { readLuaComponent } from '../core/luaComponent'
import type { LuaSceneComponent, SceneObject } from '../core/types'
import { captureSceneObjectUpdateRollback } from './sceneObjectRollback'
import type { SceneCommand } from './types'

/** 只替换业务覆盖值与资源，类型、坐标和租约不能通过属性编辑改变。 */
export function createUpdateLuaComponentCommand(
  objectId: string,
  config: Pick<LuaSceneComponent, 'properties' | 'resourceIds'>,
): SceneCommand {
  const properties = { ...config.properties }
  const resourceIds = [...config.resourceIds]
  let previous: SceneObject | null = null
  return {
    name: 'UpdateLuaComponent',
    captureRollback: store => captureSceneObjectUpdateRollback(store, objectId),
    execute(store) {
      const current = store.getObject(objectId)
      if (current?.type !== 'component' || !current.component) throw new Error(`业务组件不存在：${objectId}`)
      if (store.isObjectEffectivelyLocked(objectId)) throw new Error(`业务组件已锁定：${objectId}`)
      const component = readLuaComponent({ ...current.component, properties, resourceIds }, current.transform.kind)
      previous ??= current
      store.upsertObject({ ...current, component })
    },
    undo(store) {
      if (previous) store.upsertObject(previous)
    },
  }
}
