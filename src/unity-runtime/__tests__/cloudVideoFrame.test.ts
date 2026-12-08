import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitForCloudVideoFrame } from '../connection/waitForCloudVideoFrame'

describe('云渲染启动遮罩等待首帧', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const createVideo = () => {
    const requestVideoFrameCallback = vi.fn<(callback: VideoFrameRequestCallback) => number>().mockReturnValue(1)
    const cancelVideoFrameCallback = vi.fn()
    const video = Object.assign(new EventTarget(), {
      requestVideoFrameCallback, cancelVideoFrameCallback,
      // 即使云端启动画面已经缓冲，也需要等待场景回执之后的新帧。
      HAVE_CURRENT_DATA: 2, readyState: 2,
    })
    return { element: video as unknown as HTMLVideoElement, requestVideoFrameCallback, cancelVideoFrameCallback }
  }

  it('已有视频内容时仍等待新帧，收到后清理超时计时器', async () => {
    const video = createVideo()
    const ready = vi.fn()
    const result = waitForCloudVideoFrame(video.element, new AbortController().signal).then(ready)
    await vi.advanceTimersByTimeAsync(100)
    expect(ready).not.toHaveBeenCalled()

    // 浏览器可能先交付仍在缓冲的启动画面。能识别采集时间时继续等待场景帧。
    video.requestVideoFrameCallback.mock.calls[0]![0](performance.now(), { captureTime: -1 } as VideoFrameCallbackMetadata)
    expect(video.requestVideoFrameCallback).toHaveBeenCalledTimes(2)
    expect(ready).not.toHaveBeenCalled()

    const now = performance.now()
    video.requestVideoFrameCallback.mock.calls[1]![0](now, { captureTime: now } as VideoFrameCallbackMetadata)
    await result
    expect(ready).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('关闭场景立即取消帧回调和超时计时器', async () => {
    const video = createVideo()
    const startup = new AbortController()
    const result = expect(waitForCloudVideoFrame(video.element, startup.signal)).rejects.toMatchObject({ name: 'AbortError' })
    startup.abort()
    await result
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('未收到视频帧时进入加载错误并清理帧回调', async () => {
    const video = createVideo()
    const result = expect(waitForCloudVideoFrame(video.element, new AbortController().signal, 100))
      .rejects.toThrow('等待云渲染场景画面超时')
    await vi.advanceTimersByTimeAsync(100)
    await result
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1)
  })

  it('旧浏览器用新的播放进度确认已有可显示画面', async () => {
    const video = Object.assign(new EventTarget(), { HAVE_CURRENT_DATA: 2, readyState: 1 })
    const ready = vi.fn()
    const result = waitForCloudVideoFrame(video as unknown as HTMLVideoElement, new AbortController().signal).then(ready)
    video.dispatchEvent(new Event('timeupdate'))
    await vi.advanceTimersByTimeAsync(100)
    expect(ready).not.toHaveBeenCalled()

    video.readyState = 2
    video.dispatchEvent(new Event('timeupdate'))
    await result
    expect(ready).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
