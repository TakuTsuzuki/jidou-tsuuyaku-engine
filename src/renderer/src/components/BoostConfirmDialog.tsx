import { EDITION_BOOST_COST_COPY } from '@edition/renderer'
import { useEffect, useRef, useState } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'

export function BoostConfirmDialog({
  intent = 'performance',
  onConfirm,
  onClose,
  working = false
}: {
  intent?: 'performance' | 'simultaneous'
  onConfirm: (skipFutureConfirmation: boolean) => void
  onClose: () => void
  working?: boolean
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const dialogRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const [skipFutureConfirmation, setSkipFutureConfirmation] = useState(false)

  useEffect(() => {
    confirmRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !working) {
        event.preventDefault()
        onClose()
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const controls = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled])'
      ))
      if (controls.length === 0) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, working])

  return (
    <div className="boost-confirm-backdrop" onMouseDown={(event) => {
      if (!working && event.target === event.currentTarget) onClose()
    }}>
      <div ref={dialogRef} className="boost-confirm" role="dialog" aria-modal="true" aria-labelledby="boost-confirm-title">
        <span className="boost-confirm-eyebrow">{t('この会議だけ', 'This meeting only')}</span>
        <h2 id="boost-confirm-title">{intent === 'simultaneous' ? t('同時通訳を開始', 'Start live interpreting') : t('クラウドを使いますか？', 'Use cloud AI?')}</h2>
        <p className="boost-confirm-lead">{intent === 'simultaneous'
          ? t('クラウド処理へ切り替え、同時通訳を開始します。', 'Switch to cloud processing and start simultaneous interpretation.')
          : t('クラウドAIで翻訳と議事録を強化します。同時通訳は、切り替え後にオンにできます。', 'Use cloud AI for translation and meeting notes. You can turn on simultaneous interpretation afterward.')}</p>
        <ul>
          <li><strong>{t('クラウド送信', 'Cloud sharing')}</strong><span>{t('音声と会議内容をクラウドへ送信します。', 'Audio and meeting content are sent to the cloud.')}</span></li>
          <li><strong>{t('モデル学習', 'Model training')}</strong><span>{t('OpenAI APIへ送信された会議データは、既定ではAIモデルの学習に使われません。', 'Meeting data sent through the OpenAI API is not used to train models by default.')}</span></li>
          <li><strong>{t('利用料金', 'Cost')}</strong><span>{t(EDITION_BOOST_COST_COPY.ja, EDITION_BOOST_COST_COPY.en)}</span></li>
        </ul>
        <label className="boost-confirm-preference">
          <input
            type="checkbox"
            checked={skipFutureConfirmation}
            disabled={working}
            onChange={(event) => setSkipFutureConfirmation(event.target.checked)}
          />
          <span>{t('次回からこの確認を省略', 'Skip this confirmation next time')}<small>{t('あとで「設定 → 一般」から確認を戻せます。', 'You can restore it later in Settings → General.')}</small></span>
        </label>
        <div className="boost-confirm-actions">
          <button type="button" className="secondary" disabled={working} onClick={onClose}>{t('キャンセル', 'Cancel')}</button>
          <button ref={confirmRef} type="button" className="primary" disabled={working} onClick={() => onConfirm(skipFutureConfirmation)}>{working ? t('切り替え中…', 'Switching…') : intent === 'simultaneous' ? t('同時通訳を開始', 'Start live interpreting') : t('この会議で使う', 'Use cloud')}</button>
        </div>
      </div>
    </div>
  )
}
