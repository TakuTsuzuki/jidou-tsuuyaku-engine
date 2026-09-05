import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type {
  ProcessingMode,
  PttKey,
  SafeSettings,
  SettingsPatch
} from '@shared/types'
import { PTT_KEY_LABEL } from '@shared/types'
import { formatGlossary, parseGlossary } from '@shared/brief'
import { EditionCredentialSettings } from '@edition/renderer'
import { SettingsLanguageEditor } from './language/SettingsLanguageEditor'

const PTT_KEYS: PttKey[] = ['fn', 'rcmd', 'ropt', 'rctrl', 'none']

/** S25: 設定内の音声デバイス状態表示(読み取り専用)に使う現在値 */
export interface DeviceStatusInfo {
  /** いまアプリが実際にキャプチャしている実マイクのラベル(未確立はnull) */
  activeMicLabel: string | null
  /** システム既定入力のデバイス名 */
  systemMicLabel: string | null
  /** 検出済み仮想マイク(AI音声注入口)のラベル(未検出はnull) */
  virtualMicLabel: string | null
}

/**
 * 設定モーダル(S25 / DESIGN-UI-COCKPIT-V2 §10)。
 * 節構成: アカウント(枠) / APIキー / 通訳操作 / 会議ブリーフ / 音声デバイス / 保存。
 * APIキーの実値はmainから受け取らない(SafeSettings)。入力欄は「新しい値を入れた時だけ」
 * 差分パッチに含めて送る(空のまま保存=変更なし)。
 * S30-5: ローカルモードは全部Apple純正(追加ダウンロード不要)のためモデルDL UIは無い。
 */
