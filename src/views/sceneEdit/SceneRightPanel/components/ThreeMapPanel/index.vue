<template>
  <div v-if="draft && selectedObject" class="three-map-panel">
    <template v-if="mode === 'animation'">
      <ScenePropertyCollapse v-model="activeGroups">
        <ScenePropertyCollapseItem name="animation" title="地图动画">
          <div class="three-map-panel__group">
            <label
              ><span>入场动画</span
              ><el-switch
                v-model="draft.animation.entranceEnabled"
                @change="commit('animation.entranceEnabled')"
            /></label>
            <label
              ><span>入场时长</span
              ><ScenePropertyNumberInput
                v-model="draft.animation.entranceDuration"
                :min="0"
                :max="10000"
                @change="commit('animation.entranceDuration')"
            /></label>
            <label
              ><span>自动旋转</span
              ><el-switch v-model="draft.view.autoRotate" @change="commit('view.autoRotate')"
            /></label>
            <label
              ><span>旋转速度</span
              ><ScenePropertyNumberInput
                v-model="draft.view.autoRotateSpeed"
                :min="-10"
                :max="10"
                :step="0.05"
                @change="commit('view.autoRotateSpeed')"
            /></label>
            <label
              ><span>边界流光</span
              ><el-switch
                v-model="draft.animation.boundaryFlowEnabled"
                @change="commit('animation.boundaryFlowEnabled')"
            /></label>
            <label
              ><span>飞线动画</span
              ><el-switch
                v-model="draft.animation.flightEnabled"
                @change="commit('animation.flightEnabled')"
            /></label>
            <label
              ><span>粒子动画</span
              ><el-switch
                v-model="draft.animation.particleEnabled"
                @change="commit('animation.particleEnabled')"
            /></label>
            <label
              ><span>光环动画</span
              ><el-switch
                v-model="draft.animation.ringEnabled"
                @change="commit('animation.ringEnabled')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>
      </ScenePropertyCollapse>
    </template>

    <template v-else>
      <div class="three-map-panel__header">
        <el-input :model-value="selectedObject.name" @change="updateName" />
        <label
          ><span>显示</span
          ><el-switch :model-value="selectedObject.visible" @change="updateVisibility"
        /></label>
        <label
          ><span>锁定</span><el-switch :model-value="selectedObject.locked" @change="updateLock"
        /></label>
      </div>

      <ScenePropertyCollapse v-model="activeGroups">
        <ScenePropertyCollapseItem name="view" title="视图与相机">
          <div class="three-map-panel__group">
            <label
              ><span>背景色</span
              ><ScenePropertyColorPicker
                v-model="draft.view.backgroundColor"
                variant="swatch"
                @change="commit('view.backgroundColor')"
            /></label>
            <label
              ><span>雾颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.view.fogColor"
                variant="swatch"
                @change="commit('view.fogColor')"
            /></label>
            <label
              ><span>雾近端</span
              ><ScenePropertyNumberInput
                v-model="draft.view.fogNear"
                :min="0"
                :max="1000"
                @change="commit('view.fogNear')"
            /></label>
            <label
              ><span>雾远端</span
              ><ScenePropertyNumberInput
                v-model="draft.view.fogFar"
                :min="1"
                :max="5000"
                @change="commit('view.fogFar')"
            /></label>
            <label
              ><span>视场角</span
              ><ScenePropertyNumberInput
                v-model="draft.view.fov"
                :min="10"
                :max="100"
                @change="commit('view.fov')"
            /></label>
            <div class="three-map-panel__vector">
              <span>相机位置</span
              ><ScenePropertyNumberInput
                v-model="draft.view.cameraPosition.x"
                prefix="X"
                @change="commit('view.cameraPosition')"
              /><ScenePropertyNumberInput
                v-model="draft.view.cameraPosition.y"
                prefix="Y"
                @change="commit('view.cameraPosition')"
              /><ScenePropertyNumberInput
                v-model="draft.view.cameraPosition.z"
                prefix="Z"
                @change="commit('view.cameraPosition')"
              />
            </div>
            <div class="three-map-panel__vector">
              <span>相机目标</span
              ><ScenePropertyNumberInput
                v-model="draft.view.cameraTarget.x"
                prefix="X"
                @change="commit('view.cameraTarget')"
              /><ScenePropertyNumberInput
                v-model="draft.view.cameraTarget.y"
                prefix="Y"
                @change="commit('view.cameraTarget')"
              /><ScenePropertyNumberInput
                v-model="draft.view.cameraTarget.z"
                prefix="Z"
                @change="commit('view.cameraTarget')"
              />
            </div>
            <label
              ><span>最小距离</span
              ><ScenePropertyNumberInput
                v-model="draft.view.minDistance"
                :min="1"
                :max="1000"
                @change="commit('view.minDistance')"
            /></label>
            <label
              ><span>最大距离</span
              ><ScenePropertyNumberInput
                v-model="draft.view.maxDistance"
                :min="2"
                :max="5000"
                @change="commit('view.maxDistance')"
            /></label>
            <label
              ><span>质量</span
              ><el-select v-model="draft.view.quality" @change="commit('view.quality')"
                ><el-option label="流畅" value="low" /><el-option
                  label="均衡"
                  value="medium" /><el-option label="高清" value="high" /></el-select
            ></label>
            <label
              ><span>允许旋转</span
              ><el-switch v-model="draft.view.enableRotate" @change="commit('view.enableRotate')"
            /></label>
            <label
              ><span>允许缩放</span
              ><el-switch v-model="draft.view.enableZoom" @change="commit('view.enableZoom')"
            /></label>
            <label
              ><span>允许平移</span
              ><el-switch v-model="draft.view.enablePan" @change="commit('view.enablePan')"
            /></label>
            <el-button @click="resetView">恢复参考视角</el-button>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="geometry" title="地图模型">
          <div class="three-map-panel__group">
            <label
              ><span>投影经度</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.projectionCenter[0]"
                :min="-180"
                :max="180"
                @change="commit('geometry.projectionCenter')"
            /></label>
            <label
              ><span>投影纬度</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.projectionCenter[1]"
                :min="-90"
                :max="90"
                @change="commit('geometry.projectionCenter')"
            /></label>
            <label
              ><span>投影缩放</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.projectionScale"
                :min="1"
                :max="500"
                @change="commit('geometry.projectionScale')"
            /></label>
            <label
              ><span>厚度</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.depth"
                :min="0.05"
                :max="20"
                :step="0.05"
                @change="commit('geometry.depth')"
            /></label>
            <label
              ><span>倒角</span
              ><el-switch
                v-model="draft.geometry.bevelEnabled"
                @change="commit('geometry.bevelEnabled')"
            /></label>
            <label
              ><span>倒角尺寸</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.bevelSize"
                :min="0"
                :max="2"
                :step="0.01"
                @change="commit('geometry.bevelSize')"
            /></label>
            <label
              ><span>倒角厚度</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.bevelThickness"
                :min="0"
                :max="2"
                :step="0.01"
                @change="commit('geometry.bevelThickness')"
            /></label>
            <div class="three-map-panel__vector">
              <span>位置</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.position.x"
                prefix="X"
                @change="commit('geometry.position')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.position.y"
                prefix="Y"
                @change="commit('geometry.position')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.position.z"
                prefix="Z"
                @change="commit('geometry.position')"
              />
            </div>
            <div class="three-map-panel__vector">
              <span>旋转</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.rotation.x"
                prefix="X"
                @change="commit('geometry.rotation')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.rotation.y"
                prefix="Y"
                @change="commit('geometry.rotation')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.rotation.z"
                prefix="Z"
                @change="commit('geometry.rotation')"
              />
            </div>
            <div class="three-map-panel__vector">
              <span>缩放</span
              ><ScenePropertyNumberInput
                v-model="draft.geometry.scale.x"
                prefix="X"
                :min="0.01"
                @change="commit('geometry.scale')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.scale.y"
                prefix="Y"
                :min="0.01"
                @change="commit('geometry.scale')"
              /><ScenePropertyNumberInput
                v-model="draft.geometry.scale.z"
                prefix="Z"
                :min="0.01"
                @change="commit('geometry.scale')"
              />
            </div>
            <label
              ><span>整体色调</span
              ><ScenePropertyColorPicker
                v-model="draft.geometry.tint"
                variant="swatch"
                @change="commit('geometry.tint')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="surface" title="模型表面">
          <div class="three-map-panel__group">
            <label
              ><span>顶面起色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.topStartColor"
                variant="swatch"
                @change="commit('surface.topStartColor')"
            /></label>
            <label
              ><span>顶面止色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.topEndColor"
                variant="swatch"
                @change="commit('surface.topEndColor')"
            /></label>
            <label
              ><span>侧面起色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.sideStartColor"
                variant="swatch"
                @change="commit('surface.sideStartColor')"
            /></label>
            <label
              ><span>侧面止色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.sideEndColor"
                variant="swatch"
                @change="commit('surface.sideEndColor')"
            /></label>
            <label
              ><span>透明度</span
              ><ScenePropertyNumberInput
                v-model="draft.surface.opacity"
                :min="0"
                :max="1"
                :step="0.05"
                @change="commit('surface.opacity')"
            /></label>
            <label
              ><span>悬浮色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.hoverColor"
                variant="swatch"
                @change="commit('surface.hoverColor')"
            /></label>
            <label
              ><span>选中色</span
              ><ScenePropertyColorPicker
                v-model="draft.surface.selectedColor"
                variant="swatch"
                @change="commit('surface.selectedColor')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="floor" title="地板与光环">
          <div class="three-map-panel__group">
            <label
              ><span>显示地板</span
              ><el-switch v-model="draft.floor.visible" @change="commit('floor.visible')"
            /></label>
            <label
              ><span>地板颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.floor.color"
                variant="swatch"
                show-alpha
                color-format="rgb"
                @change="commit('floor.color')"
            /></label>
            <label
              ><span>透明度</span
              ><ScenePropertyNumberInput
                v-model="draft.floor.opacity"
                :min="0"
                :max="1"
                :step="0.05"
                @change="commit('floor.opacity')"
            /></label>
            <label
              ><span>尺寸</span
              ><ScenePropertyNumberInput
                v-model="draft.floor.size"
                :min="10"
                :max="1000"
                @change="commit('floor.size')"
            /></label>
            <label
              ><span>高度</span
              ><ScenePropertyNumberInput
                v-model="draft.floor.height"
                :min="-100"
                :max="100"
                @change="commit('floor.height')"
            /></label>
            <label
              ><span>纹理</span
              ><el-select v-model="draft.floor.texture" @change="commit('floor.texture')"
                ><el-option label="网格" value="grid" /><el-option
                  label="海面"
                  value="ocean" /><el-option label="无" value="none" /></el-select
            ></label>
            <label
              ><span>纹理缩放</span
              ><ScenePropertyNumberInput
                v-model="draft.floor.textureScale"
                :min="0.1"
                :max="100"
                @change="commit('floor.textureScale')"
            /></label>
            <label
              ><span>扩散</span
              ><el-switch
                v-model="draft.floor.diffusionEnabled"
                @change="commit('floor.diffusionEnabled')"
            /></label>
            <label
              ><span>扩散颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.floor.diffusionColor"
                variant="swatch"
                @change="commit('floor.diffusionColor')"
            /></label>
            <label
              ><span>扩散速度</span
              ><ScenePropertyNumberInput
                v-model="draft.floor.diffusionSpeed"
                :min="0"
                :max="10"
                @change="commit('floor.diffusionSpeed')"
            /></label>
            <label
              ><span>光环</span
              ><el-switch v-model="draft.rings.visible" @change="commit('rings.visible')"
            /></label>
            <label
              ><span>光环颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.rings.color"
                variant="swatch"
                @change="commit('rings.color')"
            /></label>
            <label
              ><span>光环数量</span
              ><ScenePropertyNumberInput
                v-model="draft.rings.count"
                :min="0"
                :max="12"
                @change="commit('rings.count')"
            /></label>
            <label
              ><span>光环尺寸</span
              ><ScenePropertyNumberInput
                v-model="draft.rings.size"
                :min="1"
                :max="500"
                @change="commit('rings.size')"
            /></label>
            <label
              ><span>扩散速度</span
              ><ScenePropertyNumberInput
                v-model="draft.rings.speed"
                :min="0"
                :max="10"
                @change="commit('rings.speed')"
            /></label>
            <label
              ><span>旋转边框</span
              ><el-switch
                v-model="draft.rings.rotatingBorderVisible"
                @change="commit('rings.rotatingBorderVisible')"
            /></label>
            <label
              ><span>边框速度</span
              ><ScenePropertyNumberInput
                v-model="draft.rings.rotatingBorderSpeed"
                :min="-10"
                :max="10"
                @change="commit('rings.rotatingBorderSpeed')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="boundary" title="国界与省界">
          <div class="three-map-panel__group">
            <label
              ><span>国界</span
              ><el-switch
                v-model="draft.boundary.countryVisible"
                @change="commit('boundary.countryVisible')"
            /></label>
            <label
              ><span>省界</span
              ><el-switch
                v-model="draft.boundary.provinceVisible"
                @change="commit('boundary.provinceVisible')"
            /></label>
            <label
              ><span>静态色</span
              ><ScenePropertyColorPicker
                v-model="draft.boundary.color"
                variant="swatch"
                @change="commit('boundary.color')"
            /></label>
            <label
              ><span>流光色</span
              ><ScenePropertyColorPicker
                v-model="draft.boundary.flowColor"
                variant="swatch"
                @change="commit('boundary.flowColor')"
            /></label>
            <label
              ><span>线宽</span
              ><ScenePropertyNumberInput
                v-model="draft.boundary.lineWidth"
                :min="0.25"
                :max="10"
                @change="commit('boundary.lineWidth')"
            /></label>
            <label
              ><span>透明度</span
              ><ScenePropertyNumberInput
                v-model="draft.boundary.opacity"
                :min="0"
                :max="1"
                :step="0.05"
                @change="commit('boundary.opacity')"
            /></label>
            <label
              ><span>流光速度</span
              ><ScenePropertyNumberInput
                v-model="draft.boundary.speed"
                :min="0"
                :max="10"
                @change="commit('boundary.speed')"
            /></label>
            <label
              ><span>高度偏移</span
              ><ScenePropertyNumberInput
                v-model="draft.boundary.heightOffset"
                :min="-2"
                :max="5"
                @change="commit('boundary.heightOffset')"
            /></label>
            <label
              ><span>模糊轮廓</span
              ><el-switch
                v-model="draft.boundary.glowVisible"
                @change="commit('boundary.glowVisible')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="labels" title="省级标签">
          <div class="three-map-panel__group">
            <label
              ><span>显示标签</span
              ><el-switch v-model="draft.labels.visible" @change="commit('labels.visible')"
            /></label>
            <label
              ><span>语言</span
              ><el-select v-model="draft.labels.language" @change="commit('labels.language')"
                ><el-option label="中文" value="zh" /><el-option
                  label="英文"
                  value="en" /><el-option label="中英" value="both" /></el-select
            ></label>
            <label
              ><span>字号</span
              ><ScenePropertyNumberInput
                v-model="draft.labels.fontSize"
                :min="10"
                :max="128"
                @change="commit('labels.fontSize')"
            /></label>
            <label
              ><span>字体</span
              ><el-input v-model="draft.labels.fontFamily" @change="commit('labels.fontFamily')"
            /></label>
            <label
              ><span>文字色</span
              ><ScenePropertyColorPicker
                v-model="draft.labels.color"
                variant="swatch"
                @change="commit('labels.color')"
            /></label>
            <label
              ><span>背景色</span
              ><ScenePropertyColorPicker
                v-model="draft.labels.backgroundColor"
                variant="swatch"
                show-alpha
                color-format="rgb"
                @change="commit('labels.backgroundColor')"
            /></label>
            <label
              ><span>标签缩放</span
              ><ScenePropertyNumberInput
                v-model="draft.labels.scale"
                :min="0.1"
                :max="50"
                @change="commit('labels.scale')"
            /></label>
            <label
              ><span>标签高度</span
              ><ScenePropertyNumberInput
                v-model="draft.labels.height"
                :min="-10"
                :max="50"
                @change="commit('labels.height')"
            /></label>
            <label
              ><span>朝向相机</span
              ><el-switch
                v-model="draft.labels.alwaysFaceCamera"
                @change="commit('labels.alwaysFaceCamera')"
            /></label>
            <div
              v-for="(item, index) in draft.labels.overrides"
              :key="item.id"
              class="three-map-panel__list-item three-map-panel__list-item--stack"
            >
              <el-input
                v-model="item.provinceName"
                placeholder="省份"
                @change="commit('labels.overrides')"
              />
              <el-input
                v-model="item.label"
                placeholder="标签"
                @change="commit('labels.overrides')"
              />
              <el-input
                v-model="item.infoTitle"
                placeholder="信息框标题（可选）"
                @change="commit('labels.overrides')"
              />
              <el-input
                v-model="item.infoContent"
                type="textarea"
                :rows="3"
                placeholder="信息框内容（可选）"
                @change="commit('labels.overrides')"
              />
              <div class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="item.value"
                  prefix="数值"
                  @change="commit('labels.overrides')"
                /><el-input
                  v-model="item.infoLevel"
                  placeholder="等级"
                  @change="commit('labels.overrides')"
                />
              </div>
              <label class="three-map-panel__point-field"
                ><span>点击弹框</span
                ><el-switch v-model="item.popup" @change="commit('labels.overrides')"
              /></label>
              <el-button text type="danger" @click="removeOverride(index)">删除</el-button>
            </div>
            <el-button @click="addOverride">添加省份覆盖</el-button>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="flights" title="飞线">
          <div class="three-map-panel__group">
            <label
              ><span>显示飞线</span
              ><el-switch v-model="draft.flights.visible" @change="commit('flights.visible')"
            /></label>
            <label
              ><span>端点标记</span
              ><el-switch
                v-model="draft.flights.markerVisible"
                @change="commit('flights.markerVisible')"
            /></label>
            <div
              v-for="(route, index) in draft.flights.routes"
              :key="route.id"
              class="three-map-panel__list-item three-map-panel__list-item--stack"
            >
              <el-input
                v-model="route.name"
                placeholder="名称"
                @change="commit('flights.routes')"
              />
              <el-select v-model="route.source.mode" @change="commit('flights.routes')"
                ><el-option label="起点省份" value="province" /><el-option
                  label="起点经纬度"
                  value="coordinate"
              /></el-select>
              <el-input
                v-if="route.source.mode === 'province'"
                v-model="route.source.provinceName"
                placeholder="起点省份"
                @change="commit('flights.routes')"
              />
              <div v-else class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="route.source.longitude"
                  placeholder="经度"
                  @change="commit('flights.routes')"
                /><ScenePropertyNumberInput
                  v-model="route.source.latitude"
                  placeholder="纬度"
                  @change="commit('flights.routes')"
                />
              </div>
              <el-select v-model="route.target.mode" @change="commit('flights.routes')"
                ><el-option label="终点省份" value="province" /><el-option
                  label="终点经纬度"
                  value="coordinate"
              /></el-select>
              <el-input
                v-if="route.target.mode === 'province'"
                v-model="route.target.provinceName"
                placeholder="终点省份"
                @change="commit('flights.routes')"
              />
              <div v-else class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="route.target.longitude"
                  placeholder="经度"
                  @change="commit('flights.routes')"
                /><ScenePropertyNumberInput
                  v-model="route.target.latitude"
                  placeholder="纬度"
                  @change="commit('flights.routes')"
                />
              </div>
              <div class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="route.arcHeight"
                  prefix="弧高"
                  @change="commit('flights.routes')"
                /><ScenePropertyNumberInput
                  v-model="route.speed"
                  prefix="速度"
                  @change="commit('flights.routes')"
                />
              </div>
              <div class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="route.width"
                  prefix="宽度"
                  @change="commit('flights.routes')"
                /><ScenePropertyNumberInput
                  v-model="route.opacity"
                  prefix="透明度"
                  :min="0"
                  :max="1"
                  @change="commit('flights.routes')"
                />
              </div>
              <label class="three-map-panel__flight-field"
                ><span>颜色</span
                ><ScenePropertyColorPicker
                  v-model="route.color"
                  variant="swatch"
                  @change="commit('flights.routes')"
              /></label>
              <label class="three-map-panel__flight-field"
                ><span>显示</span
                ><el-switch v-model="route.visible" @change="commit('flights.routes')"
              /></label>
              <el-button text type="danger" @click="removeFlight(index)">删除飞线</el-button>
            </div>
            <el-button @click="addFlight">添加飞线</el-button>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="business" title="柱体、点位与粒子">
          <div class="three-map-panel__group">
            <label
              ><span>数值柱</span
              ><el-switch v-model="draft.bars.visible" @change="commit('bars.visible')"
            /></label>
            <label
              ><span>柱体颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.bars.color"
                variant="swatch"
                @change="commit('bars.color')"
            /></label>
            <label
              ><span>柱半径</span
              ><ScenePropertyNumberInput
                v-model="draft.bars.radius"
                :min="0.02"
                :max="5"
                @change="commit('bars.radius')"
            /></label>
            <label
              ><span>高度倍率</span
              ><ScenePropertyNumberInput
                v-model="draft.bars.heightScale"
                :min="0"
                :max="10"
                @change="commit('bars.heightScale')"
            /></label>
            <label
              ><span>最大高度</span
              ><ScenePropertyNumberInput
                v-model="draft.bars.maxHeight"
                :min="0.1"
                :max="100"
                @change="commit('bars.maxHeight')"
            /></label>
            <label
              ><span>底部光圈</span
              ><el-switch v-model="draft.bars.haloVisible" @change="commit('bars.haloVisible')"
            /></label>
            <div
              v-for="(bar, index) in draft.bars.items"
              :key="bar.id"
              class="three-map-panel__list-item"
            >
              <el-input
                v-model="bar.provinceName"
                placeholder="省份"
                @change="commit('bars.items')"
              />
              <ScenePropertyNumberInput
                v-model="bar.value"
                prefix="值"
                @change="commit('bars.items')"
              />
              <el-button text type="danger" @click="removeBar(index)">删除</el-button>
            </div>
            <el-button @click="addBar">添加数值柱</el-button>
            <label
              ><span>点位</span
              ><el-switch v-model="draft.points.visible" @change="commit('points.visible')"
            /></label>
            <label
              ><span>信息弹层</span
              ><el-switch
                v-model="draft.points.popupVisible"
                @change="commit('points.popupVisible')"
            /></label>
            <div
              v-for="(point, index) in draft.points.items"
              :key="point.id"
              class="three-map-panel__list-item three-map-panel__list-item--stack"
            >
              <el-input
                v-model="point.name"
                placeholder="点位名称"
                @change="commit('points.items')"
              />
              <el-select v-model="point.location.mode" @change="commit('points.items')"
                ><el-option label="省份" value="province" /><el-option
                  label="经纬度"
                  value="coordinate"
              /></el-select>
              <el-input
                v-if="point.location.mode === 'province'"
                v-model="point.location.provinceName"
                placeholder="省份"
                @change="commit('points.items')"
              />
              <div v-else class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="point.location.longitude"
                  prefix="经度"
                  @change="commit('points.items')"
                /><ScenePropertyNumberInput
                  v-model="point.location.latitude"
                  prefix="纬度"
                  @change="commit('points.items')"
                />
              </div>
              <div class="three-map-panel__pair">
                <ScenePropertyNumberInput
                  v-model="point.value"
                  prefix="数值"
                  @change="commit('points.items')"
                /><ScenePropertyNumberInput
                  v-model="point.size"
                  prefix="尺寸"
                  :min="0.01"
                  @change="commit('points.items')"
                />
              </div>
              <el-input v-model="point.level" placeholder="等级" @change="commit('points.items')" />
              <el-input
                v-model="point.icon"
                placeholder="图标地址"
                @change="commit('points.items')"
              />
              <label class="three-map-panel__point-field"
                ><span>颜色</span
                ><ScenePropertyColorPicker
                  v-model="point.color"
                  variant="swatch"
                  @change="commit('points.items')"
              /></label>
              <el-button text type="danger" @click="removePoint(index)">删除点位</el-button>
            </div>
            <el-button @click="addPoint">添加点位</el-button>
            <label
              ><span>粒子</span
              ><el-switch v-model="draft.particles.visible" @change="commit('particles.visible')"
            /></label>
            <label
              ><span>粒子数量</span
              ><ScenePropertyNumberInput
                v-model="draft.particles.count"
                :min="0"
                :max="2000"
                @change="commit('particles.count')"
            /></label>
            <label
              ><span>粒子颜色</span
              ><ScenePropertyColorPicker
                v-model="draft.particles.color"
                variant="swatch"
                @change="commit('particles.color')"
            /></label>
            <label
              ><span>粒子尺寸</span
              ><ScenePropertyNumberInput
                v-model="draft.particles.size"
                :min="0.01"
                :max="10"
                @change="commit('particles.size')"
            /></label>
            <label
              ><span>粒子速度</span
              ><ScenePropertyNumberInput
                v-model="draft.particles.speed"
                :min="0"
                :max="10"
                @change="commit('particles.speed')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>

        <ScenePropertyCollapseItem name="interaction" title="地图交互">
          <div class="three-map-panel__group">
            <label
              ><span>悬浮高亮</span
              ><el-switch
                v-model="draft.interaction.hoverHighlight"
                @change="commit('interaction.hoverHighlight')"
            /></label>
            <label
              ><span>点击选择</span
              ><el-switch
                v-model="draft.interaction.clickSelect"
                @change="commit('interaction.clickSelect')"
            /></label>
            <label
              ><span>地图内弹层</span
              ><el-switch
                v-model="draft.interaction.popupEnabled"
                @change="commit('interaction.popupEnabled')"
            /></label>
            <label
              ><span>相机控制</span
              ><el-switch
                v-model="draft.interaction.cameraControls"
                @change="commit('interaction.cameraControls')"
            /></label>
            <label
              ><span>允许拾取</span
              ><el-switch
                v-model="draft.interaction.pickable"
                @change="commit('interaction.pickable')"
            /></label>
          </div>
        </ScenePropertyCollapseItem>
      </ScenePropertyCollapse>
    </template>
  </div>
  <el-empty v-else description="请选择中国3D地图" />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { UnityEditorSceneRuntime } from '@/unity-runtime/runtime/UnityEditorSceneRuntime'
