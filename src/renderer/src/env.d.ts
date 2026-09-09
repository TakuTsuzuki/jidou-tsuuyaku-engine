/// <reference types="vite/client" />
import type { CaptionRailApi, CockpitApi, MeetingActivityApi } from '../../preload/index'

declare global {
  interface Window {
    meetingActivity?: MeetingActivityApi
    /** preloadがcontextBridgeで公開するAPI(未ロード時undefined) */
    cockpit?: CockpitApi
    /** Least-privilege preload exposed only to the always-on-top caption surface. */
    captionRail?: CaptionRailApi
  }
}
