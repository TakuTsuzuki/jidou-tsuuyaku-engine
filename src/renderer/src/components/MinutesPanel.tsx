import type { LiveMinutes } from '@shared/types'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import { EllipsisIcon, SidebarRightIcon } from './icons'
import {
  MINUTES_DETAIL_LABEL,
  MINUTES_DETAIL_LEVELS,
  type MinutesDetail
} from '@shared/minutesDetail'

/** S21: 右パネル用にLiveMinutesをコピー可能なMarkdownへ整形する */
export function minutesToMarkdown(live: LiveMinutes): string {
  const lines: string[] = []
  if (live.currentIssue) lines.push(`## いまの論点`, live.currentIssue, '')
  if (live.overview) lines.push('## 概要', live.overview, '')
  if (live.points.length > 0) {
    lines.push(
      '## 主張',
      ...live.points.map((p) => `- ${displaySpeakerLabel(p.speaker)}: ${p.text}`),
      ''
    )
  }
  if (live.decisions.length > 0) {
    lines.push('## 決定事項', ...live.decisions.map((d) => `- ${d}`), '')
  }
  if ((live.actionItems ?? []).length > 0) {
    lines.push('## アクションアイテム', ...(live.actionItems ?? []).map((a) => `- [ ] ${a}`), '')
  }
  if (live.openQuestions.length > 0) {
    lines.push('## 未解決の問い', ...live.openQuestions.map((q) => `- ${q}`), '')
  }
  return lines.join('\n').trim()
}

/**
 * S21: 右パネル=リアルタイム議事録(DESIGN-UI-COCKPIT-V2 §2.1/§6)。
 * ライブ中は構造化議事録(いまの論点/概要/主張/決定/アクション/未解決)、
 * 閲覧モード(S26)では保存済み議事録mdをそのまま表示する。
 * 表示/非表示はヘッダーのパネルトグル(macOS標準)が担い、本体は表示のみ。
 */
export function MinutesPanel({
  live,
  viewingMinutesMd,
  viewingTitle,
  canExport,
  exporting,
  onExport,
  refreshing,
  detail,
  onDetailChange,
  onRefresh,
  onPaneMenu,
  onHide
}: {
  live: LiveMinutes | null
  /** 閲覧モード中の保存済み議事録md(null=ライブ表示) */
  viewingMinutesMd: string | null
  viewingTitle: string | null
  /** S26-8: 書き出しの直接操作(対象=議事録の上に置く。…メニューと冗長経路) */
  canExport: boolean
  exporting: boolean
  onExport: () => void
  /** S49: リアルタイム議事録を先頭から即時再生成(保存しない) */
  refreshing: boolean
  /** S49-2: ライブ議事録の記述粒度。 */
  detail: MinutesDetail
  onDetailChange: (detail: MinutesDetail) => void
  onRefresh: () => void
  /** S26-8⑧⑨: ペインメニュー(右クリック=どこでも/ヘッダ「…」=左クリック) */
  onPaneMenu: () => void
  /** パネルを閉じる(macOS原則: トグルは折りたたみ対象自身のツールバー内に置く) */
  onHide: () => void
}): React.JSX.Element {
  const viewing = viewingTitle !== null

  return (
    <aside
      className="minutes-panel pane"
      onContextMenu={() => {
        // S26-8⑧: パネル上の右クリックを無反応にしない(選択中は標準コピーに譲る)
        if (window.getSelection()?.toString()) return
        onPaneMenu()
      }}
    >
      <div className="pane-head">
        <h2>{viewing ? '保存済み議事録' : 'リアルタイム議事録'}</h2>
        <div className="panel-actions">
          {/* S49: 会議中に全体議事録を作り直す直接動線。生成のみでファイルは書かない。
              常設ボタンを増やさないため、低頻度の「コピー」は…メニューへ寄せた(S26-7の原則) */}
          {!viewing && (
            <button
              className="secondary mini"
              disabled={refreshing}
              title="発言ログの最初から最後までを参照し、議事録全体を作り直します(ファイルは保存しません)"
              onClick={onRefresh}
            >
              {refreshing ? '全体を更新中…' : '全体を更新'}
            </button>
          )}
          {!viewing && (
            <button
              className="secondary mini"
              disabled={!canExport || exporting}
              title="文字起こし全文+議事録を登録フォルダへ保存"
              onClick={onExport}
            >
              {exporting ? '書き出し中…' : '書き出す'}
            </button>
          )}
          {/* S26-8⑨: ペインの操作(右クリックと同一メニューへの左クリック経路) */}
          <button
            className="icon-btn"
            title="議事録の操作(コピー・書き出し・設定)"
            onClick={onPaneMenu}
          >
            <EllipsisIcon />
          </button>
          <button className="icon-btn" title="議事録パネルを非表示" onClick={onHide}>
            <SidebarRightIcon />
          </button>
        </div>
      </div>
      {!viewing && (
        <div className="minutes-detail-control" role="group" aria-label="議事録の記述粒度">
          {MINUTES_DETAIL_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className="minutes-detail-button"
              aria-pressed={detail === level}
              disabled={refreshing}
              title={`${MINUTES_DETAIL_LABEL[level]}な議事録として全体を再生成`}
              onClick={() => onDetailChange(level)}
            >
              {MINUTES_DETAIL_LABEL[level]}
            </button>
          ))}
        </div>
      )}
      <div className="minutes-body">
        {viewing ? (
          viewingMinutesMd ? (
            <div className="minutes-md">{viewingMinutesMd}</div>
          ) : (
            <p className="empty">この会議の議事録は保存されていません(文字起こしのみ)</p>
          )
        ) : live ? (
          <>
            {live.currentIssue && (
              <p className="current-issue">
                <span className="issue-label">いまの論点</span> {live.currentIssue}
              </p>
            )}
            {live.overview && (
              <section className="minutes-section">
                <h5>概要</h5>
                <p>{live.overview}</p>
              </section>
            )}
            {live.points.length > 0 && (
              <section className="minutes-section">
                <h5>主張</h5>
                <ul className="points">
                  {live.points.map((p, i) => (
                    <li key={i}>
                      <span className="speaker">{displaySpeakerLabel(p.speaker)}</span> {p.text}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {live.decisions.length > 0 && (
              <section className="minutes-section">
                <h5>決定事項</h5>
                <ul className="decisions-list">
                  {live.decisions.map((d, i) => (
                    <li key={i}>✅ {d}</li>
                  ))}
                </ul>
              </section>
            )}
            {(live.actionItems ?? []).length > 0 && (
              <section className="minutes-section">
                <h5>アクションアイテム</h5>
                <ul className="actions-list">
                  {(live.actionItems ?? []).map((a, i) => (
                    <li key={i}>☐ {a}</li>
                  ))}
                </ul>
              </section>
            )}
            {live.openQuestions.length > 0 && (
              <section className="minutes-section">
                <h5>未解決の問い</h5>
                <ul className="questions-list">
                  {live.openQuestions.map((q, i) => (
                    <li key={i}>❓ {q}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <p className="empty">会話が進むと「いまの論点」と要約がここに出ます</p>
        )}
      </div>
    </aside>
  )
}
