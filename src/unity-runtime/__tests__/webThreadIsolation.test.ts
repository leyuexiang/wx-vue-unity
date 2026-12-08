import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebUnityTransport } from '../connection/WebUnityTransport'

const bootstrap = {
  build: { threadsRequired: true, loaderUrl: '/player.loader.js', dataUrl: '/player.data', frameworkUrl: '/player.framework.js', codeUrl: '/player.wasm' },
  art: { projectId: 'test', descriptorBase64: 'test', descriptorSha256: 'test', releaseBaseUrl: '/art/', allowedOrigins: [] },
  business: { projectName: 'test', apiBaseUrl: '/api', userId: 'test', allowedApiOrigins: [] },
}

describe('Unity native thread prerequisites', () => {
  const appendPlayer = vi.fn()
  const appendLoader = vi.fn((_script: HTMLScriptElement): void => { throw new Error('loader reached') })
  beforeEach(() => {
    vi.clearAllMocks()
    appendLoader.mockImplementation(() => { throw new Error('loader reached') })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => bootstrap }))
    // 画布已注册右键菜单拦截；模拟元素需具备浏览器事件接口，才能继续验证线程隔离前置条件。
    vi.stubGlobal('document', { baseURI: 'http://app.test/', createElement: () => ({ style: {}, remove: vi.fn(), addEventListener: vi.fn(), focus: vi.fn() }), head: { append: appendLoader } })
    vi.stubGlobal('window', { location: { origin: 'http://app.test' }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

  it('多级编辑路由中的相对播放器地址始终基于应用部署目录解析', async () => {
    // 发布在子目录且编辑器路由带多级路径时，启动接口和播放器仍定位到应用根目录。
    vi.stubEnv('BASE_URL', '/deployed/app/')
    vi.stubGlobal('crossOriginIsolated', true)
    vi.stubGlobal('document', { ...document, baseURI: 'http://app.test/deployed/app/sceneEdit/nested?id=1' })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      ...bootstrap, build: { ...bootstrap.build, loaderUrl: './unity-web/player/Build/player.loader.js',
        dataUrl: './unity-web/player/Build/player.data', frameworkUrl: './unity-web/player/Build/player.framework.js',
        codeUrl: './unity-web/player/Build/player.wasm' },
    }) })
    vi.stubGlobal('fetch', fetchMock)
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, './unity-runtime/bootstrap')
    await expect(transport.connect()).rejects.toThrow('loader reached')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://app.test/deployed/app/unity-runtime/bootstrap')
    expect(appendLoader.mock.calls[0]?.[0].src).toBe('http://app.test/deployed/app/unity-web/player/Build/player.loader.js')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('reports missing page isolation before downloading the player', async () => {
    vi.stubGlobal('crossOriginIsolated', false)
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap')
    await expect(transport.connect()).rejects.toThrow('COOP: same-origin')
    expect(appendPlayer).not.toHaveBeenCalled()
    expect(appendLoader).not.toHaveBeenCalled()
  })

  it('reports unavailable shared memory even when the page claims isolation', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    vi.stubGlobal('SharedArrayBuffer', undefined)
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap')
    await expect(transport.connect()).rejects.toThrow('跨源隔离')
    expect(appendLoader).not.toHaveBeenCalled()
  })

  it('allows the player loader when isolated shared memory is available', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap')
    await expect(transport.connect()).rejects.toThrow('loader reached')
    expect(appendPlayer).toHaveBeenCalledOnce()
    expect(appendLoader).toHaveBeenCalledOnce()
  })

  it('loads a cross-origin pthread framework without credentials and releases its page-owned URL', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const frameworkUrl = 'https://player.test/player.framework.js'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...bootstrap, build: { ...bootstrap.build, frameworkUrl } }) })
      .mockResolvedValueOnce({ ok: true, text: async () => '// test pthread framework' })
    vi.stubGlobal('fetch', fetchMock)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:http://app.test/framework')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap')
      await expect(transport.connect()).rejects.toThrow('loader reached')
      expect(fetchMock).toHaveBeenNthCalledWith(2, frameworkUrl, { credentials: 'omit', cache: 'no-store' })
      expect(create).toHaveBeenCalledOnce()
      await transport.disconnect()
      expect(revoke).toHaveBeenCalledWith('blob:http://app.test/framework')
    } finally { create.mockRestore(); revoke.mockRestore() }
  })

  it('预览在播放器创建期间关闭时等待唯一实例退出，并合并重复断开', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    let finishCreating!: (player: { SendMessage: () => void; Quit: () => Promise<void> }) => void
    let finishQuitting!: () => void
    const quit = vi.fn(() => new Promise<void>((resolve) => { finishQuitting = resolve }))
    const create = vi.fn(() => new Promise<{ SendMessage: () => void; Quit: () => Promise<void> }>((resolve) => {
      finishCreating = resolve
    }))
    vi.stubGlobal('window', { ...window, setTimeout, clearTimeout, createUnityInstance: create })
    appendLoader.mockImplementation((script) => { script.onload?.(new Event('load')) })
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap')
    const connection = expect(transport.connect()).rejects.toThrow('Unity Web 页面已关闭')
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())

    // 原生创建尚未完成，关闭任务应保持等待；重复清理必须共享同一个退出任务。
    const first = transport.disconnect()
    const second = transport.disconnect()
    expect(second).toBe(first)
    expect(quit).not.toHaveBeenCalled()
    finishCreating({ SendMessage: vi.fn(), Quit: quit })
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce())
    finishQuitting()
    await Promise.all([first, connection])
    expect(quit).toHaveBeenCalledOnce()
  })

  it.each([
    { hide: true, failure: false, expected: '' },
    { hide: false, failure: false, expected: 'Unity Web 启动：preparing-native-manifest' },
    { hide: true, failure: true, expected: '' },
  ])('播放器构建完成后的启动提示与错误处理（隐藏 $hide，失败 $failure）', async ({ hide, failure, expected }) => {
    vi.stubGlobal('crossOriginIsolated', true)
    let status = 'preparing-native-manifest'
    let reportProgress: ((progress: number) => void) | undefined
    const onStatus = vi.fn()
    const onBuildProgress = vi.fn()
    const configureBusiness = vi.fn()
    const canvas = Object.assign(new EventTarget(), {
      style: {}, remove: vi.fn(), jtyfBusinessChannelTarget: '',
      jtyfArtStartup: { getStatus: () => ({ sessionId: 'test', status }), submit: vi.fn(), configureBusiness, cancel: vi.fn() },
    })
    vi.stubGlobal('document', { ...document, createElement: (tag: string) => tag === 'canvas' ? canvas : { remove: vi.fn() } })
    vi.stubGlobal('window', { ...window, setTimeout, clearTimeout, createUnityInstance: async (
      _canvas: HTMLCanvasElement, _config: object, progress?: (value: number) => void,
    ) => {
      reportProgress = progress
      progress?.(0)
      progress?.(0.42)
      progress?.(0.424)
      progress?.(0.2)
      progress?.(Number.NaN)
      progress?.(1)
      return { SendMessage: vi.fn(), Quit: vi.fn().mockResolvedValue(undefined) }
    } })
    appendLoader.mockImplementation((script) => { script.onload?.(new Event('load')) })
    const transport = new WebUnityTransport({ append: appendPlayer } as unknown as HTMLElement, '/bootstrap', onStatus,
      { hideBusinessStartupStatus: hide, onBuildProgress })
    const connection = transport.connect()
    // 保留早期拒绝处理，在断言失败时也能清理尚未结束的连接。
    void connection.catch(() => undefined)

    try {
      await vi.waitFor(() => expect(configureBusiness).toHaveBeenCalledOnce())
      expect(onStatus).toHaveBeenCalledWith('加载 Unity Web 构建 100%')
      expect(onStatus).toHaveBeenLastCalledWith(expected)
      // 进度条接收真实、递增的整数刻度，业务启动期间切回无刻度动画。
      expect(onBuildProgress.mock.calls).toEqual([[undefined], [0], [42], [100], [undefined]])
      // 处理迟到的构建回调和仍在等待的业务状态，两者都不能恢复已隐藏的启动文案。
      reportProgress?.(1)
      canvas.dispatchEvent(new Event('jtyf-art-startup-status'))
      expect(onBuildProgress).toHaveBeenCalledTimes(5)
      if (hide) expect(onStatus).toHaveBeenLastCalledWith('')

      status = failure ? 'native-manifest-failed' : 'business-ready'
      if (!failure) canvas.jtyfBusinessChannelTarget = 'BusinessChannel'
      canvas.dispatchEvent(new Event('jtyf-art-startup-status'))
      if (failure) await expect(connection).rejects.toThrow('Unity Web 启动失败：native-manifest-failed')
      else await expect(connection).resolves.toBeUndefined()
    } finally {
      await transport.disconnect()
    }
  })
})
