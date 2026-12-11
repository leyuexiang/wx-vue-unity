/** 指定触发拖拽的卡片为预览，避免浏览器默认截取同一列里的其他绘制内容。 */
export function setModelCardDragImage(event: DragEvent): void {
  const card = event.currentTarget
  if (!event.dataTransfer || !(card instanceof HTMLElement)) return

  // 以卡片为坐标系计算抓取点。从缩略图和名称起拖时，鼠标都停在卡片上原来的位置。
  const { left, top, width, height } = card.getBoundingClientRect()
  const offsetX = Math.round(Math.min(width, Math.max(0, event.clientX - left)))
  const offsetY = Math.round(Math.min(height, Math.max(0, event.clientY - top)))
  event.dataTransfer.setDragImage(card, offsetX, offsetY)
}
