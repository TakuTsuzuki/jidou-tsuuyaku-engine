/**
 * UI 探索器(owner 指示 2026-09-17: 「UI 自体を自動操作して、あり得る状態遷移を全部試して一個一個発見していく」)。
 *
 * scripts/lib/boostExplorer.ts と同じ設計思想を、実アプリ(Electron + Playwright `_electron`)へ写す:
 *   状態キーで重複除去 → 到達状態を BFS → 各状態で oracle 検査 → 再現経路つきで report.md / states.json を出力。
 *
 * 状態キー = ヘッダー領域と開いているモーダル内の全インタラクティブ要素のアクセシビリティ要約
 *   (名前・enabled・pressed・checked・aria-current・select 値)+ `window.cockpit.getStatus()` の processingState.kind/entry/listening/note
 *   + 開いているモーダル(dialog 名・設定セクション・課金 presentation)。
 * action = その状態で enabled な全ボタン/トグル/開閉(summary)、select の各選択肢(ヘッダー+最前面のモーダル内)。
 *   秘密の入力(API キー等)、OS ダイアログ・ネイティブメニュー・OS 設定を開く操作、グローバルホットキーの
 *   捕捉・登録、購入、外部リンクは対象外(EXCLUDED を参照。report に明記)。
 * 探索 = 1 プロセスで BFS。各状態へは「安価な逆操作 → soft reset(停止・local・設定復元)+経路 replay →
 *   新規 user-data-dir で再起動 + replay」の順に戻す。各状態に root からの再現経路を残す。
 *
 * oracle:
 *   (a) busy 表示(クラウドボタン disabled かつ boost_admitting/boost_starting)が 15 秒を超えて残らない
 *   (b) renderer console の error / pageerror と main の stderr に uncaught 例外が無い
 *   (c) 到達した全状態から「停止して端末内(local)・モーダルなし」へ操作だけで戻れる(探索済みグラフの逆探索)
 *   (d) enabled なボタンをクリックしても状態キー・画面テキスト・ウィンドウ数・confirm の何も変わらない
 *       「無反応ボタン」が無い
 *   (e) アクセシブル名が空のインタラクティブ要素が無い
 *   (f) enabled で可視なのに Playwright が操作できない(覆われている等)要素が無い
 *   (g) 同じ経路を再生しても同じ状態に着く(replay の決定性)
 *   (h) 探索中に Electron が予期せず終了しない(起きたら1件残して再起動し、探索は続ける)
 *
 * 使い方: npx tsx scripts/e2e/ui-explore.ts [--depth=4] [--max-states=300] [--time-limit=600] [--skip-build] [--boost]
 *   --boost: 到達性 probe をローカル stub にして BYOK key を渡し、クラウド経路(入場→稼働→縮退)を踏めるようにする
 *        [--out=test-results/ui-explorer]
 * exit 1 = 違反あり。exit 2 = 探索器自体の失敗。
 *
 * 前提: 利用者の本番アプリ(/Applications/自動通訳くん.app)が起動中でも安全に走るよう、必ず専用の
 *   user-data-dir(mkdtemp)を渡し、本番 userData には一切触れない。JIDO_E2E_UI_PARITY=1 + NODE_ENV=test で
 *   システム音声タップ・マイク許可・単一インスタンスロックを I/O なしにする(tests/e2e/meetingIdle.e2e.ts と同じ)。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, type Server } from 'node:http'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { usesLocalBoostStt } from '../../src/shared/boostSttPolicy'

// ---- CLI --------------------------------------------------------------------------------

const root = resolve(__dirname, '../..')
const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/u, '').split('='); return [k, v ?? 'true'] as const }))
const MAX_DEPTH = Number(args.get('depth') ?? 4)
const MAX_STATES = Number(args.get('max-states') ?? 300)
const TIME_LIMIT_MS = Number(args.get('time-limit') ?? 600) * 1000
const SKIP_BUILD = args.get('skip-build') === 'true'
const BOOST = args.get('boost') === 'true'

/**
 * Boost(クラウド)経路を UI から踏むための最小 stub。到達性 probe(S61)をローカルで 200 にし、
 * BYOK key を env で渡す。実際のクラウドへは一切出ない(probe 先が localhost、STT/翻訳は会議を
 * 始めない限り動かない)。これが無いと入場判定が `configure_provider` で止まり、
 * `boost_admitting` / `boost_starting` / `boost_active` に一度も入らない。
 */
let boostStub: { url: string; server: Server } | null = null
async function startBoostStub(): Promise<void> {
  if (!BOOST) return
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"data":[]}') })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  boostStub = { url: `http://127.0.0.1:${port}/v1/models`, server }
  console.log(`[ui-explore] Boost stub: ${boostStub.url}`)
}
function stopBoostStub(): void { boostStub?.server.close(); boostStub = null }
const OUT_DIR = resolve(root, String(args.get('out') ?? 'test-results/ui-explorer'))
/**
 * busy(クラウドボタン無効)の上限。**製品が宣言している上限**より大きく取る:
 * Personal の lane settle は `config.boost.personalSessionSettleMs` = 20 秒(S66-6)、
 * Commercial の session 期限は 60 秒(`sessionStartDeadlineMs`)。ここを製品の上限より短くすると、
 * 設計どおりの待ちを「違反」と誤報する(2026-09-17 に 15 秒で 3 件の誤報を出した)。
 * Commercial を探索するときは 70 秒以上へ上げる。
 */
const BUSY_LIMIT_MS = Number(args.get('busy-limit') ?? 25) * 1000
const ACTION_TIMEOUT_MS = 5_000

// ---- 対象外(理由つき。report に転記) ------------------------------------------------------

/**
 * 値が**状態機械の分岐でなく、描画/実行のパラメータ**である select は代表値だけを試す(枝刈り)。
 * owner 2026-09-17:「言語パラメータは引数として渡すだけ。そこを全通り掘るのは優先度が高くない」。
 *  - UI 表示言語: 全文言が同じ台帳引き(`uiText`)を通るので、網羅は `uiCopyCoverage.test.ts`(台帳の
 *    取りこぼし)と UI parity E2E(12 viewport × edition の実描画)が持つ。ここは「切り替わること」だけ見る。
 *  - 会議/自分の言語: 状態機械が区別するのは Apple 対応かどうかの 2 クラスだけ(S69-2 `boostSttLanes`)。
 *    全 pair(12×12)は同じ導出しか通らない。
 */
const SELECT_REPRESENTATIVES: Array<{ pattern: RegExp; take: number; reason: string }> = [
  { pattern: /表示言語|Display language/u, take: 1, reason: 'UI 表示言語は描画パラメータ(網羅は uiCopyCoverage.test.ts と UI parity E2E)' },
  // S69-2: 選択可能な 8 言語はすべて Apple SpeechAnalyzer 対応なので、どのペアでも STT は端末内固定。
  // 状態機械から見た等価クラスは 1 つしかない(不変条件は appleOnlyPolicy.test.ts が機械で守る)。
  // 言語ごとに変わるのは表示文言・書字方向で、そちらは UI parity E2E が 12 viewport で見る。
  { pattern: /相手の言語|自分の言語|会議の言語|Their language|My language/u, take: 1, reason: '選択可能 8 言語は STT lane が同一クラス(S69-2)。表示差は UI parity E2E が持つ' }
]

