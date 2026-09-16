import { describe, expect, it } from 'vitest'
import {
  decideProcessingModeOnSave,
  shouldRefreshCloudHealthOnSave
} from '@shared/processingModeSave'

describe('S42-3: 設定保存時の実効モード再評価(同値保存=再試行要求)', () => {
  it('縮退中(実効local)にcloudを保存し直すと、活性回復後の実効cloudへ即時反映する', () => {
    // 旧実装の回帰: prev===savedのため何も起きず、ユーザー操作から復帰できなかった
    expect(
      decideProcessingModeOnSave({
        savedMode: 'cloud',
        prevSavedMode: 'cloud',
        desired: 'cloud',
        currentMode: 'local',
        speakIdle: true,
        envOverride: false
      })
    ).toBe('apply-now')
  })

  it('非idle中は保留し、idle境界での反映に委ねる', () => {
    expect(
      decideProcessingModeOnSave({
        savedMode: 'cloud',
        prevSavedMode: 'local',
        desired: 'cloud',
        currentMode: 'local',
        speakIdle: false,
        envOverride: false
      })
    ).toBe('pending')
  })

  it('実効も保存値も変化がなければ何もしない(保存連打でproviderを再起動しない)', () => {
    expect(
      decideProcessingModeOnSave({
        savedMode: 'cloud',
        prevSavedMode: 'cloud',
        desired: 'local', // キー無し等で活性false → 実効はlocalのまま
        currentMode: 'local',
        speakIdle: true,
        envOverride: false
      })
    ).toBe('none')
  })

  it('JIDO_PROCESSING_MODE(E2E決定性)の間はモードを動かさない', () => {
    expect(
      decideProcessingModeOnSave({
        savedMode: 'cloud',
        prevSavedMode: 'local',
        desired: 'cloud',
        currentMode: 'local',
        speakIdle: true,
        envOverride: true
      })
    ).toBe('none')
  })

  it('cloud希望の保存(同値含む)とキー変更はクラウド活性を再probeする', () => {
    // AP-94: 旧buildの保存値 'cloud' は再probeの理由にならない(Boostは会議単位=S61)
    expect(shouldRefreshCloudHealthOnSave('cloud', false)).toBe(false)
    expect(shouldRefreshCloudHealthOnSave('local', true)).toBe(true)
    expect(shouldRefreshCloudHealthOnSave('local', false)).toBe(false)
  })
})
