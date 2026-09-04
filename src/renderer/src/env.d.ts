/// <reference types="vite/client" />
import type { CaptionRailApi, CockpitApi } from '../../preload/index'

declare global {
  interface Window {
    /** preloadがcontextBridgeで公開するAPI(未ロード時undefined) */
    cockpit?: CockpitApi
    /** Least-privilege preload exposed only to the always-on-top caption surface. */
    captionRail?: CaptionRailApi
  }
}
