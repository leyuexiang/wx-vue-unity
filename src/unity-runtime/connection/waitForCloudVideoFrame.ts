/** 场景装载与视频分属两个通道，收到场景回执后再等一帧，避免立即露出视频中缓存的启动画面。 */
export const waitForCloudVideoFrame = (
  video: HTMLVideoElement,
  signal: AbortSignal,
  timeoutMs = 15000,
): Promise<void> => new Promise((resolve, reject) => {
  signal.throwIfAborted()

  const receivedSceneAt = performance.now()
  let frameId: number | undefined
  const finish = (error?: unknown) => {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    video.removeEventListener('timeupdate', onTimeUpdate)
    if (frameId !== undefined) video.cancelVideoFrameCallback(frameId)
    if (error !== undefined) reject(error)
    else resolve()
  }
  const onAbort = () => finish(signal.reason)
  // 较旧浏览器用一次新的播放进度更新作为回退，并确认此时确实有可显示的帧。
  const onTimeUpdate = () => { if (video.readyState >= video.HAVE_CURRENT_DATA) finish() }
  const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
    // 云端采集时间与网页时钟同基准。跳过回执之后才呈现、实际却在回执之前采集的缓冲帧。
    const frameTime = metadata.captureTime ?? metadata.receiveTime
    if (frameTime !== undefined && frameTime < receivedSceneAt) {
      frameId = video.requestVideoFrameCallback(onFrame)
      return
    }
    frameId = undefined
    finish()
  }
  const timer = window.setTimeout(() => finish(new Error('等待云渲染场景画面超时')), timeoutMs)
  signal.addEventListener('abort', onAbort, { once: true })
  if (typeof video.requestVideoFrameCallback === 'function') {
    frameId = video.requestVideoFrameCallback(onFrame)
  } else {
    video.addEventListener('timeupdate', onTimeUpdate)
  }
})
