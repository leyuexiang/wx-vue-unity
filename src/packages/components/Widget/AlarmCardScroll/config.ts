import { cloneDeep } from 'lodash-es'
import BaseConfig from '../../BaseWidgetConfig'

export interface AlarmCardRow {
  id: string
  device: string
  severity: 'emergency' | 'severe' | 'normal'
  description: string
  category: string
  location: string
  time: string
  status: string
  severityIconKey: string
  timeIconKey: string
}

export const VAlarmCardScrollInfo = {
  name: '告警卡滚动列表',
  keyName: 'VAlarmCardScroll',
  packageName: 'Widget',
  icon: new URL('../assets/images/table-scrollboard.png', import.meta.url).href,
}

export default class Config extends BaseConfig {
  public attr = { l: 0, t: 0, w: 341, h: 598, zIndex: -1 }
  public info = cloneDeep(VAlarmCardScrollInfo)
  public option: { rows: AlarmCardRow[]; cardGap: number; label: string } = {
    rows: [],
    cardGap: 12,
    label: '告警卡滚动列表',
  }
}
