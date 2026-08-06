import type { LiveMinutes } from '@shared/types'

/**
 * リアルタイム議事録ペイン(発言ログの下)。
 * 「今のissue」「誰が何を主張しているか」「決定」「未解決」を数秒ごとに更新表示する。
 */
export function LiveMinutesPane({ live }: { live: LiveMinutes | null }): React.JSX.Element {
  return (
    <section className="pane live-minutes">
      <h2>Live Minutes</h2>
      {live ? (
        <div className="live-body">
          {live.currentIssue && (
            <p className="current-issue">
              <span className="issue-label">今のissue</span> {live.currentIssue}
            </p>
          )}
          {live.points.length > 0 && (
            <ul className="points">
              {live.points.map((p, i) => (
                <li key={i}>
                  <span className="speaker">{p.speaker}</span> {p.text}
                </li>
              ))}
            </ul>
          )}
          {live.decisions.length > 0 && (
            <p className="decisions">✅ {live.decisions.join(' / ')}</p>
          )}
          {live.openQuestions.length > 0 && (
            <p className="open-questions">❓ {live.openQuestions.join(' / ')}</p>
          )}
        </div>
      ) : (
        <p className="empty">会話が進むと「今の論点」と話者ごとの要点がここに出ます(要OpenAIキー)</p>
      )}
    </section>
  )
}
