export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export const CAPTION_DEFAULT_SIZE = { width: 420, height: 520 } as const
export const CAPTION_MIN_SIZE = { width: 320, height: 180 } as const
export const CAPTION_WORK_AREA_GUTTER = 16

const finite = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.round(value) : fallback

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(Math.max(value, minimum), maximum)

/** Keep a remembered rail usable after a monitor is removed or its scale changes. */
export function clampCaptionBounds(saved: WindowBounds, workArea: WindowBounds): WindowBounds {
  const width = clamp(
    finite(saved.width, CAPTION_DEFAULT_SIZE.width),
    Math.min(CAPTION_MIN_SIZE.width, workArea.width),
    workArea.width
  )
  const height = clamp(
    finite(saved.height, CAPTION_DEFAULT_SIZE.height),
    Math.min(CAPTION_MIN_SIZE.height, workArea.height),
    workArea.height
  )
  const maximumX = width === workArea.width
    ? workArea.x
    : workArea.x + workArea.width - width - CAPTION_WORK_AREA_GUTTER
  const maximumY = height === workArea.height
    ? workArea.y
    : workArea.y + workArea.height - height - CAPTION_WORK_AREA_GUTTER
  return {
    x: clamp(finite(saved.x, maximumX), workArea.x, Math.max(workArea.x, maximumX)),
    y: clamp(finite(saved.y, workArea.y), workArea.y, Math.max(workArea.y, maximumY)),
    width,
    height
  }
}

export function defaultCaptionBounds(workArea: WindowBounds): WindowBounds {
  return clampCaptionBounds({
    x: workArea.x + workArea.width - CAPTION_DEFAULT_SIZE.width - CAPTION_WORK_AREA_GUTTER,
    y: workArea.y + Math.max(0, Math.round((workArea.height - CAPTION_DEFAULT_SIZE.height) / 2)),
    ...CAPTION_DEFAULT_SIZE
  }, workArea)
}

export function quickCaptionPlan(input: {
  listening: boolean
  captionVisible: boolean
}): { startListening: boolean; captionAction: 'show' | 'hide' } {
  return {
    startListening: !input.listening,
    captionAction: input.captionVisible ? 'hide' : 'show'
  }
}
