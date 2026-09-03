import { useEffect, useRef, useState } from 'react'
import type {
  Lang,
  ListenLang,
  TranscriptDisplayPreferences,
  TranscriptSegment
} from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { filterTranscriptSegments, isNearBottom, transcriptLines } from '@shared/transcriptView'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import { EllipsisIcon } from './icons'

/** S26-8⑧: ペインメニューへ渡すセグメントのコピー用テキスト */
export type SegmentMenuPayload = { original: string; full: string }

/**
 * 発言ログ。表示行と発話者filterの決定はテスト済みの純ロジックに委譲する。
 * 表示設定はAppが単一所有し、ここはcontrolled componentとして描画する。
 */
export function TranscriptPane({
  segments,
  meetingLang,
  myLang,
  listening,
  display,
  onDisplayChange,
  onPaneMenu
}: {
  segments: TranscriptSegment[]
  meetingLang: ListenLang
  myLang: Lang
  /** Start済みか。空ログの案内を未開始と聞き取り中で正しく分ける。 */
  listening: boolean
  display: TranscriptDisplayPreferences
  onDisplayChange: (next: TranscriptDisplayPreferences) => void
  /** S26-8⑧⑨: ペインメニュー(右クリック=どこでも/ヘッダ「…」=左クリック)。segment=カーソル直下 */
  onPaneMenu: (segment?: SegmentMenuPayload) => void
}): React.JSX.Element {
  const [followBottom, setFollowBottom] = useState(true)
  const segmentsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!followBottom || !segmentsRef.current) return
    segmentsRef.current.scrollTop = segmentsRef.current.scrollHeight
  }, [segments, display, followBottom])

  const jumpToLatest = (): void => {
    const container = segmentsRef.current
    if (container) container.scrollTop = container.scrollHeight
    setFollowBottom(true)
  }

  const visibleSegments = filterTranscriptSegments(segments, display.speakers)

  const renderLines = (s: TranscriptSegment): React.JSX.Element => (
    <>
      {transcriptLines(s, display.format, { meetingLang, myLang }).map((line, i) =>
        line.text === null ? (
          <div key={i} className="pending" title="訳を生成中…">
            ({line.lang === 'unknown' ? '訳' : `${LANG_LABEL[line.lang]}訳`}を生成中…)
          </div>
        ) : (
          <div
            key={i}
            className={`${line.lang} ${s.isFinal ? '' : 'partial-line'} ${line.provisional ? 'provisional-line' : ''}`}
          >
            {line.text}
          </div>
        )
      )}
    </>
  )

  return (
    <section className="pane listen">
      <div className="pane-head transcript-pane-head">
        <h2>発言ログ</h2>
        <div className="pane-head-actions">
          {/* S26-8⑨: ペインの操作(右クリックと同一メニューへの左クリック経路) */}
          <button
            className="icon-btn"
            title="発言ログの操作(すべてコピー・書き出し・設定)"
            onClick={() => onPaneMenu()}
          >
            <EllipsisIcon />
          </button>
        </div>
      </div>
      <div className="transcript-display-controls">
        <div className="transcript-display-control">
          <span className="transcript-display-label" aria-hidden="true">表示形式</span>
          <div className="transcript-segments" role="group" aria-label="発言ログの表示形式">
            {([
              ['translated_with_original', '訳＋原文', '訳を先に、原文を続けて表示'],
              ['original', '原文', '発話された言語のまま表示']
            ] as const).map(([format, label, title]) => (
              <button
                key={format}
                type="button"
                title={title}
                aria-pressed={display.format === format}
                className={display.format === format ? 'active' : ''}
                onClick={() => onDisplayChange({ ...display, format })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="transcript-display-control">
          <span className="transcript-display-label" aria-hidden="true">発話者</span>
          <div className="transcript-segments" role="group" aria-label="発言ログの発話者">
            {([
              ['both', '両方', '相手と自分の発言を表示'],
              ['remote', '相手のみ', '相手の発言だけを表示'],
              ['me', '自分のみ', '自分の発言だけを表示']
            ] as const).map(([speakers, label, title]) => (
              <button
                key={speakers}
                type="button"
                title={title}
                aria-pressed={display.speakers === speakers}
                className={display.speakers === speakers ? 'active' : ''}
                onClick={() => onDisplayChange({ ...display, speakers })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div
        ref={segmentsRef}
        className="segments"
        onScroll={(event) => {
          const container = event.currentTarget
          setFollowBottom(
            isNearBottom(container.scrollTop, container.scrollHeight, container.clientHeight)
          )
        }}
        onContextMenu={() => {
          // S26-8⑧: 空白部でも無反応にしない(ペイン+グローバル項目のメニュー)。
          // テキスト選択中はグローバルの標準「コピー」メニュー(main)に譲る
          if (window.getSelection()?.toString()) return
          onPaneMenu()
        }}
      >
        {visibleSegments.length === 0 && (
          <p className="empty" role="status" aria-live="polite">
            {segments.length > 0
              ? '選択した発話者の発言はまだありません。'
              : listening
              ? '聞き取り中です。音声を検出すると文字起こしがここに表示されます。最初の認識には数秒かかることがあります。'
              : '「● 開始」で聞き取りを始めます。相手の発話は自動で言語判定され、訳＋原文で流れます。'}
          </p>
        )}
        {visibleSegments.map((s) => (
          <div
            key={s.id}
            className={`segment ${s.isFinal ? 'final' : 'partial'}`}
            data-seg-id={s.id}
            data-speaker={s.speaker === 'me' ? 'me' : 'remote'}
            data-final={s.isFinal ? '1' : '0'}
            onContextMenu={(ev) => {
              // S26-8⑧: セグメント上=オブジェクト項目つきの3層メニュー。
              // テキスト選択中はグローバルの標準「コピー」メニュー(main)に譲る
              if (window.getSelection()?.toString()) return
              ev.stopPropagation()
              const translations = Object.values(s.translations ?? {}).filter(Boolean)
              onPaneMenu({
                original: s.text,
                full: [`${displaySpeakerLabel(s.speaker)}: ${s.text}`, ...translations].join('\n')
              })
            }}
          >
            <span className={`speaker ${s.speaker === 'me' ? 'me' : ''}`}>
              {s.speaker === 'me' ? '🎙 自分' : displaySpeakerLabel(s.speaker)}
            </span>
            <div className="seg-body">{renderLines(s)}</div>
          </div>
        ))}
      </div>
      {!followBottom && (
        <button className="jump-latest" onClick={jumpToLatest} title="最新の発言へ移動" aria-label="最新の発言へ移動">
          ↓
        </button>
      )}
    </section>
  )
}
