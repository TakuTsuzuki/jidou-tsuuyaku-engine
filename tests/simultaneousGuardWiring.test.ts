/**
 * AP-103: 「押せる表示」と「開始ゲート」の正本が再び分かれないことを、配線で固定する。
 * 意味: どれか 1 本でも外れると、スイッチは押せる見た目のまま押しても切り替わらない事故に戻る。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (relative: string): string => readFileSync(join(__dirname, '..', 'src', relative), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe('AP-103 同時通訳スイッチの有効表示と開始ゲートの配線', () => {
  it('HeaderBar はスイッチの表示を status.simultaneousGuard 込みで導出する', () => {
    expect(code(src('renderer/src/components/HeaderBar.tsx'))).toMatch(
      /processingPresentation\(status\.processingState,\s*uiLanguage\.language,\s*status\.simultaneousGuard\)/
    )
  })

  it('処理状態を公開するたびに開始ゲートも再公開する(BoostRuntime.publish)', () => {
    const boost = code(src('main/runtime/BoostRuntime.ts'))
    expect(boost).toMatch(/listen\.setProcessingState\(state\)\s*\n\s*refreshTranslationGuards\(\)/)
  })

  it('言語設定の変更でも開始ゲートを再公開する(AudioRuntime)', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/languagePreferences\.subscribe\(\(\) => \{ forgetSimultaneousStartFailure\(\); publishTranslationGuards\(\) \}\)/)
    expect(audio).toMatch(/setRefreshTranslationGuards\(publishTranslationGuards\)/)
  })

  it('開始時の案内文とスイッチの注釈は同じ表(shared/translationGuard)から引く', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/listen\.announceMessage\(translationGuardText\(result\.reason, 'ja', \{ meetingActive: listen\.getStatus\(\)\.listening \}\)\)/)
    // main 側に文言の複製表を残さない(二重正本の再発防止)
    expect(audio).not.toMatch(/const messages: Record<typeof result\.reason, string>/)
    expect(code(src('shared/processingState.ts'))).toMatch(/translationGuardText\(guard\.reason, language\)/)
  })

  it('開始ゲートの判定関数は開始時と表示側で同じもの(resolveTranslationFeatureAvailability)', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/export function simultaneousGuardPreview\(\)/)
    expect(audio).toMatch(/const gate = resolveTranslationFeatureAvailability\('simultaneous'/)
    expect(code(src('main/language/translationFeatureStart.ts'))).toMatch(/resolveTranslationFeatureAvailability\(/)
  })
})

describe('AP-103 押せない理由は常時表示し、言語ペア由来なら相手言語の選択へ導く', () => {
  it('HeaderBar は理由を理由専用行に描画し、select_other_language のときだけ導線ボタンを出す', () => {
    const header = code(src('renderer/src/components/HeaderBar.tsx'))
    expect(header).toMatch(/className="simultaneous-guard"/)
    expect(header).toMatch(/processing\.simultaneousReason/)
    expect(header).toMatch(/simultaneousGuardAction === 'select_other_language'/)
    expect(header).toMatch(/focusOtherLanguageSelect/)
  })
  it('相手言語の select はヘッダー面で固定 id を持つ(導線の飛び先)', () => {
    const controls = code(src('renderer/src/components/language/HeaderLanguageControls.tsx'))
    expect(controls).toMatch(/id=\{surface === 'settings' \? undefined : 'header-other-language'\}/)
    expect(code(src('renderer/src/components/HeaderBar.tsx'))).toMatch(/OTHER_LANGUAGE_SELECT_ID = 'header-other-language'/)
  })

  it('監査 2026-09-29: live 喪失は経路の開始失敗の欄を通らず、成立後の停止の理由として注釈へ届く', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    const start = audio.indexOf('speak.setLiveLostListener(')
    const listener = audio.slice(start, audio.indexOf('})', audio.indexOf('simultaneousFaultStop()', start)))
    expect(listener).toMatch(/rememberSimultaneousFailure\(liveLostGuard\(reason\)\)/)
    expect(listener).not.toMatch(/lastRouteFailureReason = reason/)
    expect(listener).not.toMatch(/rememberSimultaneousStartFailure/)
  })

  it('押下後の失敗は Speak(経路理由)と coordinator(reportStartFailure)から注釈へ届き、押し直しで消える', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/speak\.setRouteFailureListener\(\(reason\) => \{ lastRouteFailureReason = reason \}\)/)
    expect(audio).toMatch(/reportStartFailure: rememberSimultaneousStartFailure/)
    expect(audio).toMatch(/if \(feature === 'simultaneous'\) forgetSimultaneousStartFailure\(\)/)
    expect(code(src('main/speak.ts'))).toMatch(/this\.onRouteFailure\?\.\(result\.reason\)/)
    expect(code(src('main/meetingProcessingMode.ts'))).toMatch(/dependencies\.reportStartFailure\?\.\(terminalFailure\)\s*\n\s*dependencies\.publishState\('off'\)/)
  })
})

describe('AP-128 逐次通訳の「押せる」表示と開始ゲートの配線', () => {
  it('押す前の判定は押下時と同じ判定関数・同じ処理経路の選び方を使う', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/export function consecutiveGuardPreview\(\)/)
    expect(audio).toMatch(/return resolveTranslationFeatureAvailability\('consecutive', pair, \{/)
    expect(audio).toMatch(/const requestedMode = consecutiveProcessingMode\(\)/)
    expect(audio).toMatch(/return startTranslationFeature\('consecutive', consecutiveProcessingMode\(\)\)/)
  })

  it('両方のゲートを 1 回の status で公開し、判定が変わったら古い拒否表示を status より先に消す', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    const publish = audio.slice(audio.indexOf('export function publishTranslationGuards'), audio.indexOf('setRefreshTranslationGuards(publishTranslationGuards)'))
    expect(publish).toMatch(/speak\.dismissStartRefusal\(\)[\s\S]*listen\.setTranslationGuards\(\{ simultaneousGuard, consecutiveGuard \}\)/)
  })

  it('押下時の拒否理由は発話アシストまで届く(speak の結果 not_started に載る)', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/if \(!availability\.available\) return \{ ready: false, guard: availability \}/)
    const speak = code(src('main/speak.ts'))
    expect(speak).toMatch(/terminal: readiness\.guard \? \{ kind: 'not_started', guard: readiness\.guard \}/)
  })

  it('NinjaMic の送出診断は合格するまで押下ごとに測り直す(一度の失敗で永久に開始できなくしない)', () => {
    const audio = code(src('main/runtime/AudioRuntime.ts'))
    expect(audio).toMatch(/if \(virtualMic && latestNinjaMicSelfTest !== 'ok'\)/)
  })

  it('発話アシストと発話ドックは同じ投影(consecutiveStartView)で判定する', () => {
    expect(code(src('renderer/src/components/SpeakingAssist.tsx'))).toMatch(/consecutiveStartView\(\{\s*state, guard: status\?\.consecutiveGuard/)
    expect(code(src('renderer/src/components/SpeakBar.tsx'))).toMatch(/consecutiveStartView\(\{ state: speakState, guard: consecutiveGuard/)
    expect(code(src('renderer/src/App.tsx'))).toMatch(/consecutiveGuard=\{status\?\.consecutiveGuard\}/)
  })
})
