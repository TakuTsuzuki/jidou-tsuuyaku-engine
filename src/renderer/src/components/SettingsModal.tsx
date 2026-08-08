import { useEffect, useState } from 'react'
import type { InkdownStatus, PttKey, SafeSettings, SettingsPatch } from '@shared/types'
import { PTT_KEY_LABEL } from '@shared/types'
import { formatGlossary, parseGlossary } from '@shared/brief'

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
  const [cartesiaKeyDraft, setCartesiaKeyDraft] = useState('')
  const [glossaryText, setGlossaryText] = useState('')
  const [saved, setSaved] = useState(false)
  const [inkdown, setInkdown] = useState<InkdownStatus | null>(null)

  useEffect(() => {
    void window.cockpit?.getSettings().then((loaded) => {
      if (!loaded) return
      setS(loaded)
      setGlossaryText(formatGlossary(loaded.meetingBrief.glossary))
    })
    void window.cockpit?.getInkdownStatus().then((st) => st && setInkdown(st))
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

  const save = async (): Promise<void> => {
    const keyPatch: SettingsPatch = {}
    if (openaiKeyDraft.trim()) keyPatch.openaiApiKey = openaiKeyDraft.trim()
    if (cartesiaKeyDraft.trim()) keyPatch.cartesiaApiKey = cartesiaKeyDraft.trim()
    const result = await window.cockpit?.saveSettings({ ...patch, ...keyPatch })
    if (result) {
      setS(result)
      onSaved?.(result)
    }
    setPatch({})
    setOpenaiKeyDraft('')
    setCartesiaKeyDraft('')
    setSaved(true)
  }

  if (!s) return <div className="modal-backdrop" onClick={onClose} />

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>設定</h3>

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
        <label className="settings-row">
          <span>
            Cartesia
            <small>S16: 自前同時通訳(simul)の低遅延ストリーミングTTSに使用。未設定ならOpenAI TTSで縮退</small>
          </span>
          <input
            type="password"
            value={cartesiaKeyDraft}
            placeholder={s.hasCartesiaKey ? '設定済み(変更する場合のみ入力)' : '未設定'}
            autoComplete="off"
            onChange={(e) => {
              setCartesiaKeyDraft(e.target.value)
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

        <h4>同時通訳</h4>
        <label className="settings-row">
          <span>
            区切り待ち(秒)
            <small>長いほど発話がまとまってから訳され精度が上がる(訳の開始は遅れる)。0で無効</small>
          </span>
          <span className="folder-picker">
            <input
              type="range"
              min={0}
              max={5}
              step={0.25}
              value={s.liveHoldSec}
              onChange={(e) => set('liveHoldSec', Number(e.target.value))}
            />
            <code>{s.liveHoldSec.toFixed(2)}</code>
          </span>
        </label>
        <label className="settings-row">
          <span>
            ミックス音量: 自分の生声
            <small>同時通訳モードで相手に届く原声の大きさ(0=AI音声のみ)</small>
          </span>
          <span className="folder-picker">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={s.mixOriginalGain}
              onChange={(e) => set('mixOriginalGain', Number(e.target.value))}
            />
            <code>{s.mixOriginalGain.toFixed(2)}</code>
          </span>
        </label>
        <label className="settings-row">
          <span>
            ミックス音量: 翻訳AI音声
            <small>相手に届くAI音声の大きさ(0=生声のみ)</small>
          </span>
          <span className="folder-picker">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={s.mixTranslatedGain}
              onChange={(e) => set('mixTranslatedGain', Number(e.target.value))}
            />
            <code>{s.mixTranslatedGain.toFixed(2)}</code>
          </span>
        </label>
        <h4>発話(Speak)</h4>
        <label className="settings-row">
          <span>TTSエンジン</span>
          <select
            value={s.ttsProvider}
            onChange={(e) => set('ttsProvider', e.target.value as SafeSettings['ttsProvider'])}
          >
            <option value="auto">自動(OpenAIキーがあればOpenAI、なければローカル)</option>
            <option value="openai">OpenAI TTS</option>
            <option value="say">ローカル(macOS say・キー不要)</option>
          </select>
        </label>
        <label className="settings-row">
          <span>
            通訳AIの声
            <small>S8-15: simulエンジンのTTS話者。標準(realtime)エンジンはAPI制約により声を固定できません(文ごとに変わる)</small>
          </span>
          <select
            value={s.interpreterVoice}
            onChange={(e) => set('interpreterVoice', e.target.value)}
          >
            {['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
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
