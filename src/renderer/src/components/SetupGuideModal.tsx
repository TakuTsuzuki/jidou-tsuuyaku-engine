import { useEffect, useRef, useState } from 'react'
import type { AppStatus, LoopbackResult, SetupSummary } from '@shared/types'
import { audioRuntimeSummary, type RuntimeSummaryState } from '@shared/audioRuntimeSummary'
import { systemIssueText } from '@shared/uiMessages'
import { useUiLanguage } from '../language/UiLanguageProvider'

/**
 * セットアップ状態と自動実行(S6)。ユーザーの手作業は
 * 「インストール」ボタン+macOS管理者パスワード1回のみ。
 * S6-7: AI音声経路の自己診断(Meetのマイク固定の切り分け)もここから実行する。
 * S33-4b: 仮想マイクの存在確認・ループバック診断ともmain所有
 * (status.virtualMicLabel / SETUP_DIAG=runAudioSelfTest)。rendererはデバイスを列挙しない。
 */
export function SetupGuideModal({
  status,
  onClose
}: {
  status: AppStatus | null
  onClose: () => void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<SetupSummary | null>(null)
  const [diag, setDiag] = useState<LoopbackResult | 'running' | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      ))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement as HTMLElement | null
      const activeIsControl = active ? focusable.includes(active) : false
      if (event.shiftKey && (active === first || !activeIsControl)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !activeIsControl)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // 仮想マイクの現在値はmainが公開する(セットアップ実行後はその結果が最新)
  const vmicOk = result?.vmic ?? (status ? status.virtualMicLabel != null : null)
  const check = (ok: boolean | null): string => (ok === null ? '…' : ok ? '✅' : '❌')
  const runtime = audioRuntimeSummary(status, uiLanguage.language)
  const issue = result?.issue ?? status?.systemIssue
  const issueCopy = issue ? systemIssueText(issue, uiLanguage.language) : null
  const runtimeMark = (state: RuntimeSummaryState): string =>
    state === 'ready' ? '✅' : state === 'standby' ? '◯' : state === 'degraded' ? '⚠︎' : '❌'

  const runSetup = async (): Promise<void> => {
    setRunning(true)
    try {
      const r = await window.cockpit?.runSetup()
      setResult(r ?? null)
    } finally {
      setRunning(false)
    }
  }

  const runDiag = async (): Promise<void> => {
    setDiag('running')
    try {
      setDiag((await window.cockpit?.runAudioSelfTest()) ?? 'no-signal')
    } catch {
      setDiag('no-signal')
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div ref={dialogRef} className="modal" role="dialog" aria-modal="true" aria-labelledby="setup-guide-title">
        <h3 id="setup-guide-title" ref={titleRef} tabIndex={-1}>{t('音声セットアップ', 'Audio setup')}</h3>
        <div className="modal-scroll-content">
        <p className="guide-intro">
          {uiLanguage.language === 'ja' ? <>
            会議音声は<b>いま鳴っているシステム音声をそのまま取得</b>します(スピーカー・マイクの
            設定や音量は一切変更しません)。初回のみ、通訳AI音声の送出口となる仮想マイクの
            インストールが必要です(macOSの管理者パスワード1回)。
          </> : <>
            Meeting audio is captured from <b>the system audio currently playing</b>. The app never changes
            speaker or microphone settings or volume. The first setup installs a virtual microphone used only
            to send interpreted AI speech and may ask once for your macOS administrator password.
          </>}
        </p>
        <ul className="guide-steps">
          <li>{check(vmicOk)} {t('通訳AI音声の送出口(仮想マイク)', 'AI speech output (virtual microphone)')}</li>
          <li>
            {runtimeMark(runtime.stt.state)} {t('音声認識', 'Speech recognition')}: {runtime.stt.title}
            <small>{runtime.stt.note}</small>
          </li>
          <li>
            {runtimeMark(runtime.translation.state)} {t('翻訳・議事録', 'Translation & minutes')}: {runtime.translation.title}
            <small>{runtime.translation.note}</small>
          </li>
        </ul>
        <h4>{t('ローカルモード', 'On-device mode')}</h4>
        <p className="guide-intro">
          <small>
            {uiLanguage.language === 'ja' ? <>
              音声認識データは初回に自動準備し、準備後は端末内で処理します。
              翻訳・議事録・読み上げはmacOSの機能を使います。議事録には<b>Apple Intelligence</b>の有効化が必要です
              (システム設定 → Apple IntelligenceとSiri)。読み上げの声質を上げるには
              システム設定 → アクセシビリティ → 読み上げコンテンツ から各言語の
              「拡張(Enhanced)/プレミアム」声を追加してください。
            </> : <>
              Speech-recognition data is prepared automatically on first use and then processed on this Mac.
              Translation, minutes, and speech use macOS features. Minutes require <b>Apple Intelligence</b> in
              System Settings → Apple Intelligence &amp; Siri. For better speech quality, add an Enhanced or Premium
              voice for each language in System Settings → Accessibility → Spoken Content.
            </>}
          </small>
        </p>
        {issue && issueCopy && (
          <section className="setup-issue" role="alert">
            <strong>{issueCopy.summary}</strong>
            <p>{issueCopy.detail}</p>
            <details>
              <summary>{t('識別コード', 'Reference code')}</summary>
              <code>{issue.code}</code>
            </details>
          </section>
        )}
        <p className="guide-intro">
          <small>
            {uiLanguage.language === 'ja' ? <>
              聞こえ方・話し方: 相手の声はいつも通り(アプリの影響なし)。自分の生声も
              実マイクからそのまま相手に届きます。<b>通訳モード(通訳キー2回タップ)の間だけ</b>
              マイクが仮想マイクへ切り替わり、生声の代わりに翻訳AI音声が相手に届きます。
              ※初回の「● 開始」時にmacOSが「システムオーディオの録音」許可を求めたら許可してください。
            </> : <>
              Listening and speaking: the other participant sounds unchanged, and your natural voice continues
              through the physical microphone. <b>Only while interpretation is active</b> does the app route the
              virtual microphone so interpreted AI speech replaces your natural voice. Allow System Audio Recording
              when macOS asks after your first “● Start”.
            </>}
          </small>
        </p>
        <p className="guide-intro">
          <small>
            {uiLanguage.language === 'ja' ? <>
              <b>会議アプリ側の推奨設定(1回だけ)</b>:
              Zoom/Teams/Meetのマイクを「<b>システムと同一(Same as System)</b>」にしてください。
              特定のマイクに固定されていると、通訳モードのAI音声が相手に届きません
              (自己診断がOKなのに届かない場合はこれが原因です)。スピーカー側も「システムと同一」推奨。
            </> : <>
              <b>Recommended meeting-app setting (one time)</b>: set the Zoom, Teams, or Meet microphone to
              <b> Same as System</b>. A fixed microphone can prevent interpreted AI speech from reaching the other
              participant even when the self-test passes. Same as System is also recommended for speakers.
            </>}
          </small>
        </p>
        {diag && diag !== 'running' && (
          <p className={diag === 'ok' ? 'guide-intro' : 'open-questions'}>
            {diag === 'ok' &&
              t('✅ アプリ→仮想マイクの経路は正常です。届かない場合は会議アプリのマイク設定を確認してください', '✅ The app-to-virtual-microphone path is working. If audio still does not arrive, check the microphone setting in your meeting app.')}
            {diag === 'no-signal' &&
              t('❌ 準備完了後のテスト音を仮想マイク入力で受信できませんでした。再診断しても続く場合はドライバを再セットアップしてください', '❌ The virtual microphone did not receive the test tone after setup. If this continues after another test, run setup again.')}
            {diag === 'no-device' && t('❌ 仮想マイクが見つかりません(自動セットアップを実行)', '❌ The virtual microphone was not found. Run automatic setup.')}
            {diag === 'unavailable' &&
              t('⚠︎ 診断処理を開始できなかったため、音声経路の正常・異常はまだ判定していません。もう一度お試しください', '⚠︎ The diagnostic could not start, so the audio path has not been verified. Try again.')}
          </p>
        )}
        </div>
        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>
            {t('閉じる', 'Close')}
          </button>
          <button
            className="secondary"
            disabled={diag === 'running'}
            title={t('テストトーンを仮想マイクへ再生して受信を確認します(会議中は相手に短いピー音が聞こえます)', 'Play a test tone through the virtual microphone. The other participant may hear a short beep during a meeting.')}
            onClick={() => void runDiag()}
          >
            {diag === 'running' ? t('診断中…', 'Testing…') : t('AI音声経路を自己診断', 'Test AI audio path')}
          </button>
          <button className="primary" disabled={running} onClick={() => void runSetup()}>
            {running ? t('実行中…', 'Running…') : vmicOk ? t('再チェック', 'Check again') : t('自動セットアップを実行', 'Run automatic setup')}
          </button>
        </div>
      </div>
    </div>
  )
}
