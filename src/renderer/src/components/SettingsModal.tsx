import { useEffect, useState } from 'react'
import type { InkdownStatus, PttKey, UserSettings } from '@shared/types'
import { DEFAULT_SETTINGS, PTT_KEY_LABEL } from '@shared/types'

const PTT_KEYS: PttKey[] = ['fn', 'rcmd', 'ropt', 'rctrl', 'none']

/** 設定モーダル: APIキー・TTS・ホットキーをGUIで完結させる(.env手編集は不要) */
export function SettingsModal({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [s, setS] = useState<UserSettings>(DEFAULT_SETTINGS)
  const [saved, setSaved] = useState(false)
  const [inkdown, setInkdown] = useState<InkdownStatus | null>(null)

  useEffect(() => {
    void window.cockpit?.getSettings().then((loaded) => loaded && setS(loaded))
    void window.cockpit?.getInkdownStatus().then((st) => st && setInkdown(st))
  }, [])

  const set = <K extends keyof UserSettings>(k: K, v: UserSettings[K]): void => {
    setS((prev) => ({ ...prev, [k]: v }))
    setSaved(false)
  }

  const save = async (): Promise<void> => {
    await window.cockpit?.saveSettings(s)
    setSaved(true)
  }

  const keyField = (
    label: string,
    key: keyof Pick<UserSettings, 'openaiApiKey' | 'deepgramApiKey'>,
    hint?: string
  ): React.JSX.Element => (
    <label className="settings-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="password"
        value={s[key]}
        placeholder="未設定"
        autoComplete="off"
        onChange={(e) => set(key, e.target.value)}
      />
    </label>
  )

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>設定</h3>

        <h4>APIキー</h4>
        {keyField('OpenAI', 'openaiApiKey', 'リアルタイム通訳と高品質翻訳に使用。未設定ならローカルLLM(Ollama)へ自動フォールバック')}
        {keyField('Deepgram', 'deepgramApiKey', '任意: クラウドSTTに切り替える場合')}

        <h4>発話(Speak)</h4>
        <label className="settings-row">
          <span>TTSエンジン</span>
          <select
            value={s.ttsProvider}
            onChange={(e) => set('ttsProvider', e.target.value as UserSettings['ttsProvider'])}
          >
            <option value="auto">自動(OpenAIキーがあればOpenAI、なければローカル)</option>
            <option value="openai">OpenAI TTS</option>
            <option value="say">ローカル(macOS say・キー不要)</option>
          </select>
        </label>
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
