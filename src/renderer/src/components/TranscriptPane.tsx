import { useEffect, useRef, useState } from 'react'
import type { Lang, ListenLang, TranscriptSegment, TranscriptView } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { isNearBottom, transcriptLines } from '@shared/transcriptView'
import { EllipsisIcon } from './icons'

/** S20-8⑧: ペインメニューへ渡すセグメントのコピー用テキスト */
export type SegmentMenuPayload = { original: string; full: string }

/**
 * 発言ログ。表示行の決定はテスト済みの純ロジック(@shared/transcriptView, SPECS.md §S3 v2)に
 * 委譲し、ここでは描画のみ行う。ビューは言語名固定ではなく
 * 「併記(原文+訳)/ 原文 / 相手(相手の言語のみ)/ 自分(自分の言語のみ)」の一般表記。
 */
export function TranscriptPane({
  segments,
  meetingLang,
  myLang,
  onPaneMenu
}: {
  segments: TranscriptSegment[]
  meetingLang: ListenLang
  myLang: Lang
  /** S20-8⑧⑨: ペインメニュー(右クリック=どこでも/ヘッダ「…」=左クリック)。segment=カーソル直下 */
  onPaneMenu: (segment?: SegmentMenuPayload) => void
}): React.JSX.Element {
  const [view, setView] = useState<TranscriptView>('both')
  const [followBottom, setFollowBottom] = useState(true)
  const segmentsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!followBottom || !segmentsRef.current) return
    segmentsRef.current.scrollTop = segmentsRef.current.scrollHeight
  }, [segments, followBottom])

  const jumpToLatest = (): void => {
    const container = segmentsRef.current
    if (container) container.scrollTop = container.scrollHeight
    setFollowBottom(true)
  }

  const views: Array<{ key: TranscriptView; label: string; title: string }> = [
    { key: 'both', label: '併記', title: '原文と訳を並べて表示' },
    { key: 'original', label: '原文', title: '発話された言語のまま表示' },
    {
      key: 'meeting',
      label: '相手',
      title: `相手の言語のみ表示(${meetingLang === 'auto' ? '自動判定' : LANG_LABEL[meetingLang]})`
    },
    { key: 'mine', label: '自分', title: `自分の言語のみ表示(${LANG_LABEL[myLang]})` }
  ]

  const renderLines = (s: TranscriptSegment): React.JSX.Element => (
    <>
      {transcriptLines(s, view, { meetingLang, myLang }).map((line, i) =>
        line.text === null ? (
          <div key={i} className="pending" title="訳を生成中…">
            ({line.lang === 'unknown' ? '訳' : `${LANG_LABEL[line.lang]}訳`}を生成中…)
          </div>
        ) : (
          <div key={i} className={`${line.lang} ${s.isFinal ? '' : 'partial-line'}`}>
            {line.text}
          </div>
        )
      )}
    </>
  )

  return (
    <section className="pane listen">
      <div className="pane-head">
        <h2>発言ログ</h2>
        <div className="pane-head-actions">
          <div className="view-toggle">
            {views.map((v) => (
              <button
                key={v.key}
                title={v.title}
                className={view === v.key ? 'active' : ''}
                onClick={() => setView(v.key)}
              >
                {v.label}
              </button>
            ))}
          </div>
          {/* S20-8⑨: ペインの操作(右クリックと同一メニューへの左クリック経路) */}
          <button
            className="icon-btn"
            title="発言ログの操作(すべてコピー・書き出し・設定)"
            onClick={() => onPaneMenu()}
          >
            <EllipsisIcon />
          </button>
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
          // S20-8⑧: 空白部でも無反応にしない(ペイン+グローバル項目のメニュー)。
          // テキスト選択中はグローバルの標準「コピー」メニュー(main)に譲る
          if (window.getSelection()?.toString()) return
          onPaneMenu()
        }}
      >
        {segments.length === 0 && (
          <p className="empty">
            「● 開始」で聞き取りを始めます。相手の発話は自動で言語判定され、原文+訳の併記で流れます。
          </p>
        )}
        {segments.map((s) => (
          <div
            key={s.id}
            className={`segment ${s.isFinal ? 'final' : 'partial'}`}
            onContextMenu={(ev) => {
              // S20-8⑧: セグメント上=オブジェクト項目つきの3層メニュー。
              // テキスト選択中はグローバルの標準「コピー」メニュー(main)に譲る
              if (window.getSelection()?.toString()) return
              ev.stopPropagation()
              const translations = Object.values(s.translations ?? {}).filter(Boolean)
              onPaneMenu({
                original: s.text,
                full: [`${s.speaker}: ${s.text}`, ...translations].join('\n')
              })
            }}
          >
            <span className={`speaker ${s.speaker === 'me' ? 'me' : ''}`}>
              {s.speaker === 'me' ? '🎙 me' : s.speaker}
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