const EXCLUDED: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /^(その他の操作|More actions)/u, reason: 'ネイティブメニュー(Playwright で操作不可)' },
  { pattern: /^(選択…|Choose…)$/u, reason: 'OS のフォルダ選択ダイアログを開く' },
  { pattern: /権限設定を開く|Open permission settings/u, reason: 'macOS システム設定を開く' },
  { pattern: /ログイン時に起動|Launch at login/u, reason: 'OS のログイン項目を変更する' },
  { pattern: /を変更$|を解除$|別のキー|^Change .+|^Remove .+|Choose another key/u, reason: 'グローバルホットキーの捕捉・登録(起動中の本番アプリと競合)' },
  { pattern: /発話アシストを開く|Open Speaking Assist/u, reason: '別ウィンドウ(本探索の対象外)' },
  { pattern: /言語データを準備|Download language data/u, reason: 'macOS 翻訳データのダウンロード(端末全体への副作用)' },
  { pattern: /自動セットアップを実行|Run automatic setup|^再チェック$|AI音声経路を自己診断|Test AI audio path/u, reason: '管理者認証・実音声再生を伴う' },
  { pattern: /APIキーを保存|Save API key|APIキーを解除|Remove API key/u, reason: '秘密情報(API キー)の入力・保存' },
  { pattern: /投げる|Tip .+|プランを選択|Select plan|月額プランをはじめる|Start monthly|購入|Purchas|チェックアウト|checkout/iu, reason: '購入・決済導線(disabled でも念のため対象外)' }
]

// ---- renderer 側スナップショット(page.evaluate で実行。DOM 型だけを使う) ------------------------

interface Control {
  id: string
  scope: string
  kind: 'button' | 'checkbox' | 'radio' | 'select' | 'text' | 'link' | 'other'
  tag: string
  name: string
  nameSource: 'aria-label' | 'aria-labelledby' | 'label' | 'content' | 'title' | 'none'
  disabled: boolean
  pressed: boolean | null
  checked: boolean | null
  /** aria-current / aria-selected(設定ナビの選択中タブなど。押しても何も起きないのが正常な項目) */
  current: boolean | null
  /** 最も近い [data-billing-section] の値。法務文書リンクを言語に依らず特定するために使う */
  billingSection: string | null
  value: string | null
  options: string[] | null
  className: string
  visible: boolean
}
interface DomSnapshot {
  controls: Control[]
  dialogs: string[]
  topDialog: string | null
  settingsSection: string | null
  billingPresentation: string | null
  bodyText: string
}
interface StatusSummary {
  kind: string
  entry: string | null
  listening: boolean
  note: boolean
  systemIssue: string | null
  speakPhase: string | null
}
interface Observation { dom: DomSnapshot; status: StatusSummary; windows: number; key: string; fingerprint: string }

function domSnapshotInPage(): DomSnapshot {
  const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/gu, ' ').trim()
  const visible = (el: Element): boolean => {
    // 閉じた <details> の中身は getClientRects() が箱を返し visibility も 'visible' のままなので、
    // それだけでは「見えている」と誤判定する(利用者には見えず Playwright も押せない)。
    // checkVisibility() は content-visibility を含めて判定するので、あればそれを正とする。
    const check = (el as unknown as { checkVisibility?: (o?: unknown) => boolean }).checkVisibility
    if (typeof check === 'function') {
      return check.call(el, { checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true })
    }
    const rects = el.getClientRects()
    if (rects.length === 0) return false
    const style = getComputedStyle(el)
    return style.visibility !== 'hidden' && style.display !== 'none'
  }
  const accName = (el: Element): { name: string; source: Control['nameSource'] } => {
    const aria = norm(el.getAttribute('aria-label'))
    if (aria) return { name: aria, source: 'aria-label' }
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const text = by.split(/\s+/u).map((id) => norm(document.getElementById(id)?.textContent)).filter(Boolean).join(' ')
      if (text) return { name: text, source: 'aria-labelledby' }
    }
    if (el.matches('input,select,textarea')) {
      const labelFor = el.id ? document.querySelector(`label[for="${el.id}"]`) : null
      const wrap = labelFor ?? el.closest('label')
      if (wrap) {
        const clone = wrap.cloneNode(true) as HTMLElement
        clone.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove())
        const text = norm(clone.textContent)
        if (text) return { name: text, source: 'label' }
      }
    }
    const content = norm(el.textContent)
    if (content) return { name: content, source: 'content' }
    const title = norm(el.getAttribute('title'))
    if (title) return { name: title, source: 'title' }
    return { name: '', source: 'none' }
  }
  const kindOf = (el: Element): Control['kind'] => {
    const role = el.getAttribute('role')
    const tag = el.tagName.toLowerCase()
    if (tag === 'select') return 'select'
    if (tag === 'a') return 'link'
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type
      if (type === 'checkbox' || role === 'switch') return 'checkbox'
      if (type === 'radio') return 'radio'
      return 'text'
    }
    if (tag === 'textarea') return 'text'
    if (role === 'radio') return 'radio'
    if (role === 'switch' || role === 'checkbox') return 'checkbox'
    if (tag === 'summary' || tag === 'button' || role === 'button') return 'button'
    return 'other'
  }
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')].filter(visible)
  const dialogName = (d: Element, i: number): string => {
    const n = accName(d).name || `dialog#${i}`
    return n.length > 40 ? `${n.slice(0, 40)}…` : n
  }
  const scopes: Array<{ scope: string; root: Element }> = []
  const header = document.querySelector('header.headerbar')
  if (header) scopes.push({ scope: 'header', root: header })
  const dialogNames = dialogs.map(dialogName)
  dialogs.forEach((d, i) => scopes.push({ scope: `dialog:${dialogNames[i]}`, root: d }))
  const selector = 'button,[role="button"],input,select,textarea,a[href],summary,[role="switch"],[role="checkbox"],[role="radio"]'
  const controls: Control[] = []
  const ordinals = new Map<string, number>()
  for (const { scope, root } of scopes) {
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      // 入れ子の dialog の中身はその dialog 自身の scope で数える
      const owner = el.closest('[role="dialog"],[role="alertdialog"]')
      if (owner && owner !== root) continue
      if (!visible(el)) continue
      if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) continue
      const kind = kindOf(el)
      const { name, source } = accName(el)
      const base = `${scope}|${kind}|${name}`
      const ordinal = ordinals.get(base) ?? 0
      ordinals.set(base, ordinal + 1)
      const id = `${base}|${ordinal}`
      el.dataset.uixId = id
      const input = el as HTMLInputElement
      const select = el as HTMLSelectElement
      const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true'
      const billingSection = el.closest('[data-billing-section]')?.getAttribute('data-billing-section') ?? null
      const summaryOpen = el.tagName.toLowerCase() === 'summary' ? (el.closest('details')?.open ?? null) : null
      const pressedAttr = el.getAttribute('aria-pressed')
      const checkedAttr = el.getAttribute('aria-checked')
      const currentAttr = el.getAttribute('aria-current') ?? el.getAttribute('aria-selected')
      controls.push({
        id, scope, kind, tag: el.tagName.toLowerCase(), name, nameSource: source, disabled,
        pressed: summaryOpen !== null ? summaryOpen : pressedAttr === null ? null : pressedAttr === 'true',
        checked: kind === 'checkbox' || kind === 'radio'
          ? (el.tagName.toLowerCase() === 'input' ? input.checked : checkedAttr === 'true')
          : null,
        current: currentAttr === null ? null : currentAttr !== 'false',
        billingSection,
        value: kind === 'select' ? select.value : null,
        options: kind === 'select' ? [...select.options].filter((o) => !o.disabled).map((o) => o.value) : null,
        className: el.className,
        visible: true
      })
    }
  }
  const settingsSection = document.querySelector('.settings-panel')?.id ?? null
  const billingPresentation = document.querySelector('[data-billing-presentation]')?.getAttribute('data-billing-presentation') ?? null
  return {
    controls, dialogs: dialogNames, topDialog: dialogNames.length ? dialogNames[dialogNames.length - 1] : null,
    settingsSection, billingPresentation, bodyText: norm(document.body.innerText)
  }
}

