/// <reference types="vite/client" />
import type { CaptionRailApi, CockpitApi, MeetingActivityApi, SpeakingAssistApi } from '../../preload/index'

declare global {
  interface Window {
    speakingAssist?: SpeakingAssistApi
    meetingActivity?: MeetingActivityApi
    /** preloadがcontextBridgeで公開するAPI(未ロード時undefined) */
    cockpit?: CockpitApi
    /** Least-privilege preload exposed only to the always-on-top caption surface. */
    captionRail?: CaptionRailApi
  }
}
