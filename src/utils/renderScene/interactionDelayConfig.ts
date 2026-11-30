/** 限制单次动作等待时长，避免错误存档创建长期挂起的计时任务。 */
export const MAX_INTERACTION_DELAY_MS = 60_000

export const isInteractionDelayMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 &&
  value <= MAX_INTERACTION_DELAY_MS