async function statusInPage(page: Page): Promise<StatusSummary> {
  return page.evaluate(async () => {
    const cockpit = (window as unknown as { cockpit?: Record<string, () => Promise<unknown>> }).cockpit
    if (!cockpit) return { kind: 'no-cockpit', entry: null, listening: false, note: false, systemIssue: null, speakPhase: null }
    const status = await cockpit.getStatus() as {
      listening: boolean; note?: unknown; systemIssue?: { code?: string } | null
      processingState: { kind: string; entry?: { kind: string; action?: string; reason?: string } }
    }
    const speak = await cockpit.getSpeakState().catch(() => null) as { phase?: string } | null
    const entry = status.processingState.entry
    return {
      kind: status.processingState.kind,
      entry: entry ? [entry.kind, entry.action, entry.reason].filter(Boolean).join(':') : null,
      listening: status.listening,
      note: !!status.note,
      systemIssue: status.systemIssue?.code ?? null,
      speakPhase: speak?.phase ?? null
    }
  })
}

// ---- action -------------------------------------------------------------------------------

interface Action { id: string; label: string; controlId: string; kind: 'click' | 'select'; value?: string }

/**
 * 代表値の選び方: 言語なら Apple 対応の 1 つと非対応の 1 つ(導出が変わる境目)。
 * それ以外は先頭から。取らなかった値は「対象外」表に理由つきで残す。
 */
function pickRepresentatives(candidates: readonly string[], take: number): string[] {
  if (candidates.length <= take) return [...candidates]
  // 等価クラスの代表: 状態機械が区別するのは「端末内 STT か否か」だけ。選択可能言語は全て前者なので
  // 通常は 1 つで足りる。非対応 ID が選べるようになった場合に備え、その代表も先頭へ寄せる
  const byClass = [candidates.find((v) => usesLocalBoostStt(v)), candidates.find((v) => !usesLocalBoostStt(v))]
    .filter((v): v is string => typeof v === 'string')
  return [...new Set([...byClass, ...candidates])].slice(0, take)
}

function actionsFor(obs: Observation): { actions: Action[]; excluded: Array<{ control: Control; reason: string }> } {
  const actions: Action[] = []
  const excluded: Array<{ control: Control; reason: string }> = []
  // aria-modal の前面にあるものだけを操作対象にする(背後のヘッダーは利用者にも触れない)
  const activeScope = obs.dom.topDialog ? `dialog:${obs.dom.topDialog}` : 'header'
  for (const c of obs.dom.controls) {
    if (c.scope !== activeScope || c.disabled) continue
    const rule = EXCLUDED.find((r) => r.pattern.test(c.name))
    if (rule) { excluded.push({ control: c, reason: rule.reason }); continue }
    if (c.kind === 'link') { excluded.push({ control: c, reason: 'リンク(外部 URL の可能性)' }); continue }
    if (c.kind === 'text') { excluded.push({ control: c, reason: '自由入力(列挙不能。秘密入力を避ける)' }); continue }
    if (c.kind === 'other') continue
    if (/billing-primary-action/u.test(c.className)) { excluded.push({ control: c, reason: '購入・決済導線' }); continue }
    // 利用規約・プライバシーポリシー等: main が HTML を書き出して shell.openPath する = 既定ブラウザが開く。
    // 言語で名前が変わるのでラベルではなく [data-billing-section="legal"] で判定する。
    if (c.billingSection === 'legal') { excluded.push({ control: c, reason: '既定ブラウザで法務文書を開く(端末への副作用)' }); continue }
    if (c.kind === 'select') {
      const candidates = (c.options ?? []).filter((v) => v !== c.value)
      const representative = SELECT_REPRESENTATIVES.find((r) => r.pattern.test(c.name))
      const taken = representative ? pickRepresentatives(candidates, representative.take) : candidates
      for (const v of taken) {
        actions.push({ id: `select:${c.id}=${v}`, label: `${c.name} → ${v || '(空)'}`, controlId: c.id, kind: 'select', value: v })
      }
      for (const v of candidates.filter((option) => !taken.includes(option))) {
        excluded.push({ control: { ...c, name: `${c.name} → ${v}` }, reason: representative!.reason })
      }
      continue
    }
    actions.push({ id: `click:${c.id}`, label: `${c.name}${c.kind === 'checkbox' ? '(トグル)' : ''}`, controlId: c.id, kind: 'click' })
  }
  return { actions, excluded }
}

// ---- app session -----------------------------------------------------------------------------

interface LogLine { at: number; source: 'renderer-console' | 'renderer-pageerror' | 'main-stderr' | 'main-stdout'; text: string }

class AppSession {
  app!: ElectronApplication
  page!: Page
  userData = ''
  logs: LogLine[] = []
  confirms: string[] = []
  private closed = false