import { editorSceneOperation } from '@/integrations/scene/editorSceneOperationGate'
import {
  createDefaultThreeMapParams,
  createUpdateObjectVisibilityCommand,
  createUpdateObjectLockCommand,
  createUpdateObjectNameCommand,
  createUpdateThreeMapEffectCommand,
  normalizeThreeMapParams,
  type CommandBus,
  type SceneObject,
  type SceneStore,
  type ThreeMapEffectSpec,
  type ThreeMapParams,
  type ViewportHost,
} from '@/scene-platform'
import { createUuid } from '@/utils/uuid'
import { subscribeActiveSceneViewportHost } from '@/integrations/scene/editorScenePlatformHost'
import { normalizeThreeMapDraft } from './threeMapPanelModel'
import ScenePropertyColorPicker from '../PropertyControls/ScenePropertyColorPicker/index.vue'
import ScenePropertyNumberInput from '../PropertyControls/ScenePropertyNumberInput/index.vue'
import ScenePropertyCollapse from '../PropertyControls/ScenePropertyCollapse/index.vue'
import ScenePropertyCollapseItem from '../PropertyControls/ScenePropertyCollapseItem/index.vue'

const props = withDefaults(defineProps<{ mode?: 'base' | 'animation' }>(), { mode: 'base' })
const mode = props.mode
const activeGroups = ref<string[]>(mode === 'animation' ? ['animation'] : ['view', 'geometry'])
const selectedObject = ref<SceneObject | null>(null)
const draft = ref<ThreeMapParams | null>(null)
let store: SceneStore | null = null
let commandBus: CommandBus | null = null
let viewportHost: ViewportHost | null = null
let stopHost: (() => void) | null = null
let stopStore: (() => void) | null = null

