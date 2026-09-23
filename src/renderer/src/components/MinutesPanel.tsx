import type { UiLanguage } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
import type { LiveMinutes, LiveMinutesItem } from '@shared/types'
import { displaySpeakerLabel, isUnknownSpeaker } from '@shared/speakerLabel'
import { EllipsisIcon, SidebarRightIcon } from './icons'
import {
  MINUTES_DETAIL_LABEL,
  MINUTES_DETAIL_LEVELS,
  type MinutesDetail
} from '@shared/minutesDetail'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { useEffect, useState } from 'react'
import { ConfirmSheet } from './ConfirmSheet'
import { minutesLinkage, type MinutesLinkage } from './minutesLinkage'

const MINUTES_DETAIL_LABEL_EN: Record<MinutesDetail, string> = {
  concise: 'Concise',
  standard: 'Standard',
  detailed: 'Detailed'
}

function actionText(item: LiveMinutesItem, language: UiLanguage): string {
  return [item.text, item.owner ? `${uiText(language, '担当', 'Owner')}: ${displaySpeakerLabel(item.owner, language)}` : '', item.deadline ? `${uiText(language, '期限', 'Due')}: ${item.deadline}` : ''].filter(Boolean).join(' · ')
}

function MinutesSources({ item }: { item: LiveMinutesItem }): React.JSX.Element | null {
  const { language, text: t } = useUiLanguage()
  if (!item.sources?.length) return null
  return <details className="minutes-sources"><summary>{t('元の発言を確認', 'View source statements')}</summary>
    {item.sources.map((source, index) => <blockquote key={`${source.segmentId}-${index}`}>
      <span className="speaker">{displaySpeakerLabel(source.speaker, language)}</span>{' '}
      <time>{`${Math.floor(source.startMs / 60000)}:${String(Math.floor(source.startMs / 1000) % 60).padStart(2, '0')}`}</time>
      <p>{source.text}</p>
    </blockquote>)}
  </details>
}