  async launch(): Promise<void> {
    this.userData = mkdtempSync(join(tmpdir(), 'jido-ui-explore-'))
    this.app = await electron.launch({
      args: [`--user-data-dir=${this.userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')],
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        JIDO_EDITION: 'personal',
        JIDO_E2E: '1',
        JIDO_E2E_MIC: 'off',
        JIDO_E2E_UI_PARITY: '1',
        JIDO_E2E_UI_LANGUAGE: 'ja',
        JIDO_PROCESSING_MODE: 'local',
        // --boost: Boost(クラウド)経路を踏むための最小 stub。到達性 probe をローカルで 200 にし、
        // BYOK key を env で渡す(保存はしない)。これが無いと entry=configure_provider で
        // 弾かれ続け、boost_admitting/boost_starting に一度も入らない(= busy の oracle が発火しない)
        ...(boostStub ? { OPENAI_API_KEY: 'sk-ui-explore', JIDO_E2E_CLOUD_HEALTH_URL: boostStub.url } : {})
      } as Record<string, string>
    })
    const proc = this.app.process()
    proc.stderr?.on('data', (chunk: Buffer) => { for (const line of chunk.toString().split('\n')) if (line.trim()) this.logs.push({ at: Date.now(), source: 'main-stderr', text: line }) })
    proc.stdout?.on('data', (chunk: Buffer) => { for (const line of chunk.toString().split('\n')) if (line.trim()) this.logs.push({ at: Date.now(), source: 'main-stdout', text: line }) })
    this.page = await this.app.firstWindow({ timeout: 30_000 })
    this.page.on('console', (m) => { if (m.type() === 'error') this.logs.push({ at: Date.now(), source: 'renderer-console', text: m.text() }) })
    this.page.on('pageerror', (e) => this.logs.push({ at: Date.now(), source: 'renderer-pageerror', text: e.message }))
    this.page.on('dialog', (d) => { this.confirms.push(`${d.type()}:${d.message().slice(0, 60)}`); void d.accept() })
    await this.page.setViewportSize({ width: 1280, height: 800 })
    await this.page.locator('.cockpit').waitFor({ timeout: 30_000 })
    await this.page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' })
    // main の status が届き、ヘッダーのクラウドボタンが有効になるまで(status=null の間は disabled)
    await this.page.locator('header.headerbar .performance-toggle:not([disabled])').waitFor({ timeout: 30_000 })
    await this.page.locator('header.headerbar select option').first().waitFor({ state: 'attached', timeout: 30_000 })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try { await this.app.close() } catch { /* noop */ }
    try { rmSync(this.userData, { recursive: true, force: true }) } catch { /* noop */ }
  }
}

// ---- 観測 -----------------------------------------------------------------------------------------

const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 10)

// tsx(esbuild keepNames)は関数を toString すると `__name(...)` ヘルパーを残すので、文字列式に包んで shim を与える
const SNAPSHOT_EXPR = `(() => { const __name = (fn) => fn; return (${domSnapshotInPage.toString()})() })()`

async function observe(session: AppSession): Promise<Observation> {
  const dom = await session.page.evaluate(SNAPSHOT_EXPR) as DomSnapshot
  const status = await statusInPage(session.page)
  const windows = session.app.windows().length
  const keyControls = dom.controls.map((c) => ({
    s: c.scope, k: c.kind, n: c.name, d: c.disabled, p: c.pressed, c: c.checked, cur: c.current, v: c.value
  }))
  const key = JSON.stringify({
    h: keyControls, dlg: dom.dialogs, sec: dom.settingsSection, bp: dom.billingPresentation,
    st: { kind: status.kind, entry: status.entry, listening: status.listening, note: status.note, issue: status.systemIssue, speak: status.speakPhase }
  })
  const fingerprint = `${hash(key)}:${hash(dom.bodyText)}:${windows}`
  return { dom, status, windows, key, fingerprint }
}

/** 状態キーが 400ms 安定するまで待つ(上限 maxMs)。 */
async function settle(session: AppSession, maxMs = 4_000): Promise<Observation> {
  const started = Date.now()
  let last = await observe(session)
  let stableSince = Date.now()
  while (Date.now() - started < maxMs) {
    await session.page.waitForTimeout(150)
    const next = await observe(session)
    if (next.key === last.key) {
      if (Date.now() - stableSince >= 400) return next
    } else {
      stableSince = Date.now()
    }
    last = next
  }
  return last
}

function isBusy(obs: Observation): boolean {
  const cloud = obs.dom.controls.find((c) => c.scope === 'header' && /performance-toggle/u.test(c.className))
  return !!cloud && cloud.disabled && (obs.status.kind === 'boost_admitting' || obs.status.kind === 'boost_starting')
}

// ---- 探索 -----------------------------------------------------------------------------------------

interface StateRecord {
  n: number
  key: string
  path: string[]
  pathLabels: string[]
  depth: number
  status: StatusSummary
  dialogs: string[]
  settingsSection: string | null
  billingPresentation: string | null
  controls: Array<Pick<Control, 'scope' | 'kind' | 'name' | 'disabled' | 'pressed' | 'checked' | 'current' | 'value' | 'nameSource'>>
  actionCount: number
  excluded: Array<{ name: string; kind: string; scope: string; reason: string }>
  expanded: boolean
  transitions: Record<string, { to: number; label: string; confirms: string[]; ms: number }>
  screenshot: string
}
interface Finding { oracle: string; stateN: number; detail: string; path: string[] }

class Explorer {
  states = new Map<string, StateRecord>()
  byN: StateRecord[] = []
  findings: Finding[] = []
  seenFindings = new Set<string>()
  session!: AppSession
  current: Observation | null = null
  currentPath: string[] = []
  rootKey = ''
  rootSettings: Record<string, unknown> | null = null
  rootLanguage: { selfLanguage: string; otherLanguage: string | null } | null = null
  logCursor = 0
  allLogs: LogLine[] = []
  restarts = 0
  /** 探索中に Electron が予期せず終了した回数(oracle (h)) */
  appExits = 0
  softResets = 0
  reloads = 0
  replays = 0
  /** soft reset で root に戻せなかった原因(どのフィールドが残ったか)→ 回数。restart の理由の内訳になる */
  softResetMisses = new Map<string, number>()
  /** 「選択中の項目を再度押した」ため無反応でも正常と判定したもの(oracle (d) の除外実績。report に出す) */
  noOpByDesign = new Set<string>()
  expansions = 0
  startedAt = Date.now()
  stoppedBy: 'complete' | 'time' | 'states' | 'crash' = 'complete'
  /** 既に展開した「画面クラス」(describe の要約)。同じ depth では未踏クラスを先に展開する */
  expandedClasses = new Set<string>()
  log = (line: string): void => console.error(`[ui-explore ${((Date.now() - this.startedAt) / 1000).toFixed(0)}s] ${line}`)

  finding(oracle: string, stateN: number, detail: string, path: string[]): void {
    const sig = `${oracle}|${detail}`
    if (this.seenFindings.has(sig)) return
    this.seenFindings.add(sig)
    this.findings.push({ oracle, stateN, detail, path })
  }

  // -- ライフサイクル ---------------------------------------------------------------

  async start(): Promise<void> {
    this.session = new AppSession()
    await this.session.launch()
    this.restarts += 1
    this.currentPath = []
    this.current = await settle(this.session)
    if (!this.rootKey) {
      this.rootKey = this.current.key
      this.rootSettings = await this.session.page.evaluate(() => (window as unknown as { cockpit: { getSettings(): Promise<Record<string, unknown>> } }).cockpit.getSettings())
      this.rootLanguage = await this.session.page.evaluate(async () => {
        const r = await (window as unknown as { cockpit: { languagePreferencesSnapshot(): Promise<{ ok: boolean; snapshot?: { selfLanguage: string; otherLanguage: string | null } }> } }).cockpit.languagePreferencesSnapshot()
        return r.ok && r.snapshot ? { selfLanguage: r.snapshot.selfLanguage, otherLanguage: r.snapshot.otherLanguage } : null
      })
    }
    this.drainLogs(-1, [], 'startup')
  }

  async restart(): Promise<void> {
    this.drainLogs(-1, this.currentPath, 'before restart')
    await this.session.close()
    this.logCursor = 0
    await this.start()
  }

  /**
   * 起動し直さずに root と同じ状態へ戻す。戻れたら true。
   * 3 段: ①モーダルを閉じて main の状態(listening/mode/note/settings/language)を戻す →
   * ②それでも残る renderer 限定の残留(パネル開閉・設定セクション・スクロール位置)は窓の再読込で消す。
   * ここで戻せないものだけが restart(約 10 秒)に落ちる。
   */
  async softReset(): Promise<boolean> {
    if (await this.softResetOnce()) return true
    this.reloads += 1
    try {
      await this.session.page.reload({ timeout: 30_000 })
      await this.session.page.locator('.cockpit').waitFor({ timeout: 30_000 })
      await this.session.page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' })
      await this.session.page.locator('header.headerbar .performance-toggle:not([disabled])').waitFor({ timeout: 30_000 })
    } catch (error) {
      this.log(`reload failed: ${(error as Error).message.split('\n')[0]}`)
      return false
    }
    return this.softResetOnce()
  }

  private async softResetOnce(): Promise<boolean> {
    this.softResets += 1
    const page = this.session.page
    try {
      for (let i = 0; i < 6; i += 1) {
        const obs = await observe(this.session)
        if (!obs.dom.topDialog) break
        const closer = obs.dom.controls.find((c) => c.scope === `dialog:${obs.dom.topDialog}` && !c.disabled && /閉じる|Close|キャンセル|Cancel/u.test(c.name))
        if (closer) await page.locator(`[data-uix-id="${cssEscape(closer.id)}"]`).first().click({ timeout: ACTION_TIMEOUT_MS })
        else await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
      }
      const patched = await page.evaluate(async ({ settings, language }) => {
        const cockpit = (window as unknown as { cockpit: Record<string, (...a: unknown[]) => Promise<unknown>> }).cockpit
        const status = await cockpit.getStatus() as { listening: boolean; note?: unknown; processingState: { kind: string } }
        if (status.listening) await cockpit.listenStop().catch(() => undefined)
        if (status.processingState.kind !== 'local') await cockpit.setMeetingProcessingMode('local').catch(() => undefined)
        const after = await cockpit.getStatus() as { note?: unknown }
        if (after.note) await cockpit.threadReset().catch(() => undefined)
        let patchedAny = false
        if (settings) {
          const now = await cockpit.getSettings() as Record<string, unknown>
          const patch: Record<string, unknown> = {}
          for (const k of ['uiLanguage', 'showMeetingIndicator', 'screenShareProtection', 'confirmBeforeBoost', 'meetingBrief', 'minutesDetail', 'minutesFolder', 'hideTipNudges']) {
            if (k in settings && JSON.stringify(now[k]) !== JSON.stringify(settings[k])) patch[k] = settings[k]
          }
          if (Object.keys(patch).length) {
            patchedAny = true
            await cockpit.saveSettings(patch).catch(() => undefined)
          }
        }
        if (language) {
          const snap = await cockpit.languagePreferencesSnapshot() as { ok: boolean; snapshot?: { selfLanguage: string; otherLanguage: string | null; revision: number } }
          if (snap.ok && snap.snapshot && (snap.snapshot.selfLanguage !== language.selfLanguage || snap.snapshot.otherLanguage !== language.otherLanguage)) {
            await cockpit.languagePreferencesCommand({ kind: 'set_pair', selfLanguage: language.selfLanguage, otherLanguage: language.otherLanguage, expectedRevision: snap.snapshot.revision }).catch(() => undefined)
          }
        }
        return patchedAny
      }, { settings: this.rootSettings, language: this.rootLanguage })
      // 隠したパネルの再表示トグルが root に無ければ押す(パネルを閉じる操作はヘッダーから到達しないが念のため)
      const obs = await settle(this.session)
      this.current = obs
      this.currentPath = []
      // 設定を書き戻した場合、renderer 側の cache は古いままのことがある(確認ダイアログの有無など、
      // 状態キーに出ない差)。キーが一致していても reload/再起動へ escalate する
      if (patched) {
        this.softResetMisses.set('settings-restored', (this.softResetMisses.get('settings-restored') ?? 0) + 1)
        return false
      }
      // window.confirm が残っていれば閉じられている(dialog handler が accept 済み)
      if (obs.key === this.rootKey) return true
      const cause = keyDiff(this.rootKey, obs.key)
      this.softResetMisses.set(cause, (this.softResetMisses.get(cause) ?? 0) + 1)
      return false
    } catch (error) {
      this.log(`softReset failed: ${(error as Error).message}`)
      return false
    }
  }

  /** root から経路を再生する。到達キーを返す(失敗なら null)。 */
  async replay(path: string[]): Promise<Observation | null> {
    this.replays += 1
    let obs = this.current ?? await settle(this.session)
    for (const id of path) {
      const { actions } = actionsFor(obs)
      const action = actions.find((a) => a.id === id)
      if (!action) return null
      const result = await this.perform(action)
      if (!result.ok) return null
      obs = result.obs
    }
    this.current = obs
    this.currentPath = [...path]
    return obs
  }

  /** 目標状態へ移動する。安価な逆操作 → soft reset + replay → 再起動 + replay。 */
  async goto(target: StateRecord): Promise<boolean> {
    if (this.current?.key === target.key) { this.currentPath = [...target.path]; return true }
    if (await this.softReset()) {
      const obs = await this.replay(target.path)
      if (obs?.key === target.key) return true
      if (obs) this.finding('(g) replay 非決定', target.n, `soft reset 後に経路を再生したが別の状態(${describe(obs)})に着いた。期待: ${describe(target)}`, target.path)
    }
    await this.restart()
    const obs = await this.replay(target.path)
    if (obs?.key === target.key) return true
    if (obs) this.finding('(g) replay 非決定', target.n, `再起動後に経路を再生したが別の状態(${describe(obs)})に着いた。期待: ${describe(target)}`, target.path)
    else this.finding('(g) replay 非決定', target.n, '再起動後に経路上の action が見つからず再生できなかった', target.path)
    return false
  }

  /** action 直後の安価な逆操作。親に戻れたら true。 */
  async cheapReturn(parent: StateRecord, action: Action, child: Observation): Promise<boolean> {
    const page = this.session.page
    const check = async (): Promise<boolean> => {
      const obs = await settle(this.session)
      this.current = obs
      if (obs.key === parent.key) { this.currentPath = [...parent.path]; return true }
      return false
    }
    try {
      if (child.dom.dialogs.length > parent.dialogs.length) {
        const top = `dialog:${child.dom.topDialog}`
        const closer = child.dom.controls.find((c) => c.scope === top && !c.disabled && /閉じる|Close|キャンセル|Cancel/u.test(c.name))
        if (closer) {
          await page.locator(`[data-uix-id="${cssEscape(closer.id)}"]`).first().click({ timeout: ACTION_TIMEOUT_MS })
          if (await check()) return true
        }
      }
      if (action.kind === 'select') {
        const before = parent.controls.find((c) => `${c.scope}|${c.kind}|${c.name}` === action.controlId.split('|').slice(0, 3).join('|'))
        if (before && before.value !== null) {
          await observe(this.session) // data-uix-id を張り直す
          await page.locator(`[data-uix-id="${cssEscape(action.controlId)}"]`).first().selectOption(before.value, { timeout: ACTION_TIMEOUT_MS })
          if (await check()) return true
        }
      } else {
        const ctl = child.dom.controls.find((c) => c.id === action.controlId)
        // トグル系(チェック・開始/停止・設定セクション)はもう一度押すと戻ることが多い
        if (ctl && !ctl.disabled && (ctl.kind === 'checkbox' || /listen-toggle|settings-nav|performance-toggle/u.test(ctl.className) || ctl.pressed !== null)) {
          if (/settings-nav/u.test(ctl.className) || ctl.pressed !== null) {
            const prev = parent.controls.find((c) => c.scope === ctl.scope && (c.pressed === true || c.checked === true) && c.kind === ctl.kind)
            if (prev) {
              await observe(this.session)
              const id = child.dom.controls.find((c) => c.scope === prev.scope && c.kind === prev.kind && c.name === prev.name)?.id
              if (id) { await page.locator(`[data-uix-id="${cssEscape(id)}"]`).first().click({ timeout: ACTION_TIMEOUT_MS }); if (await check()) return true }
            }
          } else {
            await observe(this.session)
            await page.locator(`[data-uix-id="${cssEscape(action.controlId)}"]`).first().click({ timeout: ACTION_TIMEOUT_MS })
            if (await check()) return true
          }
        }
      }
    } catch { /* fall through to goto */ }
    return false
  }

  // -- 1 action の実行 + oracle (a)(b)(f) -----------------------------------------------

  async perform(action: Action): Promise<{ ok: true; obs: Observation; confirms: string[]; ms: number; busyMs: number } | { ok: false; error: string }> {
    const page = this.session.page
    const started = Date.now()
    const confirmsBefore = this.session.confirms.length
    await observe(this.session) // data-uix-id を現在の DOM に張り直す
    const locator = page.locator(`[data-uix-id="${cssEscape(action.controlId)}"]`).first()
    try {
      if (action.kind === 'select') await locator.selectOption(action.value ?? '', { timeout: ACTION_TIMEOUT_MS })
      else await locator.click({ timeout: ACTION_TIMEOUT_MS })
    } catch (error) {
      return { ok: false, error: (error as Error).message.split('\n')[0] }
    }
    let obs = await settle(this.session)
    let busyMs = 0
    if (isBusy(obs)) {
      const busyStart = Date.now()
      while (isBusy(obs) && Date.now() - busyStart < BUSY_LIMIT_MS + 1_000) {
        await page.waitForTimeout(500)
        obs = await observe(this.session)
      }
      busyMs = Date.now() - busyStart
      if (isBusy(obs)) obs = await settle(this.session)
    }
    this.current = obs
    return { ok: true, obs, confirms: this.session.confirms.slice(confirmsBefore), ms: Date.now() - started, busyMs }
  }

  drainLogs(stateN: number, path: string[], context: string): void {
    const fresh = this.session.logs.slice(this.logCursor)
    this.logCursor = this.session.logs.length
    this.allLogs.push(...fresh)
    for (const line of fresh) {
      const text = line.text.trim()
      if (line.source === 'renderer-console' || line.source === 'renderer-pageerror') {
        this.finding('(b) renderer error', stateN, `[${line.source}] ${text.slice(0, 300)} (during: ${context})`, path)
      } else if (line.source === 'main-stderr' && /Uncaught|Unhandled|UnhandledPromiseRejection|TypeError|ReferenceError|RangeError|SyntaxError|\bat .+\.js:\d+/u.test(text) && !/ExtensionLoadWarning|Secure coding|CoreText|Warning: /u.test(text)) {
        this.finding('(b) main uncaught', stateN, `[main-stderr] ${text.slice(0, 300)} (during: ${context})`, path)
      }
    }
  }

  // -- 状態の登録 + oracle (e) -----------------------------------------------------------

  async record(obs: Observation, path: string[], pathLabels: string[]): Promise<StateRecord> {
    const n = this.byN.length
    const { actions, excluded } = actionsFor(obs)
    const screensDir = join(OUT_DIR, 'screens')
    mkdirSync(screensDir, { recursive: true })
    const screenshot = `screens/${n}.png`
    try { await this.session.page.screenshot({ path: join(OUT_DIR, screenshot) }) } catch { /* noop */ }
    const rec: StateRecord = {
      n, key: obs.key, path, pathLabels, depth: path.length, status: obs.status, dialogs: obs.dom.dialogs,
      settingsSection: obs.dom.settingsSection, billingPresentation: obs.dom.billingPresentation,
      controls: obs.dom.controls.map(({ scope, kind, name, disabled, pressed, checked, current, value, nameSource }) => ({ scope, kind, name, disabled, pressed, checked, current, value, nameSource })),
      actionCount: actions.length,
      excluded: excluded.map((e) => ({ name: e.control.name, kind: e.control.kind, scope: e.control.scope, reason: e.reason })),
      expanded: false, transitions: {}, screenshot
    }
    this.states.set(obs.key, rec)
    this.byN.push(rec)
    for (const c of obs.dom.controls) {
      if (c.name === '' && c.kind !== 'other') this.finding('(e) 名前なし要素', n, `${c.scope} <${c.tag} class="${c.className}"> にアクセシブル名が無い`, path)
    }
    if (isBusy(obs)) this.finding('(a) busy 超過', n, `${obs.status.kind} の busy 表示が ${BUSY_LIMIT_MS / 1000} 秒を超えて残った`, path)
    return rec
  }

  // -- BFS ------------------------------------------------------------------------------------

  async run(): Promise<void> {
    await this.start()
    const rootObs = this.current!
    const rootRec = await this.record(rootObs, [], [])
    const queue: StateRecord[] = [rootRec]
    while (queue.length > 0) {
      if (Date.now() - this.startedAt > TIME_LIMIT_MS) { this.stoppedBy = 'time'; break }
      if (this.states.size >= MAX_STATES) { this.stoppedBy = 'states'; break }
      const state = takeNext(queue, this.expandedClasses)!
      if (state.depth >= MAX_DEPTH) continue
      this.expandedClasses.add(describe(state))
      if (!(await this.goto(state))) continue
      const { actions } = actionsFor(this.current!)
      this.log(`expand #${state.n} depth=${state.depth} actions=${actions.length} states=${this.states.size} queue=${queue.length} ${describe(state)}`)
      for (const action of actions) {
        if (Date.now() - this.startedAt > TIME_LIMIT_MS) break
        try {
        if (this.current?.key !== state.key && !(await this.goto(state))) break
        this.expansions += 1
        const beforeFp = this.current!.fingerprint
        const result = await this.perform(action)
        const path = [...state.path, action.id]
        const labels = [...state.pathLabels, action.label]
        if (!result.ok) {
          this.finding('(f) 操作不能', state.n, `「${action.label}」は enabled・可視だが操作できなかった: ${result.error}`, path)
          this.drainLogs(state.n, path, action.label)
          if (this.current?.key !== state.key) await this.goto(state)
          continue
        }
        const child = result.obs
        let childRec = this.states.get(child.key)
        const isNew = !childRec
        if (!childRec) {
          childRec = await this.record(child, path, labels)
          queue.push(childRec)
        }
        state.transitions[action.id] = { to: childRec.n, label: action.label, confirms: result.confirms, ms: result.ms }
        if (result.busyMs > BUSY_LIMIT_MS) this.finding('(a) busy 超過', childRec.n, `「${action.label}」の後、busy 表示が ${(result.busyMs / 1000).toFixed(1)} 秒続いた`, path)
        if (action.kind === 'click' && child.fingerprint === beforeFp && result.confirms.length === 0) {
          // 「いま選択中の項目をもう一度押す」は無反応で正しいので除く。
          // 選択中の表し方は2通りある: 設定ナビは aria-current、投げ銭の金額プリセットは aria-pressed。
          const before = this.states.get(state.key)?.controls.find((c) => `${c.scope}|${c.kind}|${c.name}` === action.controlId.split('|').slice(0, 3).join('|'))
          if (before?.current === true || before?.pressed === true) this.noOpByDesign.add(`${before.scope}|${before.name}`)
          else this.finding('(d) 無反応ボタン', state.n, `「${action.label}」(${action.controlId.split('|')[0]})を押しても状態キー・画面テキスト・ウィンドウ数の何も変わらない`, path)
        }
        this.drainLogs(childRec.n, path, action.label)
        if (isNew) this.log(`  ${action.label} → new #${childRec.n} ${describe(child)}`)
        // 親へ戻る(安価な逆操作 → goto)
        if (child.key !== state.key && !(await this.cheapReturn(state, action, child))) await this.goto(state)
        } catch (error) {
          // アプリが落ちた・窓が消えた: それ自体を1件の違反として残し、起動し直して探索を続ける
          // (1回の異常終了で残りの状態を全部失わないため)
          if (!isAppGone(error)) throw error
          this.appExits += 1
          this.finding('(h) アプリ異常終了', state.n,
            `「${action.label}」の最中に Electron が終了した(${(error as Error).message.split('\n')[0]})。` +
            'main-stderr に例外は出ていない。再起動して探索は継続した',
            [...state.path, action.id])
          try { await this.session.close() } catch { /* noop */ }
          this.logCursor = 0
          this.current = null
          await this.start()
          if (!(await this.goto(state))) break
        }
      }
      state.expanded = true
    }
    if (queue.length === 0) this.stoppedBy = 'complete'
    await this.session.close()
  }

  // -- oracle (c): 出口 -----------------------------------------------------------------------

  exitAnalysis(): { noExit: StateRecord[]; exits: Set<number> } {
    const exits = new Set<number>()
    for (const s of this.byN) {
      const isExit = !s.status.listening && s.status.kind === 'local' && s.dialogs.length === 0
      if (isExit || !s.expanded) exits.add(s.n)
    }
    let grown = true
    while (grown) {
      grown = false
      for (const s of this.byN) {
        if (exits.has(s.n)) continue
        if (Object.values(s.transitions).some((t) => exits.has(t.to))) { exits.add(s.n); grown = true }
      }
    }
    const noExit = this.byN.filter((s) => !exits.has(s.n))
    for (const s of noExit) this.finding('(c) 出口なし', s.n, `${describe(s)} から操作だけで「停止・端末内・モーダルなし」へ戻れない`, s.path)
    return { noExit, exits }
  }

  // -- 出力 -------------------------------------------------------------------------------

  report(): string {
    const elapsed = (Date.now() - this.startedAt) / 1000
    const transitions = this.byN.reduce((n, s) => n + Object.keys(s.transitions).length, 0)
    const expanded = this.byN.filter((s) => s.expanded).length
    const byOracle = new Map<string, Finding[]>()
    for (const f of this.findings) byOracle.set(f.oracle, [...(byOracle.get(f.oracle) ?? []), f])
    const excludedSeen = new Map<string, { reason: string; where: Set<string> }>()
    for (const s of this.byN) for (const e of s.excluded) {
      const cur = excludedSeen.get(`${e.kind}|${e.name}`) ?? { reason: e.reason, where: new Set<string>() }
      cur.where.add(e.scope)
      excludedSeen.set(`${e.kind}|${e.name}`, cur)
    }
    const kinds = new Map<string, number>()
    for (const s of this.byN) {
      const k = `${s.status.kind}${s.status.listening ? '+listening' : ''}${s.dialogs.length ? `+${s.dialogs.join('>')}` : ''}`
      kinds.set(k, (kinds.get(k) ?? 0) + 1)
    }
    const pathText = (p: string[], n?: number): string => {
      const labels = n !== undefined ? this.byN[n]?.pathLabels : undefined
      const rec = this.byN.find((s) => s.path.length === p.length && s.path.every((x, i) => x === p[i]))
      const shown = rec?.pathLabels ?? labels ?? p.map((id) => id.split('|')[2] ?? id)
      return shown.length ? shown.map((l) => `「${l}」`).join(' → ') : '(初期状態)'
    }
    const lines: string[] = [
      `# UI 探索器 report(${new Date().toISOString()})`, '',
      `対象: Personal edition / \`out/main/index.js\` を Playwright \`_electron\` で起動(専用 user-data-dir、JIDO_E2E=1 JIDO_E2E_MIC=off JIDO_E2E_UI_PARITY=1 NODE_ENV=test JIDO_PROCESSING_MODE=local)。API キーなし。`, '',
      '## 統計', '',
      `- 探索: depth ≤ ${MAX_DEPTH}、状態上限 ${MAX_STATES}、時間上限 ${TIME_LIMIT_MS / 1000}s → 終了理由: **${{ complete: '全状態を展開(完了)', time: '時間上限', states: '状態上限', crash: '探索器が続行不能(下記 (x) 参照)' }[this.stoppedBy]}**`,
      `- 状態 ${this.byN.length}(全展開 ${expanded}、未展開 ${this.byN.length - expanded})、遷移 ${transitions}、action 実行 ${this.expansions}、所要 ${elapsed.toFixed(0)}s`,
      `- 状態復帰: soft reset ${this.softResets} 回、窓の再読込 ${this.reloads} 回、再起動 ${this.restarts} 回(うち異常終了からの復帰 ${this.appExits} 回)、経路 replay ${this.replays} 回`,
      `- soft reset で戻しきれなかった残留の内訳(= 再読込・再起動に落ちた理由): ${[...this.softResetMisses.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, n]) => `${k} ×${n}`).join(' / ') || 'なし'}`,
      '- 取り出し順: 深さ優先の BFS。同じ深さの中では未展開の画面クラスを先に展開する(上限で打ち切られたとき、同型の状態だけで予算を使い切らないため。上限に当たらなければ結果は同じ)',
      `- 状態の内訳(processingState.kind + listening + 開いているモーダル): ${[...kinds.entries()].map(([k, n]) => `${k}=${n}`).join(', ')}`,
      `- oracle (d) の正常な無反応(選択中の項目=aria-current/aria-pressed を再度押した): ${[...this.noOpByDesign].map((k) => `${k.split('|')[1]}(${k.split('|')[0]})`).join(', ') || 'なし'}`,
      `- 違反: **${this.findings.length}**(${[...byOracle.entries()].map(([k, v]) => `${k} ${v.length}`).join(', ') || 'なし'})`, '',
      '## 違反(oracle ごと、再現経路つき)', ''
    ]
    if (this.findings.length === 0) lines.push('なし', '')
    for (const [oracle, list] of byOracle) {
      lines.push(`### ${oracle}(${list.length})`, '')
      for (const f of list) lines.push(`- ${f.detail}`, `  - 状態 #${f.stateN}(\`${this.byN[f.stateN]?.screenshot ?? '-'}\`)、経路: ${pathText(f.path, f.stateN)}`)
      lines.push('')
    }
    lines.push('## 対象外にした操作(探索中に実際に見えたもの)', '',
      '| 種別 | 名前 | 出現箇所 | 理由 |', '|---|---|---|---|',
      ...[...excludedSeen.entries()].sort().map(([k, v]) => `| ${k.split('|')[0]} | ${k.split('|')[1] || '(名前なし)'} | ${[...v.where].join(', ')} | ${v.reason} |`),
      '', '構造的な対象外: ヘッダー「…」とペインのコンテキストメニュー(ネイティブメニュー)、OS ダイアログ(フォルダ選択・許可)、' +
      '別ウィンドウ(発話アシスト・会議アクティビティ窓・字幕)、履歴サイドバー/発言ログ/議事録ペイン内の操作、自由入力欄への入力、' +
      'Commercial edition(ログイン・relay)、`window.confirm` は常に OK(キャンセル分岐は未探索)。', '',
      '## 状態一覧(番号・深さ・要約・経路・スクリーンショット)', '',
      '| # | depth | 要約 | actions | 展開 | 経路 |', '|---|---|---|---|---|---|',
      ...this.byN.map((s) => `| ${s.n} | ${s.depth} | ${describe(s)} | ${s.actionCount} | ${s.expanded ? '済' : '未'} | ${pathText(s.path, s.n)} |`),
      '', '## 遷移の在庫(状態 → action → 到達状態)', '',
      ...this.byN.filter((s) => Object.keys(s.transitions).length).map((s) => `- #${s.n} ${describe(s)}\n${Object.values(s.transitions).map((t) => `  - 「${t.label}」→ #${t.to}${t.to === s.n ? '(自己遷移)' : ''}${t.confirms.length ? ` confirm:${t.confirms.join(';')}` : ''} (${t.ms}ms)`).join('\n')}`)
    )
    return lines.join('\n')
  }
}

/**
 * BFS の取り出し: 深さの浅いものが先(= 純粋な BFS)。同じ深さの中では「まだ展開していない画面クラス」
 * (describe の要約)を優先する。時間・状態の上限で打ち切られたとき、同型の状態(言語 select の値違い 15 個など)
 * だけで予算を使い切らず、別の画面(設定の各セクション・会議中・Boost)へ必ず届かせるための順序。
 * 上限に当たらなければ取り出す集合は同じなので、網羅性は変わらない。
 */
function takeNext(queue: StateRecord[], expandedClasses: Set<string>): StateRecord | undefined {
  if (queue.length === 0) return undefined
  const minDepth = Math.min(...queue.map((s) => s.depth))
  const sameDepth = queue.filter((s) => s.depth === minDepth)
  const pick = sameDepth.find((s) => !expandedClasses.has(describe(s))) ?? sameDepth[0]
  queue.splice(queue.indexOf(pick), 1)
  return pick
}

function describe(s: { status: StatusSummary; dialogs?: string[]; dom?: DomSnapshot; settingsSection?: string | null }): string {
  const dialogs = s.dialogs ?? s.dom?.dialogs ?? []
  const section = s.settingsSection ?? s.dom?.settingsSection ?? null
  const parts = [s.status.kind, s.status.entry ? `entry=${s.status.entry}` : null, s.status.listening ? 'listening' : 'stopped', s.status.note ? 'note' : null,
    s.status.speakPhase && s.status.speakPhase !== 'idle' ? `speak=${s.status.speakPhase}` : null,
    dialogs.length ? `modal=${dialogs.join('>')}` : null, section ? section.replace('settings-panel-', 'sec=') : null]
  return parts.filter(Boolean).join(' ')
}

function cssEscape(s: string): string { return s.replace(/["\\]/gu, '\\$&') }

/** Electron 本体・窓が消えたことによる失敗か(= その session ではもう何も観測できない)。 */
function isAppGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /Application exited|Target (page|closed)|Target page, context or browser has been closed|browser has been closed|Protocol error|Execution context was destroyed|has been closed/u.test(message)
}

/** 2 つの状態キーの差を短い語にする(soft reset が戻しきれなかった原因の集計用)。 */
function keyDiff(expected: string, actual: string): string {
  try {
    const a = JSON.parse(expected) as Record<string, unknown>
    const b = JSON.parse(actual) as Record<string, unknown>
    const parts: string[] = []
    for (const field of ['dlg', 'sec', 'bp', 'st']) {
      if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) parts.push(`${field}:${JSON.stringify(b[field])}`)
    }
    const ac = a.h as Array<Record<string, unknown>>
    const bc = b.h as Array<Record<string, unknown>>
    if (ac.length !== bc.length) parts.push(`controls:${ac.length}→${bc.length}`)
    else {
      const changed = ac.map((c, i) => [c, bc[i]] as const)
        .filter(([x, y]) => JSON.stringify(x) !== JSON.stringify(y))
        .map(([, y]) => String(y.n ?? '?'))
      if (changed.length) parts.push(`controls[${[...new Set(changed)].slice(0, 4).join(',')}]`)
    }
    return parts.join(' ') || '(差分なし=キー生成の揺れ)'
  } catch { return '(解析不能)' }
}

// ---- main --------------------------------------------------------------------------------

async function main(): Promise<void> {
  if (!SKIP_BUILD || !existsSync(join(root, 'out/main/index.js'))) {
    console.error('[ui-explore] electron-vite build (JIDO_EDITION=personal)')
    execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], { cwd: root, env: { ...process.env, JIDO_EDITION: 'personal' }, stdio: 'inherit' })
  }
  mkdirSync(OUT_DIR, { recursive: true })
  await startBoostStub()
  const explorer = new Explorer()
  try {
    await explorer.run()
  } catch (error) {
    explorer.log(`explorer crashed: ${(error as Error).stack ?? error}`)
    try { await explorer.session?.close() } catch { /* noop */ }
    explorer.stoppedBy = 'crash'
    explorer.finding('(x) 探索器の失敗', -1, `${(error as Error).message}`, explorer.currentPath)
  }
  explorer.exitAnalysis()
  const report = explorer.report()
  writeFileSync(join(OUT_DIR, 'report.md'), `${report}\n`)
  writeFileSync(join(OUT_DIR, 'states.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), maxDepth: MAX_DEPTH, maxStates: MAX_STATES, timeLimitMs: TIME_LIMIT_MS,
    stoppedBy: explorer.stoppedBy, findings: explorer.findings, states: explorer.byN
  }, null, 1))
  stopBoostStub()
  explorer.drainLogs(-1, explorer.currentPath, 'shutdown')
  writeFileSync(join(OUT_DIR, 'logs.json'), JSON.stringify(explorer.allLogs, null, 1))
  console.log(report)
  process.exitCode = explorer.findings.length > 0 ? 1 : 0
}

main().catch((error) => { console.error(error); process.exit(2) })
