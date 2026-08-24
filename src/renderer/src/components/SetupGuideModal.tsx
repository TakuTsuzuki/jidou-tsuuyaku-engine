import { useState } from 'react'
import type { AppStatus, LoopbackResult, SetupSummary } from '@shared/types'
import { audioRuntimeSummary, type RuntimeSummaryState } from '@shared/audioRuntimeSummary'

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
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<SetupSummary | null>(null)
  const [diag, setDiag] = useState<LoopbackResult | 'running' | null>(null)

  // 仮想マイクの現在値はmainが公開する(セットアップ実行後はその結果が最新)
  const vmicOk = result?.vmic ?? (status ? status.virtualMicLabel != null : null)
  const check = (ok: boolean | null): string => (ok === null ? '…' : ok ? '✅' : '❌')
  const runtime = audioRuntimeSummary(status)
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
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>音声セットアップ</h3>
        <div className="modal-scroll-content">
        <p className="guide-intro">
          会議音声は<b>いま鳴っているシステム音声をそのまま取得</b>します(スピーカー・マイクの
          設定や音量は一切変更しません)。初回のみ、通訳AI音声の送出口となる仮想マイクの
          インストールが必要です(macOSの管理者パスワード1回)。
        </p>
        <ul className="guide-steps">
          <li>{check(vmicOk)} 通訳AI音声の送出口(仮想マイク)</li>
          <li>
            {runtimeMark(runtime.stt.state)} 音声認識: {runtime.stt.title}
            <small>{runtime.stt.note}</small>
          </li>
          <li>
            {runtimeMark(runtime.translation.state)} 翻訳・議事録: {runtime.translation.title}
            <small>{runtime.translation.note}</small>
          </li>
        </ul>
        <h4>ローカルモード</h4>
        <p className="guide-intro">
          <small>
            S30: 音声認識・翻訳・議事録・読み上げはすべてmacOS内蔵AIで処理します
            (追加ダウンロード不要)。議事録には<b>Apple Intelligence</b>の有効化が必要です
            (システム設定 → Apple IntelligenceとSiri)。読み上げの声質を上げるには
            システム設定 → アクセシビリティ → 読み上げコンテンツ から各言語の
            「拡張(Enhanced)/プレミアム」声を追加してください。
          </small>
        </p>
        {result?.error && <p className="open-questions">⚠︎ {result.error}</p>}
        <p className="guide-intro">
          <small>
            聞こえ方・話し方: 相手の声はいつも通り(アプリの影響なし)。自分の生声も
            実マイクからそのまま相手に届きます。<b>通訳モード(通訳キー2回タップ)の間だけ</b>
            マイクが仮想マイクへ切り替わり、生声の代わりに翻訳AI音声が相手に届きます。
            ※初回の「● 開始」時にmacOSが「システムオーディオの録音」許可を求めたら許可してください。
          </small>
        </p>
        <p className="guide-intro">
          <small>
            <b>会議アプリ側の推奨設定(1回だけ)</b>:
            Zoom/Teams/Meetのマイクを「<b>システムと同一(Same as System)</b>」にしてください。
            特定のマイクに固定されていると、通訳モードのAI音声が相手に届きません
            (自己診断がOKなのに届かない場合はこれが原因です)。スピーカー側も「システムと同一」推奨。
          </small>
        </p>
        {diag && diag !== 'running' && (
          <p className={diag === 'ok' ? 'guide-intro' : 'open-questions'}>
            {diag === 'ok' &&
              '✅ アプリ→仮想マイクの経路は正常です。届かない場合は会議アプリのマイク設定を確認してください'}
            {diag === 'no-signal' &&
              '❌ 準備完了後のテスト音を仮想マイク入力で受信できませんでした。再診断しても続く場合はドライバを再セットアップしてください'}
            {diag === 'no-device' && '❌ 仮想マイクが見つかりません(自動セットアップを実行)'}
            {diag === 'unavailable' &&
              '⚠︎ 診断処理を開始できなかったため、音声経路の正常・異常はまだ判定していません。もう一度お試しください'}
          </p>
        )}
        </div>
        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>
            閉じる
          </button>
          <button
            className="secondary"
            disabled={diag === 'running'}
            title="テストトーンを仮想マイクへ再生して受信を確認します(会議中は相手に短いピー音が聞こえます)"
            onClick={() => void runDiag()}
          >
            {diag === 'running' ? '診断中…' : 'AI音声経路を自己診断'}
          </button>
          <button className="primary" disabled={running} onClick={() => void runSetup()}>
            {running ? '実行中…' : vmicOk ? '再チェック' : '自動セットアップを実行'}
          </button>
        </div>
      </div>
    </div>
  )
}