/** S21: 右パネル用にLiveMinutesをコピー可能なMarkdownへ整形する */
export function minutesToMarkdown(live: LiveMinutes, language: UiLanguage = 'ja'): string {
  const lines: string[] = []
  const t = uiText.bind(null, language)
  if (live.currentIssue) {
    // 話者を特定できないときは帰属ごと省く(記号を置かない。owner 2026-09-17)
    const speaker = live.currentIssueSpeaker && !isUnknownSpeaker(live.currentIssueSpeaker)
      ? displaySpeakerLabel(live.currentIssueSpeaker, language)
      : ''
    lines.push(`## ${t('いまの論点', 'Current topic')}`, `${speaker ? `${speaker}: ` : ''}${live.currentIssue}`, '')
  }
  if (live.overview) lines.push(`## ${t('概要', 'Overview')}`, live.overview, '')
  if (live.points.length > 0) {
    lines.push(
      `## ${t('議題別の要点', 'Topics and key points')}`,
      ...live.points.map((p) => `- ${p.speaker ? `${displaySpeakerLabel(p.speaker, language)}: ` : ''}${p.text}`),
      ''
    )
  }
  if (live.decisions.length > 0) {
    lines.push(
      `## ${t('決定事項', 'Decisions')}`,
      ...live.decisions.map((d) => `- ${displaySpeakerLabel(d.speaker, language)}: ${d.text}`),
      ''
    )
  }
  if ((live.actionItems ?? []).length > 0) {
    lines.push(
      `## ${t('アクションアイテム', 'Action items')}`,
      ...(live.actionItems ?? []).map((a) => `- [ ] ${displaySpeakerLabel(a.speaker, language)}: ${actionText(a, language)}`),
      ''
    )
  }
  if (live.openQuestions.length > 0) {
    lines.push(
      `## ${t('未解決の問い', 'Open questions')}`,
      ...live.openQuestions.map((q) => `- ${displaySpeakerLabel(q.speaker, language)}: ${q.text}`),
      ''
    )
  }
  if (live.unavailableSourceCount) lines.push(t("※ {0}件の発言は未要約です。文字起こしを確認してください。", "Note: {0} statements are not summarized. See the transcript.", { 0: live.unavailableSourceCount ?? 0 }))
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
  viewingStamp,
  canExport,
  exporting,
  onExport,
  refreshing,
  detail,
  onDetailChange,
  onRefresh,
  onPaneMenu,
  onHide,
  minutesStudioEnabled = false,
  onOpenPowerUp,
  onOpenCalendarSettings,
  exportCalendarNotice
}: {
  live: LiveMinutes | null
  /** 閲覧モード中の保存済み議事録md(null=ライブ表示) */
  viewingMinutesMd: string | null
  viewingTitle: string | null
  viewingStamp?: string | null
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
  minutesStudioEnabled?: boolean
  onOpenPowerUp?: () => void
  onOpenCalendarSettings?: () => void
  /** S73-8: 詳細議事録をカレンダーへ書いた結果・有効化の問い(ライブ表示だけ) */
  exportCalendarNotice?: React.ReactNode
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const viewing = viewingTitle !== null
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [linkage, setLinkage] = useState<MinutesLinkage>({ kind: 'unconfirmed' })

  const refreshRecord = (): void => {
    if (!viewingStamp) { setLinkage({ kind: 'unconfirmed' }); return }
    void window.cockpit?.minutesRecordGet?.(viewingStamp).then(snapshot => {
      setLinkage(minutesLinkage(snapshot))
    }).catch(() => setLinkage({ kind: 'unconfirmed' }))
  }
  useEffect(refreshRecord, [viewingStamp])

  const linkageText = linkage.kind === 'linked'
    ? t('『{0}』に紐付け済み', 'Linked to “{0}”', { 0: linkage.title })
    : linkage.kind === 'confirmed'
      ? t('確定済み', 'Confirmed')
      : t('未確定', 'Not confirmed')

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
          {viewing && (
            <button
              type="button"
              className="secondary mini"
              onClick={minutesStudioEnabled ? () => setConfirmOpen(true) : onOpenPowerUp}
            >
              {minutesStudioEnabled ? t('確定', 'Confirm') : t('パワーアップで使えます', 'Available with Power up')}
            </button>
          )}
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
      {viewing && minutesStudioEnabled && <p className="minutes-linkage-status">{linkageText}</p>}
      {!viewing && exportCalendarNotice}
      {!viewing && (
        <div className="minutes-detail-control" role="group" aria-label={t('議事録の記述粒度', 'Minutes detail level')}>
          {MINUTES_DETAIL_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className="minutes-detail-button"
              aria-pressed={detail === level}
              disabled={refreshing}
              title={t('議事録の詳しさを変更（話題は保持）', 'Change minutes detail (all topics retained)')}
              onClick={() => onDetailChange(level)}
            >
              {t(MINUTES_DETAIL_LABEL[level], MINUTES_DETAIL_LABEL_EN[level])}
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
            {live.generatedAt && <p className="minutes-updated">{t('最終更新', 'Last updated')} {new Intl.DateTimeFormat(uiLanguage.language, { hour: '2-digit', minute: '2-digit' }).format(live.generatedAt)}{refreshing ? t(' · 更新中…', ' · Updating…') : ''}</p>}
            {Boolean(live.unavailableSourceCount) && <p className="minutes-status" role="status">{t("一部の発言（{0}件）を要約できていません。文字起こしは保持されています。「全体を更新」で再試行できます。", "Some statements ({0}) could not be summarized. The transcript is preserved. Use Update all to retry.", { 0: live.unavailableSourceCount ?? 0 })}</p>}
            {!live.currentIssue && live.points.length === 0 && !live.unavailableSourceCount && <p className="empty">{t('まだ要約できる議論がありません。会話が進むと議題ごとの要点が表示されます。', 'No substantive discussion to summarize yet. Topic summaries will appear as the conversation develops.')}</p>}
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
            {live.decisions.length > 0 && (
              <section className="minutes-section">
                <h5>{t('決定事項', 'Decisions')}</h5>
                <ul className="decisions-list">
                  {live.decisions.map((d, i) => (
                    <li key={i}>✅ <span className="speaker">{displaySpeakerLabel(d.speaker, uiLanguage.language)}</span> {d.text}<MinutesSources item={d} /></li>
                  ))}
                </ul>
              </section>
            )}
            {(live.actionItems ?? []).length > 0 && (
              <section className="minutes-section">
                <h5>{t('アクションアイテム', 'Action items')}</h5>
                <ul className="actions-list">
                  {(live.actionItems ?? []).map((a, i) => (
                    <li key={i}>☐ <span className="speaker">{displaySpeakerLabel(a.speaker, uiLanguage.language)}</span> {actionText(a, uiLanguage.language)}<MinutesSources item={a} /></li>
                  ))}
                </ul>
              </section>
            )}
            {live.points.length > 0 && (
              <section className="minutes-section">
                <h5>{t('議題別の要点', 'Topics and key points')}</h5>
                <ul className="points">
                  {live.points.map((p, i) => (
                    <li key={i}>
                      {p.title ? <><strong className="minutes-topic-title">{p.title}</strong><p>{p.text.startsWith(`${p.title}: `) ? p.text.slice(p.title.length + 2) : p.text}</p></> : <>{p.speaker && <span className="speaker">{displaySpeakerLabel(p.speaker, uiLanguage.language)}</span>} {p.text}</>}
                      <MinutesSources item={p} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {live.openQuestions.length > 0 && (
              <section className="minutes-section">
                <h5>{t('未解決の問い', 'Open questions')}</h5>
                <ul className="questions-list">
                  {live.openQuestions.map((q, i) => (
                    <li key={i}>❓ <span className="speaker">{displaySpeakerLabel(q.speaker, uiLanguage.language)}</span> {q.text}<MinutesSources item={q} /></li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <p className="empty">{t('会話が進むと「いまの論点」と要約がここに出ます', 'The current topic and summary appear here as the conversation develops')}</p>
        )}
      </div>
      {confirmOpen && viewingStamp && viewingTitle && <ConfirmSheet
        stamp={viewingStamp}
        defaultTitle={viewingTitle}
        onOpenCalendarSettings={onOpenCalendarSettings}
        onClose={() => setConfirmOpen(false)}
        onConfirmed={() => { setConfirmOpen(false); refreshRecord() }}
      />}
    </aside>
  )
}
