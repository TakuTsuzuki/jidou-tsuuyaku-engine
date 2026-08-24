import type { UiLayout } from '@shared/cockpitLayout'

export type CompactPanel = 'sidebar' | 'right' | null

export interface ResponsivePanels {
  readonly sidebarShown: boolean
  readonly rightShown: boolean
  readonly headerSidebarVisible: boolean
  readonly headerRightVisible: boolean
}

/** Compact drawers are presentation-only and never rewrite the persisted desktop layout. */
export function resolveResponsivePanels(
  layout: UiLayout,
  compactViewport: boolean,
  compactPanel: CompactPanel
): ResponsivePanels {
  if (!compactViewport) {
    return {
      sidebarShown: layout.sidebarVisible,
      rightShown: layout.rightVisible,
      headerSidebarVisible: layout.sidebarVisible,
      headerRightVisible: layout.rightVisible
    }
  }
  return {
    sidebarShown: compactPanel === 'sidebar',
    rightShown: compactPanel === 'right',
    headerSidebarVisible: false,
    headerRightVisible: false
  }
}
