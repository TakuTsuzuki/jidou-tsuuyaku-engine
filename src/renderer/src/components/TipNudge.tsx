import type { TipMascotPose, TipNudgePattern } from '@shared/tipNudgeCopy'
import { useUiLanguage } from '../language/UiLanguageProvider'

/** つうやくくん: a small headset-wearing face. Strokes use currentColor so both themes work. */
function QuoteCameo({ figure }: { figure: string }): React.JSX.Element {
  const initial = [...figure.trim()][0] ?? '?'
  return (
    <svg className="tip-mascot tip-cameo" viewBox="0 0 96 100" width="88" height="92" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <rect x="10" y="6" width="76" height="88" rx="6" fill="var(--surface-raised, #fff)" />
      <rect x="16" y="12" width="64" height="76" rx="3" opacity="0.5" />
      <ellipse cx="48" cy="48" rx="22" ry="27" fill="var(--surface, #eee)" />
      <text x="48" y="58" textAnchor="middle" fontSize="28" fontWeight="700" fill="currentColor" stroke="none">{initial}</text>
      <path d="M22 90 q26 -8 52 0" opacity="0.6" />
    </svg>
  )
}

function TipMascot({ pose, figure }: { pose: TipMascotPose; figure?: string }): React.JSX.Element {
  if (pose === 'quote') return <QuoteCameo figure={figure ?? ''} />
  const arms = {
    bow: <path d="M26 66 L18 78 M70 66 L78 78" />,
    hat: <><path d="M26 64 L10 60 M70 66 L84 70" /><path d="M2 54 h18 a2 2 0 0 1 0 4 h-18 z" fill="currentColor" opacity="0.9" /><path d="M6 48 h10 v6 h-10 z" fill="currentColor" opacity="0.9" /></>,
    juggle: <><path d="M26 64 L16 52 M70 64 L80 52" /><circle cx="14" cy="42" r="4" fill="currentColor" /><circle cx="48" cy="22" r="4" fill="currentColor" opacity="0.7" /><circle cx="82" cy="42" r="4" fill="currentColor" /></>,
    tired: <><path d="M26 66 L20 80 M70 66 L76 80" /><path d="M74 28 q3 4 0 8 q-3 -4 0 -8" fill="currentColor" opacity="0.6" /></>,
    jump: <><path d="M26 62 L14 46 M70 62 L82 46" /><path d="M22 90 l-4 6 M74 90 l4 6 M48 92 v6" opacity="0.6" /></>,
    wave: <><path d="M26 66 L18 78 M70 62 L82 48" /><path d="M84 40 q4 -3 4 2 M84 46 q4 -3 4 2" opacity="0.6" /></>
  }[pose]
  const mouth = pose === 'tired' ? 'M40 58 q8 -4 16 0' : pose === 'jump' || pose === 'wave' ? 'M38 56 q10 10 20 0' : 'M40 57 q8 6 16 0'
  const headY = pose === 'bow' ? 6 : 0
  return (
    <svg className="tip-mascot" viewBox="0 0 96 100" width="88" height="92" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <g transform={`translate(0 ${headY})`}>
        <circle cx="48" cy="44" r="24" fill="var(--surface-raised, #fff)" />
        <path d="M24 42 a24 24 0 0 1 48 0" />
        <rect x="18" y="38" width="8" height="12" rx="3" fill="currentColor" />
        <rect x="70" y="38" width="8" height="12" rx="3" fill="currentColor" />
        <path d="M74 50 q4 12 -10 16" />
        <circle cx="40" cy="44" r="2.4" fill="currentColor" />
        <circle cx="56" cy="44" r="2.4" fill="currentColor" />
        <path d={mouth} />
      </g>
      <path d="M32 70 q16 -8 32 0 v16 q-16 6 -32 0 z" fill="var(--surface-raised, #fff)" />
      {arms}
    </svg>
  )
}

export function TipNudge({ pattern, onSupport, onLater, onClose }: {
  pattern: TipNudgePattern
  onSupport(): void
  onLater(): void
  onClose(): void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const line = pattern.text
  return (
    <aside className="tip-nudge" role="complementary" aria-label={t('応援のおねだり', 'A little request for support')} data-tip-nudge={pattern.id}>
      <button type="button" className="tip-nudge-close" aria-label={t('閉じる', 'Close')} onClick={onClose}>×</button>
      <TipMascot pose={pattern.pose} figure={pattern.figure} />
      <div className="tip-nudge-body">
        <p className="tip-nudge-line">{pattern.pose === 'quote' ? `“${line}”` : line}</p>
        {pattern.pose === 'quote' && pattern.figure && <p className="tip-nudge-figure">— {pattern.figure}</p>}
        <div className="tip-nudge-actions">
          <button type="button" className="tip-nudge-support" onClick={onSupport}>{t('300円から応援する', 'Support from ¥300')}</button>
          <button type="button" className="link" onClick={onLater}>{t('また今度', 'Maybe later')}</button>
        </div>
      </div>
    </aside>
  )
}
