import type { LiveMinutes } from '@shared/types'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import { EllipsisIcon, SidebarRightIcon } from './icons'
import {
  MINUTES_DETAIL_LABEL,
  MINUTES_DETAIL_LEVELS,
  type MinutesDetail
} from '@shared/minutesDetail'
import { useUiLanguage } from '../language/UiLanguageProvider'

const MINUTES_DETAIL_LABEL_EN: Record<MinutesDetail, string> = {
  concise: 'Concise',
  standard: 'Standard',
  detailed: 'Detailed'
}

/** S21: 右パネル用にLiveMinutesをコピー可能なMarkdownへ整形する */
export function minutesToMarkdown(live: LiveMinutes, language: 'ja' | 'en' = 'ja'): string {
  const lines: string[] = []
  if (live.currentIssue) {
    const speaker = displaySpeakerLabel(live.currentIssueSpeaker ?? 'S?', language)
    lines.push(`## いまの論点`, `${live.currentIssueSpeaker ? `${speaker}: ` : ''}${live.currentIssue}`, '')
  }
  if (live.overview) lines.push('## 概要', live.overview, '')
  if (live.points.length > 0) {
    lines.push(
      '## 議題別の要点',
      ...live.points.map((p) => `- ${p.speaker ? `${displaySpeakerLabel(p.speaker, language)}: ` : ''}${p.text}`),
      ''
    )
  }
  if (live.decisions.length > 0) {
    lines.push(
      '## 決定事項',
      ...live.decisions.map((d) => `- ${displaySpeakerLabel(d.speaker, language)}: ${d.text}`),
      ''
    )
  }
  if ((live.actionItems ?? []).length > 0) {
    lines.push(
      '## アクションアイテム',
      ...(live.actionItems ?? []).map((a) => `- [ ] ${displaySpeakerLabel(a.speaker, language)}: ${a.text}`),
      ''
    )
  }
  if (live.openQuestions.length > 0) {
    lines.push(
      '## 未解決の問い',
      ...live.openQuestions.map((q) => `- ${displaySpeakerLabel(q.speaker, language)}: ${q.text}`),
      ''
    )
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
  /** S49: リアルタイム議事録を先頭から即時再構築(保存しない) */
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
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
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
        <h2>{viewing ? t('保存済み議事録', 'Saved minutes') : t('リアルタイム議事録', 'Live minutes')}</h2>
        <div className="panel-actions">
          {/* S49: 会議中に全体議事録を作り直す直接動線。生成のみでファイルは書かない。
              常設ボタンを増やさないため、低頻度の「コピー」は…メニューへ寄せた(S26-7の原則) */}
          {!viewing && (
            <button
              className="secondary mini"
              disabled={refreshing}
              title={t('発言ログの最初から最後までを参照し、根拠付き議事録を作り直します（ファイルは保存しません）', 'Rebuild evidence-backed minutes from the full transcript without saving a file')}
              onClick={onRefresh}
            >
              {refreshing ? t('全体を更新中…', 'Updating…') : t('全体を更新', 'Update all')}
            </button>
          )}
          {!viewing && (
            <button
              className="secondary mini"
              disabled={!canExport || exporting}
              title={t('文字起こし全体から議題別の詳細議事録を生成し、登録フォルダに保存してFinderで表示します', 'Generate detailed topic-based minutes from the full transcript, save them to the selected folder, and reveal the file in Finder')}
              onClick={onExport}
            >
              {exporting ? t('詳細議事録を生成中…', 'Generating detailed minutes…') : t('詳細議事録', 'Detailed minutes')}
            </button>
          )}
          {/* S26-8⑨: ペインの操作(右クリックと同一メニューへの左クリック経路) */}
          <button
            className="icon-btn"
            title={t('議事録の操作（コピー・書き出し・設定）', 'Minutes actions (copy, export, and settings)')}
            onClick={onPaneMenu}
          >
            <EllipsisIcon />
          </button>
          <button className="icon-btn" title={t('議事録パネルを非表示', 'Hide minutes panel')} onClick={onHide}>
            <SidebarRightIcon />
          </button>
        </div>
      </div>
      {!viewing && (
        <div className="minutes-detail-control" role="group" aria-label={t('議事録の記述粒度', 'Minutes detail level')}>
          {MINUTES_DETAIL_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className="minutes-detail-button"
              aria-pressed={detail === level}
              disabled={refreshing}
              title={t(`${MINUTES_DETAIL_LABEL[level]}な説明へ切り替え（会話全体の話題を保持）`, `Show the ${MINUTES_DETAIL_LABEL_EN[level].toLowerCase()} minutes projection`)}
              onClick={() => onDetailChange(level)}
            >
              {uiLanguage.language === 'ja' ? MINUTES_DETAIL_LABEL[level] : MINUTES_DETAIL_LABEL_EN[level]}
            </button>
          ))}
        </div>
      )}
      <div className="minutes-body">
        {viewing ? (
          viewingMinutesMd ? (
            <div className="minutes-md">{viewingMinutesMd}</div>
          ) : (
            <p className="empty">{t('この会議の議事録は保存されていません（文字起こしのみ）', 'No minutes were saved for this meeting (transcript only)')}</p>
          )
        ) : live ? (
          <>
            {live.currentIssue && (
              <p className="current-issue">
                <span className="issue-label">{t('いまの論点', 'Current topic')}</span>{' '}
                {live.currentIssueSpeaker && <span className="speaker">{displaySpeakerLabel(live.currentIssueSpeaker, uiLanguage.language)}</span>}{' '}
                {live.currentIssue}
              </p>
            )}
            {live.overview && (
              <section className="minutes-section">
                <h5>{t('概要', 'Overview')}</h5>
                <p>{live.overview}</p>
              </section>
            )}
            {live.points.length > 0 && (
              <section className="minutes-section">
                <h5>{t('議題別の要点', 'Topics and key points')}</h5>
                <ul className="points">
                  {live.points.map((p, i) => (
                    <li key={i}>
                      {p.speaker && <span className="speaker">{displaySpeakerLabel(p.speaker, uiLanguage.language)}</span>} {p.text}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {live.decisions.length > 0 && (
              <section className="minutes-section">
                <h5>{t('決定事項', 'Decisions')}</h5>
                <ul className="decisions-list">
                  {live.decisions.map((d, i) => (
                    <li key={i}>✅ <span className="speaker">{displaySpeakerLabel(d.speaker, uiLanguage.language)}</span> {d.text}</li>
                  ))}
                </ul>
              </section>
            )}
            {(live.actionItems ?? []).length > 0 && (
              <section className="minutes-section">
                <h5>{t('アクションアイテム', 'Action items')}</h5>
                <ul className="actions-list">
                  {(live.actionItems ?? []).map((a, i) => (
                    <li key={i}>☐ <span className="speaker">{displaySpeakerLabel(a.speaker, uiLanguage.language)}</span> {a.text}</li>
                  ))}
                </ul>
              </section>
            )}
            {live.openQuestions.length > 0 && (
              <section className="minutes-section">
                <h5>{t('未解決の問い', 'Open questions')}</h5>
                <ul className="questions-list">
                  {live.openQuestions.map((q, i) => (
                    <li key={i}>❓ <span className="speaker">{displaySpeakerLabel(q.speaker, uiLanguage.language)}</span> {q.text}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <p className="empty">{t('会話が進むと「いまの論点」と要約がここに出ます', 'The current topic and summary appear here as the conversation develops')}</p>
        )}
      </div>
    </aside>
  )
}