export function SettingsModal({
  deviceInfo,
  focusSection,
  onClose,
  onSaved,
  onOpenGuide,
  onOpenBilling,
  billingButtonRef,
  modalRef,
  suspended = false
}: {
  deviceInfo: DeviceStatusInfo
  /** S26-8: クリッカブルステータスからの節ジャンプ(LLMバッジ→apiKey等) */
  focusSection?: 'apiKey' | 'devices' | null
  onClose: () => void
  onSaved?: (settings: SafeSettings) => void
  /** セットアップ診断(音声デバイス節から開く) */
  onOpenGuide?: () => void
  onOpenBilling: () => void
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  modalRef?: RefObject<HTMLDivElement | null>
  suspended?: boolean
}): React.JSX.Element | null {
  const [s, setS] = useState<SafeSettings | null>(null)
  const [patch, setPatch] = useState<SettingsPatch>({})
  const [openaiKeyDraft, setOpenaiKeyDraft] = useState('')
  const [glossaryText, setGlossaryText] = useState('')
  const [saved, setSaved] = useState(false)
  // mode即時保存とフッター保存は同じIPCを並行して通り得る。遅い旧応答が
  // 新しいAPIキー保存後のcloud表示をlocalへ巻き戻さないようlast-write-winsにする。
  const saveGeneration = useRef(0)
  useEffect(() => {
    void window.cockpit?.getSettings().then((loaded) => {
      if (!loaded) return
      setS(loaded)
      setGlossaryText(formatGlossary(loaded.meetingBrief.glossary))
      // S26-8: 入口(バッジ等)から指定された節へスクロール(描画後)
      if (focusSection) {
        setTimeout(
          () =>
            document
              .getElementById(`settings-${focusSection}`)
              ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
          50
        )
      }
    })
  }, [focusSection])

  useEffect(() => {
    if (suspended) return
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose, suspended])

  const set = <K extends keyof SettingsPatch>(k: K, v: SettingsPatch[K]): void => {
    setS((prev) => (prev ? { ...prev, [k]: v } : prev))
    setPatch((prev) => ({ ...prev, [k]: v }))
    setSaved(false)
  }

  const setBriefField = (field: 'agenda' | 'participants' | 'myRole', value: string): void => {
    if (!s) return
    set('meetingBrief', { ...s.meetingBrief, [field]: value })
  }

  const setMode = async (processingMode: ProcessingMode): Promise<void> => {
    const generation = ++saveGeneration.current
    setS((prev) => (prev ? { ...prev, processingMode } : prev))
    setSaved(false)
    const result = await window.cockpit?.saveSettings({ processingMode })
    if (result && generation === saveGeneration.current) {
      setS(result)
      onSaved?.(result)
      setSaved(true)
    }
  }

  const setMinutesMode = async (minutesMode: ProcessingMode): Promise<void> => {
    const generation = ++saveGeneration.current
    setS((prev) => (prev ? { ...prev, minutesMode } : prev))
    setSaved(false)
    const result = await window.cockpit?.saveSettings({ minutesMode })
    if (result && generation === saveGeneration.current) {
      setS(result)
      onSaved?.(result)
      setSaved(true)
    }
  }

  const save = async (): Promise<void> => {
    const generation = ++saveGeneration.current
    const keyPatch: SettingsPatch = {}
    if (openaiKeyDraft.trim()) keyPatch.openaiApiKey = openaiKeyDraft.trim()
    const result = await window.cockpit?.saveSettings({ ...patch, ...keyPatch })
    if (result && generation === saveGeneration.current) {
      setS(result)
      onSaved?.(result)
      setPatch({})
      setOpenaiKeyDraft('')
      setSaved(true)
    }
  }

  if (suspended) return null
  if (!s) return <div className="modal-backdrop" onClick={onClose} />

  const micFollowing =
    deviceInfo.activeMicLabel &&
    deviceInfo.systemMicLabel &&
    deviceInfo.activeMicLabel === deviceInfo.systemMicLabel

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div ref={modalRef} className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="settings-title">設定</h3>
        <div className="modal-scroll-content">

        <h4>処理モード</h4>
        <div className="settings-row">
          <span>
            音声認識・翻訳・通訳音声
            <small>通訳中の変更は現在のセッションを保ち、次のセッションから反映します</small>
          </span>
          <span className="mode-toggle">
            <label>
              <input
                type="radio"
                name="processing-mode"
                checked={s.processingMode === 'cloud'}
                onChange={() => void setMode('cloud')}
              />
              クラウド(正式版・推奨)
              <small>
                有料・最高品質(音声認識・翻訳・同時通訳)。要APIキーとインターネット。
                オフライン時は自動でローカルへ縮退します
              </small>
            </label>
            <label>
              <input
                type="radio"
                name="processing-mode"
                checked={s.processingMode === 'local'}
                onChange={() => void setMode('local')}
              />
              ローカル(ベータ)
              <small>
                無料・オフライン可・追加ダウンロード不要。クラウドが使えないときの
                フォールバックとしても動作します(同時通訳は不可)
              </small>
            </label>
          </span>
        </div>
        {s.processingMode === 'local' && (
          <p className="settings-note local-model-ready">
            ✓ すべてmacOS内蔵AI(Apple Intelligence)で処理。追加ダウンロードは不要です。
            要件を満たさない場合はヘッダーに案内が表示されます
          </p>
        )}

        <h4>議事録生成</h4>
        <div className="settings-row">
          <span>
            議事録だけの処理先
            <small>長時間会議も分割して根拠を検証します。通訳の処理モードとは独立です</small>
          </span>
          <span className="mode-toggle">
            <label>
              <input
                type="radio"
                name="minutes-mode"
                checked={s.minutesMode === 'local'}
                onChange={() => void setMinutesMode('local')}
              />
              AI議事録（ローカル・既定）
              <small>macOS内蔵AIで処理し、クラウド利用枠を消費しません</small>
            </label>
            <label>
              <input
                type="radio"
                name="minutes-mode"
                checked={s.minutesMode === 'cloud'}
                onChange={() => void setMinutesMode('cloud')}
              />
              AI議事録（クラウド・計量）
              <small>明示選択時だけ利用。Commercial版は実tokenを前払い残高から差し引きます</small>
            </label>
          </span>
        </div>

        <EditionCredentialSettings
          hasOpenaiKey={s.hasOpenaiKey}
          draft={openaiKeyDraft}
          onDraftChange={(value) => {
            setOpenaiKeyDraft(value)
            setSaved(false)
          }}
        />

        <h4>料金と利用状況</h4>
        <div className="settings-row">
          <span>
            残高、利用中のレーン、購入の反映状況
            <small>会議と議事録を続けたまま確認できます</small>
          </span>
          <button ref={billingButtonRef} className="secondary" onClick={onOpenBilling}>
            料金と利用状況を開く
          </button>
        </div>

            <h4>会議ブリーフ</h4>
            <label className="settings-row">
              <span>
                議題
                <small>議事録タイトルと通訳・翻訳の文脈に使われます</small>
              </span>
              <input
                type="text"
                value={s.meetingBrief.agenda}
                placeholder="例: 新製品の価格戦略レビュー"
                onChange={(e) => setBriefField('agenda', e.target.value)}
              />
            </label>
            <label className="settings-row">
              <span>参加者</span>
              <input
                type="text"
                value={s.meetingBrief.participants}
                placeholder="例: 山田(営業)、Smith(US本社)"
                onChange={(e) => setBriefField('participants', e.target.value)}
              />
            </label>
            <label className="settings-row">
              <span>
                用語集
                <small>「原語 = 訳語」を1行ずつ。翻訳はこの訳語を優先します</small>
              </span>
              <textarea
                rows={4}
                value={glossaryText}
                placeholder={'ACME = アクミー\nPMF = プロダクトマーケットフィット'}
                onChange={(e) => {
                  setGlossaryText(e.target.value)
                  if (!s) return
                  set('meetingBrief', { ...s.meetingBrief, glossary: parseGlossary(e.target.value) })
                }}
              />
            </label>

        <h4>通訳操作</h4>
        <label className="settings-row">
          <span>
            通訳キー(長押し/2回タップ)
            <small>
              要「入力監視」権限。⌥Spaceトグルは権限なしで常に使えます{' '}
              <button className="link" onClick={() => void window.cockpit?.openPrivacySettings()}>
                権限設定を開く
              </button>
            </small>
          </span>
          <select value={s.pttKey} onChange={(e) => set('pttKey', e.target.value as PttKey)}>
            {PTT_KEYS.map((k) => (
              <option key={k} value={k}>
                {PTT_KEY_LABEL[k]}
              </option>
            ))}
          </select>
        </label>

        {/* S25: 音声デバイスの現在状態(読み取り専用)。マイクは自動追従(S7-7/S7-18)のため
            選択UIは置かず、「いま何が使われているか」を見えるようにするだけに留める */}
        <h4 id="settings-devices">音声デバイス(自動追従の現在状態)</h4>
        <div className="settings-row">
          <span>
            自分のマイク
            <small>
              {micFollowing
                ? 'システム既定入力に追従中'
                : deviceInfo.activeMicLabel
                  ? `システム既定(${deviceInfo.systemMicLabel ?? '不明'})と異なるマイクを使用中(無音デバイスの自動回避など)`
                  : 'キャプチャ未開始(「● 開始」で自動的に接続されます)'}
            </small>
          </span>
          <code className="device-label">{deviceInfo.activeMicLabel ?? '—'}</code>
        </div>
        <div className="settings-row">
          <span>
            仮想マイク(AI音声の注入口)
            <small>通訳AI音声はこのデバイス経由で会議アプリへ届きます</small>
          </span>
          <code className={`device-label ${deviceInfo.virtualMicLabel ? '' : 'device-missing'}`}>
            {deviceInfo.virtualMicLabel ?? '⚠ 未検出(診断を実行してください)'}
          </code>
        </div>
        <label className="settings-row">
          <span>
            セットアップ診断
            <small>音声経路(仮想マイク・会議アプリのマイク設定)の状態確認と自己診断テスト</small>
          </span>
          <button className="secondary" onClick={onOpenGuide}>
            🩺 診断を開く…
          </button>
        </label>

        <h4>保存</h4>
        <label className="settings-row">
          <span>
            議事録の保存先フォルダ
            <small>未設定なら初回保存時に選択ダイアログが出ます(選択は記憶されます)</small>
          </span>
          <span className="folder-picker">
            <code className="folder-path">{s.minutesFolder || '(未設定)'}</code>
            <button
              className="secondary"
              onClick={() => {
                void window.cockpit?.chooseMinutesFolder().then((dir) => {
                  if (dir) set('minutesFolder', dir)
                })
              }}
            >
              選択…
            </button>
          </span>
        </label>
        <label className="settings-row checkbox">
          <input
            type="checkbox"
            checked={s.screenShareProtection}
            onChange={(e) => set('screenShareProtection', e.target.checked)}
          />
          <span>
            画面共有にこのアプリを映さない
            <small>
              ONの間、Zoom/Meet等の画面共有・録画にコクピットが表示されません(S22)。
              アプリ自体をデモで見せたい時だけOFFにしてください
            </small>
          </span>
        </label>

        {/* 言語検索は57件の大きな一覧になるため、APIキー・料金・通訳操作・
            音声デバイス・保存を先に確認できるよう設定本文の最後へ置く。 */}
        <SettingsLanguageEditor />
        </div>

        <div className="modal-actions">
          <span className="saved-note">{saved ? '✓ 保存しました(即時反映)' : ''}</span>
          <button className="secondary" onClick={onClose}>
            閉じる
          </button>
          <button className="primary" onClick={() => void save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
