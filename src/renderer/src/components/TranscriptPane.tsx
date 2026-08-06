import { useEffect, useRef, useState } from 'react'
import type { Lang, ListenLang, TranscriptSegment, TranscriptView } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { transcriptLines } from '@shared/transcriptView'

/**
 * 発言ログ。表示行の決定はテスト済みの純ロジック(@shared/transcriptView, SPECS.md §S3 v2)に
 * 委譲し、ここでは描画のみ行う。ビューは言語名固定ではなく
 * 「併記(原文+訳)/ 原文 / 相手(相手の言語のみ)/ 自分(自分の言語のみ)」の一般表記。
 */
export function TranscriptPane({
  segments,
  meetingLang,
  myLang
}: {
  segments: TranscriptSegment[]
  meetingLang: ListenLang
  myLang: Lang
}): React.JSX.Element {
  const [view, setView] = useState<TranscriptView>('both')
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [segments])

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
      </div>
      <div className="segments">
        {segments.length === 0 && (
          <p className="empty">
            「● 開始」で聞き取りを始めます。相手の発話は自動で言語判定され、原文+訳の併記で流れます。
          </p>
        )}
        {segments.map((s) => (
          <div key={s.id} className={`segment ${s.isFinal ? 'final' : 'partial'}`}>
            <span className={`speaker ${s.speaker === 'me' ? 'me' : ''}`}>
              {s.speaker === 'me' ? '🎙 me' : s.speaker}
            </span>
            <div className="seg-body">{renderLines(s)}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
    </section>
  )
}
