import { clone } from 'lodash-es'
import BaseConfig from '../../BaseWidgetConfig'

export const VBorderTranslucentBlurredDeepBlueDecoratedInfo = {
  name: '半透明模糊深蓝色带装饰边框',
  keyName: 'VBorderTranslucentBlurredDeepBlueDecorated',
  packageName: 'Decorate',
  icon: new URL('../assets/images/translucent-blurred-deep-blue-decorated-border.png', import.meta.url).href,
}

export default class Config extends BaseConfig {
  public attr = { l: 0, t: 0, w: 377, h: 318, zIndex: -1 }
  public info = clone(VBorderTranslucentBlurredDeepBlueDecoratedInfo)
  public option = {}
}
