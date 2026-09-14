/**
 * S70-5: how 自動通訳くん draws an onedari pattern — the mascot つうやくくん (6 poses), public-domain portraits with the
 * kuso-kora overlay, the developer's cat, five crude retro mini games and the pixel dating-sim beat. The engine
 * (onedari/react) decides the phase and owns the buttons; this file only renders `pattern.visual` and the bodies
 * that carry their own controls (game, galge). Product-specific by design (AGENTS.md CORE-7: one presentation per state).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CardActions, Current } from 'onedari/react'
import type { CatalogVisual, GameKind, MascotPose } from 'onedari/catalog'
import { useUiLanguage } from '../language/UiLanguageProvider'
import portraitManifest from '../assets/portraits/manifest.json'

const portraitFiles = import.meta.glob('../assets/portraits/*.{jpg,jpeg,png}', { eager: true, import: 'default' }) as Record<string, string>
interface PortraitMeta { file: string; source: string; license: string; eyes: [[number, number], [number, number]] | null }
const PORTRAITS = (portraitManifest as unknown as { portraits: Record<string, PortraitMeta> }).portraits

function portraitUrl(key: string): { url: string; eyes: NonNullable<PortraitMeta['eyes']> } | null {
  const meta = PORTRAITS[key]
  if (!meta) return null
  const entry = Object.entries(portraitFiles).find(([path]) => path.endsWith(`/${meta.file}`))
  // No located eyes (paintings Vision cannot read) → no kuso-kora; the quote falls back to the silhouette cameo.
  return entry && meta.eyes ? { url: entry[1], eyes: meta.eyes } : null
}

/** MS-Paint-grade tears and sad brows over a portrait: deliberately crude (owner: クソコラ). */
function KusoKoraOverlay({ eyes }: { eyes: NonNullable<PortraitMeta['eyes']> }): React.JSX.Element {
  const tear = (x: number, y: number, seed: number) => {
    const w = 3 + (seed % 3)
    const pts = [[x, y + 2], [x - w, y + 8], [x + w, y + 14], [x - w, y + 20], [x + w / 2, y + 26], [x, y + 33]]
    return <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke="#5ec8ff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
  }
  return (
    <svg className="tip-kusokora" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {eyes.map(([ex, ey], i) => {
        const x = ex * 100, y = ey * 100
        const brow = i === 0 ? `M${x - 10},${y - 9} L${x + 6},${y - 13}` : `M${x - 6},${y - 13} L${x + 10},${y - 9}`
        return <g key={i}>
          <path d={brow} stroke="#222" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          {tear(x - 2, y + 4, i + 1)}{tear(x + 3, y + 5, i + 2)}
        </g>
      })}
    </svg>
  )
}

function QuoteCameo({ figure, portrait }: { figure: string; portrait?: string }): React.JSX.Element {
  const resolved = portrait ? portraitUrl(portrait) : null
  if (resolved) {
    return (
      <div className="tip-portrait" aria-hidden="true">
        <img src={resolved.url} alt="" />
        <KusoKoraOverlay eyes={resolved.eyes} />
      </div>
    )
  }
  const initial = [...figure.trim()][0] ?? '?'
  return (
    <svg className="tip-mascot tip-cameo" viewBox="0 0 96 100" width="88" height="92" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <rect x="10" y="6" width="76" height="88" rx="6" fill="var(--surface-raised, #fff)" />
      <rect x="16" y="12" width="64" height="76" rx="3" opacity="0.5" />
      <ellipse cx="48" cy="48" rx="22" ry="27" fill="var(--surface, #eee)" />
      <text x="48" y="58" textAnchor="middle" fontSize="28" fontWeight="700" fill="currentColor" stroke="none">{initial}</text>
      {/* crude paint tears even on the cameo, so the joke lands before the photos arrive */}
      <polyline points="40,52 37,58 41,64 38,70" stroke="#5ec8ff" strokeWidth="4" />
      <polyline points="57,52 60,58 56,64 59,70" stroke="#5ec8ff" strokeWidth="4" />
      <path d="M22 90 q26 -8 52 0" opacity="0.6" />
    </svg>
  )
}

