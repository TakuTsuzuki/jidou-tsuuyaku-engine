import type { Suggestion } from '@shared/types'

/** Copilotペイン: 状況サマリ+想定応答。クリックでSpeakバーへセット */
export function CopilotPane({
  suggestion,
  onPick
}: {
  suggestion: Suggestion | null
  onPick: (en: string) => void
}): React.JSX.Element {
  return (
    <section className="pane copilot">
      <h2>Copilot</h2>
      {suggestion ? (
        <>
          <p className="summary">{suggestion.situationSummary}</p>
          {suggestion.anticipatedQuestion && (
            <p className="anticipated">❓ {suggestion.anticipatedQuestion}</p>
          )}
          <ul className="replies">
            {suggestion.replies.map((r, i) => (
              <li key={i}>
                <button onClick={() => onPick(r.en)}>
                  <span className="reply-en">{r.en}</span>
                  <span className="reply-ja">{r.ja}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="empty">会話が始まると提案が表示されます</p>
      )}
    </section>
  )
}
