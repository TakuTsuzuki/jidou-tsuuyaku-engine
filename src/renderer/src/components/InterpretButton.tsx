import { useEffect, useRef, useState } from 'react'
import type { PttKey, SpeakState } from '@shared/types'
import { PTT_HOLD_MS, pttBadgeLabel } from '@shared/ptt'
import { InterpretMicIcon, StopIcon } from './icons'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { IPC } from '@shared/ipc'
import type { ShortcutSnapshot } from '@shared/shortcuts'
import { localizedShortcutLabel } from '../settings/shortcutLabel'

/**
 * S31-1: 逐次通訳の主コントロール(DESIGN-UI-COCKPIT-V2 §2.5改)。
 *
 * **トグルスイッチにしない**: トグルは「持続する設定/モード」の語彙で、同時通訳
 * (ONの間ずっと有効)がそれに当たる。逐次通訳は「開始→送出で1件が完成する
 * 有限のトランザクション」=アクションなので、押しボタンで表す。押し込み表現
 * (`.on`のinset)が「いま進行中」を担い、トグルには出せない時間軸を持てる。
 *
 * ラベルに「録音」を使わない: Listen中は自分の声も常時書き起こされており、
 * このボタンが始めるのは録音ではなく通訳だから(用語はS31-5で全面統一)。
 *
 * ジェスチャはキーボードと非対称でよい。マウスは狙って押すので誤爆せず
 * **シングルクリックで開始/送出**、キーは常時手が乗るためダブルタップを維持する
 * (単押しを拾うと会議中に突然生声が切れる)。押しっぱなしはどちらも
 * `PTT_HOLD_MS`で判定し、閾値だけは共有する。
 */
export function InterpretButton({
  phase,
  pttKey,
  pttReady,
  pttFallbackReady = false,
  onAction,
  onCancel,
  disabled = false,
  preparing = false,
  blockedReason
}: {
  phase: SpeakState['phase']
  pttKey: PttKey
  /** 通訳キーの監視が生きているか(false=権限なし等。バッジは⌥Spaceへ倒す) */
  pttReady: boolean
  pttFallbackReady?: boolean
  onAction?: (action: 'tap' | 'hold-start' | 'hold-end') => void
  onCancel?: () => void
  disabled?: boolean
  /**
   * S4-7: 押下を受け付け、開始を準備中(まだ収録していない)。無効にはしない
   * (無効化すると長押しの「離す」を取りこぼし、準備中の取消・確定が効かなくなる)
   */
  preparing?: boolean
  /** S4-7(AP-128): 押す前に分かる「始められない理由」。disabled と併せて渡し、title に出す(本文の常時表示は各画面) */
  blockedReason?: string
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [elapsedSec, setElapsedSec] = useState(0)
  const [shortcuts, setShortcuts] = useState<ShortcutSnapshot | null>(null)
  /** 押しっぱなし判定中/成立中のポインタ状態 */
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holdActive = useRef(false)

  useEffect(() => {
    const bridge = window.cockpit
    if (!bridge?.getShortcuts) return
    let mounted = true
    let pushed = false
    const off = bridge.on(IPC.M2R.SHORTCUTS_CHANGED, value => { pushed = true; setShortcuts(value as ShortcutSnapshot) })
    void bridge.getShortcuts().then(value => { if (mounted && !pushed) setShortcuts(value) }).catch(() => {})
    return () => { mounted = false; off() }
  }, [])

  useEffect(() => {
    if (phase !== 'recording') {
      setElapsedSec(0)
      return
    }
    const startedAt = Date.now()
    setElapsedSec(0)
    const id = setInterval(() => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)), 500)
    return () => clearInterval(id)
  }, [phase])

  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current)
      if (holdActive.current) {
        holdActive.current = false
        if (onCancel) onCancel()
        else void window.cockpit?.speakCancel()
      }
    },
    []
  )

  const send = (action: 'tap' | 'hold-start' | 'hold-end'): void => {
    if (onAction) onAction(action)
    else void window.cockpit?.speakPtt?.(action)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>): void => {
    // ポインタキャプチャで、ボタン外で離してもupを取りこぼさない(録音の出しっぱなし防止)
    e.currentTarget.setPointerCapture?.(e.pointerId)
    if (phase !== 'idle') return
    holdTimer.current = setTimeout(() => {
      holdActive.current = true
      send('hold-start')
    }, PTT_HOLD_MS)
  }

  const onPointerUp = (): void => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
    if (holdActive.current) {
      holdActive.current = false
      send('hold-end')
      return
    }
    send('tap')
  }

  const cancelPointer = (): void => {
    if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null }
    if (holdActive.current) {
      holdActive.current = false
      if (onCancel) onCancel()
      else void window.cockpit?.speakCancel()
    }
  }

  const speakBinding = shortcuts?.availability.speak === 'ready' ? shortcuts.bindings.speak : null
  const badge = shortcuts || window.cockpit?.getShortcuts ? speakBinding
    ? localizedShortcutLabel(speakBinding, t)
    : t('クリック', 'Click') : pttBadgeLabel(pttKey, pttReady, pttFallbackReady) || t('クリック', 'Click')
  const liveBlocked = phase === 'live'
  const label =
    phase === 'recording'
      ? t('話し終えたら押す', 'Press when done')
      : phase === 'translating'
        ? t('翻訳中…', 'Translating…')
        : phase === 'speaking'
          ? t('中断', 'Stop')
          : preparing
            ? t('準備しています…', 'Preparing…')
            : t('逐次通訳する', 'Interpret')
  const title = blockedReason && phase === 'idle' ? blockedReason : liveBlocked
    ? t('同時通訳中は逐次通訳を使えません（同時通訳をOFFにしてください）', 'Consecutive interpretation is unavailable while simultaneous interpretation is on.')
    : phase === 'recording'
      ? t("もう一度押すと翻訳して相手へ送ります（通訳キー: {0}）。押しっぱなしにした場合は離すと送出します", "Press again to translate and send (shortcut: {0}). If holding, release to send.", { 0: badge })
      : phase === 'speaking'
        ? t("AI音声の送出を中断します（通訳キー: {0}）", "Stop sending AI speech (shortcut: {0})", { 0: badge })
        : t("クリックで逐次通訳を開始、もう一度で相手へ送出（通訳キー: {0}）。押しっぱなしの間だけ話す操作もできます", "Click to start consecutive interpretation, then click again to send (shortcut: {0}). You can also hold while speaking.", { 0: badge })

  return (
    <button
      type="button"
      className={`interpret-btn phase-${phase}`}
      disabled={disabled || liveBlocked || phase === 'translating'}
      aria-pressed={phase === 'recording'}
      aria-busy={preparing || undefined}
      aria-label={phase === 'idle' ? `${label}. ${title}` : undefined}
      title={title}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelPointer}
      onLostPointerCapture={cancelPointer}
      onClick={event => { if (event.detail === 0) send('tap') }}
    >
      <span className="interpret-btn-icon">
        {phase === 'recording' || phase === 'speaking' ? <StopIcon /> : <InterpretMicIcon />}
      </span>
      <span className="interpret-btn-label">{label}</span>
      {phase === 'recording' ? (
        <span className="interpret-btn-badge timer">
          {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, '0')}
        </span>
      ) : (
        !liveBlocked && phase === 'idle' && !preparing && <span className="interpret-btn-badge" dir="auto">{badge}</span>
      )}
    </button>
  )
}
