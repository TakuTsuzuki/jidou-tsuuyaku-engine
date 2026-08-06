import { useEffect, useRef, useState } from 'react'
import type { TranscriptSegment, TranscriptView } from '@shared/types'
import { transcriptLines } from '@shared/transcriptView'

const VIEWS: Array<{ key: TranscriptView; label: string }> = [
  { key: 'bilingual', label: '日英併記' },
  { key: 'original', label: '原文' },
  { key: 'en', label: 'EN' },
  { key: 'ja', label: 'JA' }
]

/**
 * 発言ログ。表示行の決定はテスト済みの純ロジック(@shared/transcriptView, SPECS.md §S3)に委譲し、
 * ここでは描画のみ行う。「日英併記 / 原文 / EN / JA」の4ボタンでビュー切替。
 */
export function TranscriptPane({ segments }: { segments: TranscriptSegment[] }): React.JSX.Element {
  const [view, setView] = useState<TranscriptView>('bilingual')
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [segments])

  const renderLines = (s: TranscriptSegment): React.JSX.Element => (
    <>
      {transcriptLines(s, view).map((line, i) =>
        line.text === null ? (
          <div key={i} className="pending" title="訳を生成中…">
            ({line.lang === 'ja' ? '日本語訳' : line.lang === 'en' ? '英訳' : '訳'}を生成中…)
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
          {VIEWS.map((v) => (
            <button
              key={v.key}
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
            「● 開始」で聞き取りを始めます。相手の発話は自動で言語判定され、日英併記で流れます。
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