const sync = () => {
  const id = store?.getSelectedObjectId()
  const object = id ? store?.getObject(id) : null
  if (!object || object.effect?.type !== 'three-map') {
    selectedObject.value = null
    draft.value = null
    return
  }
  selectedObject.value = object
  draft.value = normalizeThreeMapParams(object.effect.params as Partial<ThreeMapParams>)
}

const commit = (mergeKey?: string) => {
  const object = selectedObject.value
  if (!object || object.effect?.type !== 'three-map' || !draft.value || !commandBus) return
  if (editorSceneOperation.value || store?.isObjectEffectivelyLocked(object.id)) { sync(); return }
  const effect: ThreeMapEffectSpec = {
    ...object.effect,
    type: 'three-map',
    schemaVersion: 1,
    presetId: 'china-province-v1',
    params: normalizeThreeMapDraft(draft.value),
  }
  commandBus.execute(createUpdateThreeMapEffectCommand({ objectId: object.id, effect, mergeKey }))
}

const updateName = (value: string) =>
  selectedObject.value &&
  commandBus?.execute(createUpdateObjectNameCommand(selectedObject.value.id, value))
const updateVisibility = (value: string | number | boolean) =>
  selectedObject.value &&
  commandBus?.execute(createUpdateObjectVisibilityCommand(selectedObject.value.id, Boolean(value)))