/** A crude cat rattling an empty bowl. */
function CatBowl(): React.JSX.Element {
  return (
    <svg className="tip-mascot tip-cat" viewBox="0 0 96 100" width="88" height="92" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M26 44 l-6 -18 l14 8 M70 44 l6 -18 l-14 8" fill="var(--surface-raised, #fff)" />
      <ellipse cx="48" cy="48" rx="24" ry="20" fill="var(--surface-raised, #fff)" />
      <circle cx="39" cy="46" r="2.2" fill="currentColor" /><circle cx="57" cy="46" r="2.2" fill="currentColor" />
      <path d="M45 54 q3 3 6 0 M48 54 v4 M44 60 q4 3 8 0" />
      <path d="M22 50 h-10 M22 54 h-9 M74 50 h10 M74 54 h9" opacity="0.7" />
      <path d="M30 68 q18 10 36 0 v6 q-18 10 -36 0 z" fill="var(--surface, #eee)" />
      <path d="M32 92 q16 -6 32 0" opacity="0.5" />
      <path d="M78 66 q6 -4 4 -10 M82 72 q6 -4 4 -10" opacity="0.6" />
    </svg>
  )
}

function TipMascot({ pose }: { pose: MascotPose }): React.JSX.Element {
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

/**
 * Five deliberately crude retro mini games (owner: 往年のファミコン風、雑に). Themed on the tip jar only —
 * no people are targets. Win → the card bows out for today. There is no losing; only winning or ×.
 */
function TinyGame({ kind, onCleared }: { kind: GameKind; onCleared(): void }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const st = useRef({ x: 120, fire: false, jump: false, done: false, score: 0, t: 0 })
  const [hud, setHud] = useState<{ text: string; done: boolean }>({ text: '', done: false })
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const goal = { catch: 8, tennis: 10, jump: 6, invaders: 8, whack: 8 }[kind]
  const W = 240, H = 120
  useEffect(() => {
    const canvas = canvasRef.current; const ctx = canvas?.getContext('2d'); if (!canvas || !ctx) return
    const s = st.current
    const rnd = (n: number) => Math.random() * n
    let coins = Array.from({ length: 3 }, (_, i) => ({ x: 30 + i * 80, y: -rnd(80) }))
    const ball = { x: 120, y: 60, vx: 2.2, vy: 1.6 }
    let obstacles = [{ x: 260 }, { x: 420 }]
    let py = 90, vy = 0
    let invaders = Array.from({ length: 8 }, (_, i) => ({ x: 30 + (i % 4) * 50, y: 16 + Math.floor(i / 4) * 22, hit: false }))
    let shots: { x: number; y: number }[] = []
    let moles = Array.from({ length: 6 }, (_, i) => ({ x: 25 + i * 38, up: false, hit: false }))
    let dir = 1
    let raf = 0
    const finish = () => { if (s.done) return; s.done = true; setHud({ text: t('今日のところは、ここまで。投げ銭はいつでもお待ちしております。', "That's it for today. The tip jar is open whenever."), done: true }); window.setTimeout(onCleared, 1800) }
    const hat = (x: number, y: number) => { ctx.strokeRect(x - 16, y, 32, 8); ctx.strokeRect(x - 9, y - 10, 18, 10) }
    const frame = () => {
      s.t += 1
      ctx.clearRect(0, 0, W, H); const color = getComputedStyle(canvas).color; ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2; ctx.font = '11px sans-serif'
      if (!s.done) {
        if (kind === 'catch') {
          for (const c of coins) { c.y += 1.4; if (c.y > H) { c.y = -rnd(60); c.x = 20 + rnd(W - 40) } if (Math.abs(c.x - s.x) < 18 && c.y > 92 && c.y < 104) { s.score += 1; c.y = -rnd(60); c.x = 20 + rnd(W - 40) } ctx.beginPath(); ctx.arc(c.x, c.y, 5, 0, Math.PI * 2); ctx.stroke(); ctx.fillText('¥', c.x - 3, c.y + 4) }
          hat(s.x, 100); if (s.score >= goal) finish()
        } else if (kind === 'tennis') {
          ball.x += ball.vx; ball.y += ball.vy
          if (ball.x < 6 || ball.x > W - 6) ball.vx *= -1
          if (ball.y < 6) ball.vy *= -1
          if (ball.y > 96 && ball.y < 104 && Math.abs(ball.x - s.x) < 20 && ball.vy > 0) { ball.vy *= -1; s.score += 1 }
          if (ball.y > H) { ball.x = 120; ball.y = 40; ball.vy = 1.6 }
          ctx.beginPath(); ctx.arc(ball.x, ball.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.fillRect(s.x - 20, 100, 40, 5); ctx.strokeRect(0, 0, W, H)
          if (s.score >= goal) finish()
        } else if (kind === 'jump') {
          if (s.jump && py >= 90) vy = -6.2; s.jump = false
          vy += 0.35; py = Math.min(90, py + vy); if (py === 90) vy = 0
          for (const o of obstacles) { o.x -= 2.4; if (o.x < -20) { o.x = W + rnd(120); s.score += 1 } ctx.strokeRect(o.x, 78, 18, 20); ctx.fillText('会議', o.x - 2, 112) }
          ctx.beginPath(); ctx.arc(40, py, 9, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, 100); ctx.lineTo(W, 100); ctx.stroke()
          if (s.score >= goal) finish()
        } else if (kind === 'invaders') {
          const alive = invaders.filter((i) => !i.hit)
          if (alive.some((i) => i.x < 12) || alive.some((i) => i.x > W - 12)) dir *= -1
          for (const i of alive) { i.x += 0.5 * dir; ctx.strokeRect(i.x - 8, i.y - 6, 16, 12); ctx.fillText('誤', i.x - 5, i.y + 4) }
          if (s.fire) { shots.push({ x: s.x, y: 96 }); s.fire = false }
          shots = shots.filter((sh) => sh.y > -5); for (const sh of shots) { sh.y -= 4; ctx.fillRect(sh.x - 1, sh.y, 2, 6); const target = alive.find((i) => Math.abs(i.x - sh.x) < 9 && Math.abs(i.y - sh.y) < 8); if (target) { target.hit = true; sh.y = -10; s.score += 1 } }
          ctx.fillRect(s.x - 8, 104, 16, 6); ctx.fillRect(s.x - 2, 100, 4, 5)
          if (s.score >= goal) finish()
        } else {
          if (s.t % 40 === 0) { const m = moles[Math.floor(rnd(moles.length))]!; if (!m.hit) m.up = !m.up }
          for (const m of moles) { ctx.strokeRect(m.x - 12, 86, 24, 8); if (m.up && !m.hit) { ctx.beginPath(); ctx.arc(m.x, 74, 9, 0, Math.PI * 2); ctx.stroke(); ctx.fillText('ノイズ', m.x - 15, 58) } }
          if (s.fire) { s.fire = false; const m = moles.find((mm) => mm.up && !mm.hit && Math.abs(mm.x - s.x) < 16); if (m) { m.hit = true; m.up = false; s.score += 1 } }
          if (s.score >= goal) finish()
        }
        setHud((h) => (h.done ? h : { text: t('{0} / {1}', '{0} / {1}', { 0: s.score, 1: goal }), done: false }))
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])
  const help = { catch: t('← → で帽子を動かす', '← → move the hat'), tennis: t('← → でラケット', '← → move the paddle'), jump: t('クリックかスペースでジャンプ', 'Click or Space to jump'), invaders: t('← → で移動、クリックかスペースで撃つ', '← → move, Click/Space to shoot'), whack: t('← → で狙って、クリックかスペースでたたく', '← → aim, Click/Space to whack') }[kind]
  return (
    <div className="tip-game" tabIndex={0} role="application" aria-label={t('ミニゲーム', 'Mini game')} data-tip-game={kind}
      onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); st.current.fire = true; st.current.jump = true } if (e.key === 'ArrowLeft') st.current.x = Math.max(12, st.current.x - 14); if (e.key === 'ArrowRight') st.current.x = Math.min(W - 12, st.current.x + 14) }}
      onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); st.current.x = Math.max(12, Math.min(W - 12, ((e.clientX - r.left) / r.width) * W)) }}
      onClick={() => { st.current.fire = true; st.current.jump = true }}>
      <canvas ref={canvasRef} width={W} height={H} />
      <div className="tip-game-hud">{hud.done ? hud.text : `${help} · ${hud.text}`}</div>
    </div>
  )
}

