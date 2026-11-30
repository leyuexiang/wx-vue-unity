import { readFileSync, writeFileSync } from 'node:fs'
import earcut from 'earcut'
import polylabel from 'polylabel'
import { CHINA_PROVINCE_CENTERS, normalizeProvinceName } from '../src/scene-platform/effects/threeMap/threeMapProvince.ts'

// 仅在生成 Unity 资源时切分多边形并计算省名落点，播放器直接使用预处理结果。
const assets = new URL('../src/scene-platform/effects/threeMap/assets/', import.meta.url)
const readGeo = name => JSON.parse(readFileSync(new URL(name, assets), 'utf8')).features
const target = process.argv[2]
if (!target) throw new Error('请传入 Unity 工程 EditorThreeMap/china.bytes 的输出路径')

const chunks = []
const integer = value => { const buffer = Buffer.allocUnsafe(4); buffer.writeInt32LE(value); chunks.push(buffer) }
const number = value => { const buffer = Buffer.allocUnsafe(8); buffer.writeDoubleLE(value); chunks.push(buffer) }
const pair = ([x, y]) => {
  const buffer = Buffer.allocUnsafe(16)
  buffer.writeDoubleLE(x)
  buffer.writeDoubleLE(y, 8)
  chunks.push(buffer)
}
const string = value => { const bytes = Buffer.from(value, 'utf8'); integer(bytes.length); chunks.push(bytes) }
const polygons = feature => feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
const closedRing = points => {
  const end = points.length - 1
  return end > 0 && points[0][0] === points[end][0] && points[0][1] === points[end][1] ? points.slice(0, -1) : points
}
const mercator = ([longitude, latitude]) => [longitude * Math.PI / 180, Math.log(Math.tan((90 + latitude) * Math.PI / 360))]
const writeRing = ring => { integer(ring.length); ring.forEach(pair) }

// 用主陆块定位地名。面积在同一投影下比较，避免小岛、飞地或远离主体的岛链拉偏文字。
function ringArea(ring) {
  let area = 0
  let previous = ring.at(-1)
  for (const point of ring) {
    area += previous[0] * point[1] - point[0] * previous[1]
    previous = point
  }
  return Math.abs(area / 2)
}

integer(2)
const provinces = readGeo('china-provinces.json')
integer(provinces.length)
for (const feature of provinces) {
  const properties = feature.properties ?? {}
  const fullName = String(properties.name ?? properties.NAME ?? properties.fullname ?? properties.adcode ?? '未知区域')
  const province = normalizeProvinceName(fullName)
  string(province ?? fullName)
  string(fullName)
  pair(properties.center ?? CHINA_PROVINCE_CENTERS[province] ?? [0, 0])
  pair(CHINA_PROVINCE_CENTERS[province] ?? [0, 0])
  const featurePolygons = polygons(feature).map(polygon => polygon.map(closedRing)
    .filter(ring => ring.length > 2).map(ring => ring.map(mercator)))
    .filter(polygon => polygon.length)
  let mainIndex = -1
  let largestArea = 0
  featurePolygons.forEach((polygon, index) => {
    const area = polygon.reduce((total, ring, ringIndex) => total + ringArea(ring) * (ringIndex === 0 ? 1 : -1), 0)
    if (area > largestArea) {
      largestArea = area
      mainIndex = index
    }
  })
  // 内部极点让标签尽量远离外轮廓和孔洞，比首府坐标或经纬度矩形中心更能避开省界。
  const label = mainIndex < 0 ? [0, 0] : polylabel(featurePolygons[mainIndex], 0.00002)
  integer(mainIndex)
  pair(label)
  number(label.distance ?? 0)
  integer(featurePolygons.length)
  for (const polygon of featurePolygons) {
    integer(polygon.length)
    const flat = []
    const holes = []
    polygon.forEach((ring, index) => {
      writeRing(ring)
      if (index) holes.push(flat.length / 2)
      ring.forEach(point => flat.push(...point))
    })
    const triangles = earcut(flat, holes)
    integer(triangles.length)
    triangles.forEach(integer)
  }
}
const outline = readGeo('china-outline.json').flatMap(polygons).flat().map(closedRing)
  .filter(ring => ring.length > 2).map(ring => ring.map(mercator))
integer(outline.length)
outline.forEach(writeRing)
writeFileSync(target, Buffer.concat(chunks))
