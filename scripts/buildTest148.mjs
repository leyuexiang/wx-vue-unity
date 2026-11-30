import { readFile, writeFile, mkdir, cp } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'vite'

const source = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2).filter(value => value !== '--')
if (args.length && (args.length !== 2 || args[0] !== '--output-root')) throw new Error('参数格式：--output-root D:/指定目录')
const outputRoot = path.resolve(args[1] || 'D:/UnityProject/jtyf-dts-webgpu/artifacts/Builds/latest/frontend-production')
// 此入口专用于当前项目的 148 环境，构建和缓存统一遵守 D 盘存储约定。
if (!outputRoot.replaceAll('\\', '/').toLowerCase().startsWith('d:/unityproject/jtyf-dts-webgpu/artifacts/builds/latest/')) {
  throw new Error('148 网页构建必须输出到项目规定的 D 盘最新构建目录')
}
const environment = JSON.parse(await readFile(new URL('../config/test148.frontend.json', import.meta.url), 'utf8'))
// 页面与模型目录分属不同后端；禁止再次把资源读取地址误配到 9447 的旧资源接口。
if (environment.VITE_UNITY_RESOURCE_API_ORIGIN === 'https://192.168.10.148:9447') throw new Error('148 模型资源必须使用独立读取入口')
Object.assign(process.env, environment)
process.chdir(source)
await mkdir(outputRoot, { recursive: true })
await writeFile(path.join(outputRoot, 'build-environment.json'), JSON.stringify(environment, null, 2) + '\n', 'utf8')
await build({ root: source, mode: 'test148', cacheDir: path.join(outputRoot, 'cache/vite'),
  build: { outDir: path.join(outputRoot, 'candidate/dts'), copyPublicDir: false, emptyOutDir: false, reportCompressedSize: false } })
// 只交付网页与公共配置，播放器和网关沿用独立发布流程。
for (const directory of ['config', 'images']) {
  await cp(path.join(source, 'public', directory), path.join(outputRoot, 'candidate/dts', directory), { recursive: true })
}