const updateLock = (value: string | number | boolean) =>
  selectedObject.value &&
  commandBus?.execute(createUpdateObjectLockCommand(selectedObject.value.id, Boolean(value)))

const resetView = async () => {
  if (!draft.value) return
  const host = viewportHost
  const runtime = host?.getRuntime()
  try {
    draft.value.view = createDefaultThreeMapParams().view
    commit('view.reset')
    // 等已保存的参数同步到播放器，再复位用户拖动后的实时相机。
    if (host && runtime instanceof UnityEditorSceneRuntime) {
      await host.getBridge().flush()
      if (viewportHost === host) await runtime.resetThreeMapCamera()
    }
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '地图视角复位失败') }
}
const addOverride = () => {
  draft.value?.labels.overrides.push({
    id: createUuid(),
    provinceName: '北京',
    visible: true,
    popup: true,
  })
  commit('labels.overrides')
}
const removeOverride = (index: number) => {
  draft.value?.labels.overrides.splice(index, 1)
  commit('labels.overrides')
}
const addFlight = () => {
  draft.value?.flights.routes.push({
    id: createUuid(),
    name: '新飞线',
    source: { mode: 'province', provinceName: '北京' },
    target: { mode: 'province', provinceName: '上海' },
    arcHeight: 8,
    width: 1.2,
    color: '#6efaff',
    opacity: 0.9,
    speed: 0.5,
    visible: true,
  })
  commit('flights.routes')
}
const removeFlight = (index: number) => {
  draft.value?.flights.routes.splice(index, 1)
  commit('flights.routes')
}
const addBar = () => {
  draft.value?.bars.items.push({ id: createUuid(), provinceName: '北京', value: 50, visible: true })
  commit('bars.items')
}
const removeBar = (index: number) => {
  draft.value?.bars.items.splice(index, 1)
  commit('bars.items')
}
const addPoint = () => {
  draft.value?.points.items.push({
    id: createUuid(),
    name: '新点位',
    location: { mode: 'province', provinceName: '北京' },
    color: '#55efff',
    size: 0.65,
    visible: true,
    popup: true,
  })
  commit('points.items')
}
const removePoint = (index: number) => {
  draft.value?.points.items.splice(index, 1)
  commit('points.items')
}

onMounted(() => {
  stopHost = subscribeActiveSceneViewportHost((host) => {
    stopStore?.()
    viewportHost = host
    store = host?.getStore() ?? null
    commandBus = host?.getCommandBus() ?? null
    stopStore = store?.subscribe(sync) ?? null
    sync()
  })
})
onBeforeUnmount(() => {
  stopStore?.()
  stopHost?.()
  viewportHost = null
})
</script>

<style scoped lang="scss">
.three-map-panel {
  padding: 12px;
  color: #d7e2ea;
}
.three-map-panel__header,
.three-map-panel__group {
  display: grid;
  gap: 10px;
}
.three-map-panel__header {
  padding-bottom: 12px;
}
.three-map-panel label {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  font-size: 12px;
}
.three-map-panel__list-item {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 8px;
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: 4px;
}
.three-map-panel__list-item--stack {
  flex-direction: column;
  align-items: stretch;
}
.three-map-panel__pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.three-map-panel__vector {
  display: grid;
  grid-template-columns: 72px repeat(3, minmax(0, 1fr));
  gap: 4px;
  align-items: center;
  font-size: 12px;
}
</style>
