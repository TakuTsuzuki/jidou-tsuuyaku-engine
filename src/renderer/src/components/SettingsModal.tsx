import { useEffect, useState } from 'react'
import type {
  InkdownStatus,
  LocalModelsProgress,
  LocalModelsStatus,
  ProcessingMode,
  PttKey,
  SafeSettings,
  SettingsPatch
} from '@shared/types'
import { PTT_KEY_LABEL } from '@shared/types'
import { formatGlossary, parseGlossary } from '@shared/brief'
import { IPC } from '@shared/ipc'
import { deriveLocalModelsProgress } from '@shared/localModels'

const PTT_KEYS: PttKey[] = ['fn', 'rcmd', 'ropt', 'rctrl', 'none']

/**
 * 設定モーダル: APIキー・TTS・ホットキー・会議ブリーフをGUIで完結させる。
 * APIキーの実値はmainから受け取らない(SafeSettings)。入力欄は「新しい値を入れた時だけ」
 * 差分パッチに含めて送る(空のまま保存=変更なし)。
 */
export function SettingsModal({
  onClose,
  onSaved,
  onOpenGuide
}: {
  onClose: () => void
  onSaved?: (settings: SafeSettings) => void
  /** セットアップ診断を開く(ヘッダーから設定内へ移設。ツールバーはシンプルに保つ) */
  onOpenGuide?: () => void
}): React.JSX.Element {
  const [s, setS] = useState<SafeSettings | null>(null)
  const [patch, setPatch] = useState<SettingsPatch>({})
  const [openaiKeyDraft, setOpenaiKeyDraft] = useState('')
  const [glossaryText, setGlossaryText] = useState('')
  const [saved, setSaved] = useState(false)
  const [inkdown, setInkdown] = useState<InkdownStatus | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelsStatus | null>(null)
  const [modelFetchError, setModelFetchError] = useState<string | null>(null)

  const refreshLocalModels = async (): Promise<void> => {
    const status = await window.cockpit?.getLocalModelsStatus()
    if (status) setLocalModels(status)
  }

  useEffect(() => {
    void window.cockpit?.getSettings().then((loaded) => {
      if (!loaded) return
      setS(loaded)
      setGlossaryText(formatGlossary(loaded.meetingBrief.glossary))
    })
    void window.cockpit?.getInkdownStatus().then((st) => st && setInkdown(st))
    void refreshLocalModels()
    const off = window.cockpit?.on(IPC.M2R.LOCAL_MODELS_PROGRESS, (payload) => {
      const progress = payload as LocalModelsProgress
      setModelFetchError(progress.error ?? null)
      setLocalModels((previous) =>
        previous
          ? {
              ...previous,
              fetching: !progress.error,
              progress,
              items: previous.items.map((item) =>
                item.id === progress.itemId &&
                !progress.error &&
                progress.receivedBytes === progress.totalBytes
                  ? { ...item, present: true }
                  : item
              )
            }
          : previous
      )
    })
    return () => {
      off?.()
    }
  }, [])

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
    setS((prev) => (prev ? { ...prev, processingMode } : prev))
    setSaved(false)
    const result = await window.cockpit?.saveSettings({ processingMode })
    if (result) {
      setS(result)
      onSaved?.(result)
      setSaved(true)
      if (processingMode === 'local') await refreshLocalModels()
    }
  }

  const fetchModels = async (): Promise<void> => {
    setModelFetchError(null)
    setLocalModels((previous) => (previous ? { ...previous, fetching: true } : previous))
    try {
      const status = await window.cockpit?.fetchLocalModels()
      if (status) setLocalModels(status)
    } catch (error) {
      setModelFetchError(error instanceof Error ? error.message : String(error))
      await refreshLocalModels()
    }
  }

  const save = async (): Promise<void> => {
    const keyPatch: SettingsPatch = {}
    if (openaiKeyDraft.trim()) keyPatch.openaiApiKey = openaiKeyDraft.trim()
    const result = await window.cockpit?.saveSettings({ ...patch, ...keyPatch })
    if (result) {
      setS(result)
      onSaved?.(result)
    }
    setPatch({})
    setOpenaiKeyDraft('')
    setSaved(true)
  }

  if (!s) return <div className="modal-backdrop" onClick={onClose} />

  const modelProgress = localModels ? deriveLocalModelsProgress(localModels) : null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>設定</h3>

        <h4>処理モード</h4>
        <div className="settings-row">
          <span>
            翻訳・議事録・通訳音声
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
              クラウド(高品質・要APIキー)
            </label>
            <label>
              <input
                type="radio"
                name="processing-mode"
                checked={s.processingMode === 'local'}
                onChange={() => void setMode('local')}
              />
              ローカル(オフライン・無料・端末内完結)
            </label>
          </span>
        </div>
        {s.processingMode === 'local' && !localModels && (
          <p className="settings-note">モデル状態を確認中…</p>
        )}
        {s.processingMode === 'local' && localModels?.ready && (
          <p className="settings-note local-model-ready">
            ✓ ローカルモデル準備済み。品質・速度は一段落ちます。
          </p>
        )}
        {s.processingMode === 'local' && localModels && !localModels.ready && (
          <div className="local-model-fetch">
            <p className="settings-note">
              モデル未取得(約2.8GB)。下のボタンで取得してください
            </p>
            <button
              className="secondary"
              disabled={localModels.fetching}
              onClick={() => void fetchModels()}
            >
              {localModels.fetching ? 'モデルを取得中…' : 'モデルを取得(約2.8GB)'}
            </button>
            {(localModels.fetching || localModels.progress) && modelProgress && (
              <div className="local-model-progress">
                <label>
                  合計 {modelProgress.totalPercent}%
                  <progress max="100" value={modelProgress.totalPercent} />
                </label>
                {modelProgress.items.map((item) => (
                  <label key={item.id}>
                    <span>{item.label}</span>
                    <span>{item.percent}%</span>
                    <progress max="100" value={item.percent} />
                  </label>
                ))}
              </div>
            )}
            {modelFetchError && <p className="open-questions">⚠︎ {modelFetchError}</p>}
          </div>
        )}

        <h4>APIキー</h4>
        <label className="settings-row">
          <span>
            OpenAI
            <small>リアルタイム通訳と高品質翻訳に使用。未設定ならローカルLLM(Ollama)へ自動フォールバック</small>
          </span>
          <input
            type="password"
            value={openaiKeyDraft}
            placeholder={s.hasOpenaiKey ? '設定済み(変更する場合のみ入力)' : '未設定'}
            autoComplete="off"
            onChange={(e) => {
              setOpenaiKeyDraft(e.target.value)
              setSaved(false)
            }}
          />
        </label>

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
            placeholder={'Epistra = エピストラ\nPMF = プロダクトマーケットフィット'}
            onChange={(e) => {
              setGlossaryText(e.target.value)
              if (!s) return
              set('meetingBrief', { ...s.meetingBrief, glossary: parseGlossary(e.target.value) })
            }}
          />
        </label>

        <h4>発話(Speak)</h4>
        <label className="settings-row">
          <span>
            録音キー(長押し/2回タップ)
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

        <h4>議事録</h4>
        <label className="settings-row">
          <span>
            保存先フォルダ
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
            checked={s.inkdownIntegration}
            disabled={!inkdown?.available}
            onChange={(e) => set('inkdownIntegration', e.target.checked)}
          />
          <span>
            アプリ連携: Inkdown
            <small>
              {inkdown?.available
                ? `ONにするとVault(${inkdown.vaultPath})の「議事録」フォルダへ保存し、Inkdownで開きます`
                : 'Inkdownが見つかりません(インストールすると連携できます)'}
            </small>
          </span>
        </label>

        <h4>トラブルシューティング</h4>
        <label className="settings-row">
          <span>
            セットアップ診断
            <small>音声経路(仮想マイク・会議アプリのマイク設定)の状態確認と自己診断テスト</small>
          </span>
          <button className="secondary" onClick={onOpenGuide}>
            🩺 診断を開く…
          </button>
        </label>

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