/** Pixel-art dating-sim beat: two choices. "おごる" opens the tip jar; "おごらない" gets a quiet "また今度ね" and the card leaves. */
function PixelHeroine({ variant = 0 }: { variant?: number }): React.JSX.Element {
  // 12x14 sprites: 1 = hair, 2 = skin, 3 = eyes, 4 = accent (headset/ribbon), 5 = outfit
  const sprites = [
    ['000111111000', '001111111100', '011122221110', '011232232110', '411222222114', '441222222144', '001225522100', '000222222000', '000055550000', '000555555000', '005555555500', '005505505500', '000550055000', '000550055000'],
    ['000011110000', '000111111000', '001122221100', '011232232110', '011222222110', '011122221110', '001125521100', '000122221000', '000055550000', '000555555000', '005555555500', '005505505500', '000550055000', '000550055000'],
    ['001111111100', '011111111110', '111122221111', '111232232111', '111222222111', '011222222110', '001225522100', '000222222000', '000455554000', '004555555400', '005555555500', '005505505500', '000550055000', '000550055000'],
    ['000111111000', '001111111100', '011122221110', '011232232110', '011222222110', '011122221110', '001225522100', '000222222000', '000055550000', '000555555000', '005555555500', '005505505500', '000550055000', '000550055000'],
  ]
  const palettes: Record<string, string>[] = [
    { '1': '#3b2a4a', '2': '#f2d2b6', '3': '#222', '4': '#2f6feb', '5': '#e2536f' },
    { '1': '#c98a3a', '2': '#f6dcc3', '3': '#3b2a4a', '4': '#f2b8c6', '5': '#3d6b8f' },
    { '1': '#1f2a44', '2': '#f2d2b6', '3': '#222', '4': '#ffd166', '5': '#2a9d8f' },
    { '1': '#7a1f2b', '2': '#f6dcc3', '3': '#222', '4': '#8ecae6', '5': '#4a4e69' },
    { '1': '#9b6b43', '2': '#f2d2b6', '3': '#2b2b2b', '4': '#ff8fab', '5': '#ffffff' },
    { '1': '#2b2b2b', '2': '#e8c39e', '3': '#111', '4': '#c9f0ff', '5': '#0f4c81' },
    { '1': '#5a3e7a', '2': '#f2d2b6', '3': '#222', '4': '#b8f2c2', '5': '#f4a261' },
    { '1': '#d9a441', '2': '#f6dcc3', '3': '#3a3a3a', '4': '#e63946', '5': '#a8dadc' }
  ]
  const rows = sprites[variant % sprites.length]!
  const color = palettes[variant % palettes.length]!
  return (
    <svg className="tip-mascot tip-pixel" viewBox="0 0 12 14" width="72" height="84" aria-hidden="true" shapeRendering="crispEdges">
      {rows.flatMap((row, y) => [...row].map((c, x) => c === '0' ? null : <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={color[c]} />))}
    </svg>
  )
}


