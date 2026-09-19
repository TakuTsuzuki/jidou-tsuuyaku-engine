import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { config } from '../src/main/config'
import { type AudioStatus } from '../src/main/audioPlan'
import { selectPhysical } from '../src/main/audioRoute'
import { isPhysicalCaptureDevice } from '../src/shared/micResolve'
import { audioStatus, resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock, voiceAgentStarts } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import { resolveCaptureDeviceName } from '../src/shared/micResolve'

const devices: AudioStatus['devices'] = [
  { uid: 'teams', name: 'Microsoft Teams Audio', inputs: 1, outputs: 0 },
  { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 },
  { uid: 'vmic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
]

beforeEach(() => {
  process.env.OPENAI_API_KEY = 'test-key'
  resetAudioSetupMock()
  resetLlmMock({ local: false })
  resetRealtimeMock()
  resetSettingsMock()
  resetVoiceAgentMock()
})

afterEach(() => {
  cleanupSpeakControllers()
  delete process.env.OPENAI_API_KEY
  vi.clearAllMocks()
})

describe('S7-18/S8-10: live実マイク解決', () => {
  it('列挙順と既定入力でTeams Audioが先でも物理マイクからlive取込を始める', async () => {
    audioStatus.mockResolvedValueOnce({
      defaultInput: 'teams',
      defaultOutput: 'speaker',
      devices
    })
    const { controller } = makeSpeakController()

    await controller.startLive()

    expect(voiceAgentStarts).toHaveBeenCalledWith('MacBook Pro Microphone', sessions[0])
  })

  it('S4-3/S7-14/S8-10: 同一デバイス表で逐次・live・復元が同じ非物理除外判断をする', async () => {
    const sequential = resolveCaptureDeviceName(
      devices,
      'teams',
      config.virtualMic.candidates
    )
    audioStatus.mockResolvedValueOnce({
      defaultInput: 'teams',
      defaultOutput: 'speaker',
      devices
    })
    const { controller } = makeSpeakController()

    await controller.startLive()
    const live = voiceAgentStarts.mock.calls[0]?.[0]
    // 復元先の選択も同じ非物理除外を通る(保存 UID が消えている場合の fallback)
    const restore = selectPhysical(
      { defaultInput: 'vmic', defaultOutput: 'speaker', devices },
      { kind: 'open', record: { version: 1, id: 'r', restoreUID: 'gone', restoreName: 'gone' } },
      {
        maxEnterSets: 3,
        preferredPhysicalUID: null,
        findNinja: () => undefined,
        isPhysical: (device) => isPhysicalCaptureDevice(device, config.virtualMic.candidates)
      }
    )

    expect({ sequential, live, restore: restore?.uid }).toEqual({
      sequential: 'MacBook Pro Microphone',
      live: 'MacBook Pro Microphone',
      restore: 'mic'
    })
  })
})
