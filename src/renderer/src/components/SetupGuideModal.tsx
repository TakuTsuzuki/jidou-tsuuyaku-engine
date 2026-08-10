import { useEffect, useState } from 'react'
import type { AppStatus, LocalModelsStatus, SetupSummary } from '@shared/types'
import { deriveLocalDiagnostics } from '@shared/localModels'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'
import type { AudioInputInfo } from '../audio/capture'
import { hasVirtualMic } from '../audio/playback'
import { testVirtualMicLoopback, type LoopbackResult } from '../audio/diagnostics'

/**
 * セットアップ状態と自動実行(S6)。ユーザーの手作業は
 * 「インストール」ボタン+macOS管理者パスワード1回のみ。
 * S6-7: AI音声経路の自己診断(Meetのマイク固定の切り分け)もここから実行する。
 */
export function SetupGuideModal({
  status,
  devices,
  onClose
}: {
  status: AppStatus | null
  devices: AudioInputInfo[]
  onClose: () => void
}): React.JSX.Element {
  const [bh16, setBh16] = useState<boolean | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<SetupSummary | null>(null)
  const [diag, setDiag] = useState<LoopbackResult | 'running' | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelsStatus | null>(null)

  const refreshLocalModels = async (): Promise<void> => {
    const models = await window.cockpit?.getLocalModelsStatus()
    if (models) setLocalModels(models)
  }

  useEffect(() => {
    void hasVirtualMic().then(setBh16)
    void refreshLocalModels()
  }, [result])

  const bh16Ok = result?.bh16 ?? bh16
  const check = (ok: boolean | null): string => (ok === null ? '…' : ok ? '✅' : '❌')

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
      const [loopback] = await Promise.all([testVirtualMicLoopback(), refreshLocalModels()])
      setDiag(loopback)
    } catch {
      setDiag('no-signal')
    }
  }

  const localDiag = localModels ? deriveLocalDiagnostics(localModels, status) : null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>音声セットアップ</h3>
        <p className="guide-intro">
          会議音声は<b>いま鳴っているシステム音声をそのまま取得</b>します(スピーカー・マイクの
          設定や音量は一切変更しません)。初回のみ、通訳AI音声の送出口となる仮想マイクの
          インストールが必要です(macOSの管理者パスワード1回)。
        </p>
        <ul className="guide-steps">
          <li>{check(bh16Ok)} 通訳AI音声の送出口(仮想マイク)</li>
          <li>
            {check(status?.sttReady ?? null)} Whisper(音声認識): {status?.sttEngine ?? '未検出'}
          </li>
          <li>
            {check(status?.translatorReady ?? null)} 翻訳・議事録:{' '}
            {LLM_TIER_LABEL[llmTier(status?.llmLocal)].title}
            <small>{LLM_TIER_LABEL[llmTier(status?.llmLocal)].note}</small>
          </li>
        </ul>
        <h4>ローカル処理(localモード)</h4>
        {!localDiag && <p className="guide-intro">ローカル資産を確認中…</p>}
        {localDiag && (
          <ul className="guide-steps local-diagnostics">
            <li>
              LLM: llama-serverビルド {check(localDiag.llamaServerPresent)} / モデル{' '}
              {check(localDiag.llamaModelPresent)} / health{' '}
              {localDiag.llamaHealth === null ? '—' : check(localDiag.llamaHealth)}
              <small>{localDiag.usageLabel}</small>
            </li>
            <li>
              TTS: Kokoro資産 {check(localDiag.kokoroReady)}
              {localDiag.kokoroMissingCount > 0 && ` (不足${localDiag.kokoroMissingCount}件)`}
              {localDiag.kokoroMissingCount > 0 && (
                <small>⚙ 設定 → 処理モード「ローカル」からモデルを取得してください</small>
              )}
            </li>
          </ul>
        )}
        {result?.error && <p className="open-questions">⚠︎ {result.error}</p>}
        <p className="guide-intro">
          <small>
            聞こえ方・話し方: 相手の声はいつも通り(アプリの影響なし)。自分の生声も
            実マイクからそのまま相手に届きます。<b>通訳モード(録音キー2回タップ)の間だけ</b>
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
              '❌ 仮想マイクのループバックが機能していません(coreaudiod再起動またはドライバ再インストールが必要)'}
            {diag === 'no-device' && '❌ 仮想マイクが見つかりません(自動セットアップを実行)'}
          </p>
        )}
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
            {running ? '実行中…' : bh16Ok ? '再チェック' : '自動セットアップを実行'}
          </button>
        </div>
      </div>
    </div>
  )
}