/** The picture on the left of the card, for the pattern's visual (or the branch's, while a branch plays). */
export function OnedariVisual({ current }: { current: Current<CatalogVisual> }): ReactNode {
  const { pattern, phase } = current
  const visual = (phase === 'declining' ? pattern.decline?.visual : phase === 'rewarding' ? pattern.accept?.visual : undefined) ?? pattern.visual
  switch (visual.kind) {
    case 'mascot': return <TipMascot pose={visual.pose} />
    case 'quote': return <QuoteCameo figure={visual.figure} portrait={visual.portrait} />
    case 'cat': return <CatBowl />
    case 'galge': return <PixelHeroine variant={visual.heroine} />
    case 'ascii': return <pre className="tip-ascii" aria-hidden="true">{visual.frames[0]}</pre>
    case 'game': return null
  }
}

type UiText = (japanese: string, english: string) => string

/** Bodies that replace the default line + buttons: a quote carries its attribution, a game its canvas, a dating-sim beat its two choices. Undefined = the engine's default body. */
export function onedariBody(current: Current<CatalogVisual>, actions: CardActions, t: UiText): ReactNode | undefined {
  const { pattern } = current
  const buttons = (
    <div className="onedari-actions">
      <button type="button" className="onedari-accept" onClick={actions.accept}>{t('300円から応援する', 'Support from ¥300')}</button>
      <button type="button" className="onedari-decline" onClick={actions.decline}>{t('また今度', 'Maybe later')}</button>
    </div>
  )
  switch (pattern.visual.kind) {
    case 'quote':
      return <>
        <p className="onedari-line">{`“${pattern.text}”`}</p>
        <p className="tip-nudge-figure">— {pattern.visual.figure}{t('（投げ銭版）', ' (tip-jar edition)')}</p>
        {buttons}
      </>
    case 'game':
      return <>
        <p className="onedari-line">{pattern.text}</p>
        <TinyGame kind={pattern.visual.game} onCleared={actions.cleared} />
      </>
    case 'galge':
      return (
        <div className="tip-galge">
          <p className="onedari-line tip-galge-line">{pattern.text}</p>
          <div className="tip-galge-choices" role="group" aria-label={t('選択肢', 'Choices')}>
            <button type="button" className="onedari-accept" onClick={actions.accept}>▶ {t('おごる（300円）', 'Treat (¥300)')}</button>
            <button type="button" className="onedari-decline" onClick={actions.decline}>▶ {t('おごらない', "Don't")}</button>
          </div>
        </div>
      )
    default:
      return undefined
  }
}
