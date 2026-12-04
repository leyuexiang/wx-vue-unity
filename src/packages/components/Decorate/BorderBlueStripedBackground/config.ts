import { clone } from 'lodash-es'
import BaseConfig from '../../BaseWidgetConfig'

export const VBorderBlueStripedBackgroundInfo = {
  name: '蓝色条纹背景框',
  keyName: 'VBorderBlueStripedBackground',
  packageName: 'Decorate',
  icon: new URL('../assets/images/blue-striped-background-border.png', import.meta.url).href,
}

export default class Config extends BaseConfig {
  public attr = { l: 0, t: 0, w: 109, h: 50, zIndex: -1 }
  public info = clone(VBorderBlueStripedBackgroundInfo)
  public option = {}
}
