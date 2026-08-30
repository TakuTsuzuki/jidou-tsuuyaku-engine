// Compatibility import path. The shared module is the single production owner
// because renderer/transcript/minutes consumers also persist this union.
export {
  bindSpeechTerminalOutcome,
  type PlaybackTerminalFact,
  type SpeechTerminalOutcome
} from '@shared/speechOutcome'
