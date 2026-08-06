/// <reference types="vite/client" />
import type { CockpitApi } from '../../preload/index'

declare global {
  interface Window {
    /** preloadがcontextBridgeで公開するAPI(未ロード時undefined) */
    cockpit?: CockpitApi
  }
}
