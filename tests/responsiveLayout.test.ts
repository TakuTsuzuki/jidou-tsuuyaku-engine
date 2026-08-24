import { describe, expect, it } from 'vitest'
import type { UiLayout } from '@shared/cockpitLayout'
import { resolveResponsivePanels } from '../src/renderer/src/responsiveLayout'

const desktop: UiLayout = {
  sidebarVisible: true,
  sidebarWidth: 240,
  rightVisible: true,
  rightWidth: 320
}

describe('compact cockpit presentation', () => {
  it('starts with both desktop panels off-canvas and exposes their restore controls', () => {
    expect(resolveResponsivePanels(desktop, true, null)).toEqual({
      sidebarShown: false,
      rightShown: false,
      headerSidebarVisible: false,
      headerRightVisible: false
    })
  })

  it('opens only the requested overlay without mutating the persisted desktop layout', () => {
    const before = structuredClone(desktop)
    expect(resolveResponsivePanels(desktop, true, 'sidebar')).toMatchObject({
      sidebarShown: true,
      rightShown: false
    })
    expect(resolveResponsivePanels(desktop, true, 'right')).toMatchObject({
      sidebarShown: false,
      rightShown: true
    })
    expect(desktop).toEqual(before)
  })

  it('uses the persisted panel state unchanged outside compact presentation', () => {
    expect(resolveResponsivePanels({ ...desktop, rightVisible: false }, false, 'right')).toEqual({
      sidebarShown: true,
      rightShown: false,
      headerSidebarVisible: true,
      headerRightVisible: false
    })
  })
})
