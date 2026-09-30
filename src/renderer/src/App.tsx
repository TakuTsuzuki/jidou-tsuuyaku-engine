import { PricingModelProvider, usePricingModel, usePricingRefresh } from './billing/PricingModelProvider'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import type {
  AppStatus,
  LiveMinutes,
  MinutesExportResult,
  PttKey,
  SafeSettings,
  SettingsPatch,
  SpeakState,
  TranscriptDisplayPreferences
} from '@shared/types'
import { DEFAULT_TRANSCRIPT_DISPLAY } from '@shared/types'
import { TranscriptState } from './transcriptState'
import { connectTranscript } from './transcriptConnection'
import { IPC } from '@shared/ipc'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import type { HistoryEntry, HistoryFolder, HistorySessionData } from '@shared/history'
import {
  DEFAULT_UI_LAYOUT,
  resolveRightDrag,
  resolveSidebarDrag,
  type UiLayout
} from '@shared/cockpitLayout'
import { LiveTranscriptPane, type SegmentMenuPayload } from './components/TranscriptPane'
import { ErrorBoundary } from './components/ErrorBoundary'
import { MinutesPanel, minutesToMarkdown } from './components/MinutesPanel'
import { MinutesDraftDialog } from './components/MinutesDraftDialog'
import type { MinutesDraftSaveResult } from '@shared/minutesV2/types'
import { SpeakBar } from './components/SpeakBar'
import { HeaderBar } from './components/HeaderBar'
import { HistorySidebar } from './components/HistorySidebar'
import { SettingsModal } from './components/SettingsModal'
import { SetupGuideModal } from './components/SetupGuideModal'
import { BoostConfirmDialog } from './components/BoostConfirmDialog'
import { OperationalStatusNotice } from './components/OperationalStatusNotice'
// S33-4b: 音声の再生・sink解決・流量報告はmain所有のネイティブ再生へ移設した。
// rendererが受け取るのは表示イベント(SPEAK_AUDIO_MARKER / SPEAK_PLAYBACK_POSITION)のみ
import {
  currentMarkerIndex,
  type SpeakMarker,
  type SpeakPlaybackPosition
} from '@shared/playbackPosition'
import { useLanguagePreferences } from './language/LanguagePreferencesProvider'
import { isSelectableLanguageId } from '@shared/coreLanguages'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { LanguagePreferenceNotices } from './components/language/LanguagePreferenceNotices'
import { createEditionBillingGateway, SHOW_TICKET_CHIP, AccountBillingSurface, EditionAccountEntry, HAS_ACCOUNT_ENTRY } from '@edition/renderer'
import { PlanSheet, PowerUpSheet, TipJarSheet } from './billing/SmallSheets'
import { OnedariCard, useOnedari } from 'onedari/react'
import { PRODUCTS, patternsFor, type CatalogVisual } from 'onedari/catalog'
import { OnedariVisual, onedariBody } from './onedari/Visuals'
import { onedariStore, readPaidFacts, takeForcedPatternId } from './onedari/host'
import {
  billingStateSyncEvent,
  dispatchBillingEvent,
  initialBillingState,
  purchaseStatusEventFromWire,
  type BillingEffect,
  type BillingEvent
} from './billing/reducer'
import type {
  BillingState,
  ConsentDocument,
  MoneySnapshot,
  PriceSnapshot,
  PurchaseActionPresentation
} from './billing/types'
import { parseMoneySnapshot } from './billing/types'
import { billingModeForSpeakPhase, quotaBadgePresentation } from './billing/format'
import { resolveResponsivePanels, type CompactPanel } from './responsiveLayout'
import { boostSelected, effectiveProcessingMode, simultaneousMenuState, type BoostAction } from '@shared/processingState'
import {
  LIVE_MINUTES_DEFAULT_DETAIL,
  isMinutesDetail,
  type MinutesDetail
} from '@shared/minutesDetail'
import { localMeetingRetentionDisclosure } from '@shared/retention'
import { normalizeTranscriptDisplay } from '@shared/transcriptView'
import { useUiLanguage } from './language/UiLanguageProvider'
import { useMinutesStudioEntitlement } from './billing/useMinutesStudioEntitlement'
import { MyCalendarsSheet } from './components/MyCalendarsSheet'
import type { MyCalendarsView } from '@shared/myCalendars'

function billingParityEvents(name: unknown): readonly BillingEvent[] | null {
  const purchase = (
    serverPurchase: BillingState['serverPurchase'],
    watcher: BillingState['watcher'],
    activeAttemptId: string | null = 'pur_e2e_read_only'
  ): BillingEvent => ({
    type: 'PURCHASE_STATUS_SYNC',
    activeAttemptId,
    serverPurchase,
    watcher,
    supportReference: serverPurchase === 'needs_review' ? 'psr_e2e_read_only' : null,
    localSupportReference: watcher === 'transport_error' ? 'loc_e2e_read_only' : null
  })
  switch (name) {
    case 'loading': return [{ type: 'SNAPSHOT_LOADING' }]
    case 'empty': return [{ type: 'SNAPSHOT_LOADING' }, { type: 'SNAPSHOT_INVALID' }]
    case 'checkout_ready': return [purchase('checkout_ready', 'active')]
    case 'processing': return [purchase('payment_processing', 'active')]
    case 'credited': return [purchase('credited', 'idle')]
    case 'expired': return [purchase('expired', 'idle')]
    case 'needs_review': return [purchase('needs_review', 'idle')]
    case 'delayed': return [purchase('payment_processing', 'delayed')]
    case 'paused': return [purchase('payment_processing', 'monitoring_paused')]
    case 'offline': return [purchase(null, 'transport_error', null)]
    default: return null
  }
}

/**
 * コクピット v2(docs/DESIGN-UI-COCKPIT-V2.md §2)
 * ┌─サイドバー─┬─ヘッダー(開始/同時通訳/言語/状態/メニュー/設定)─────┐
 * │ 履歴(上下貫通)├─発言ログ(全縦+下端に発話ドック)─┬─リアルタイム議事録─┤
 * └──────────┴─────────────────────┴─────────────┘
 * 境界はドラッグでリサイズ(S26-5)。共有セーフモード(S22)でサイドバー等を隠す。
 */
export function App(): React.JSX.Element {
  return <PricingModelProvider><AppContent /></PricingModelProvider>
}

function AppContent(): React.JSX.Element {
  const { enabled: minutesStudioEnabled, refresh: refreshMinutesStudioEntitlement } = useMinutesStudioEntitlement()
  const pricingView = usePricingModel()
  const refreshPricing = usePricingRefresh()
  const languagePreferences = useLanguagePreferences()
  const uiLanguage = useUiLanguage()
  const [transcript] = useState(() => new TranscriptState())
  const hasTranscript = useSyncExternalStore(transcript.subscribe, transcript.hasFinal)
  const [liveMinutes, setLiveMinutes] = useState<LiveMinutes | null>(null)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [speakState, setSpeakState] = useState<SpeakState>({ phase: 'idle' })
  const [draftEn, setDraftEn] = useState('')
  const [exporting, setExporting] = useState(false)
  // S49: 議事録パネルの全体更新/粒度変更(即時再生成。ファイルは書かない)
  const [refreshingMinutes, setRefreshingMinutes] = useState(false)
  const [minutesDetail, setMinutesDetail] = useState<MinutesDetail>(LIVE_MINUTES_DEFAULT_DETAIL)
  const [showSettings, setShowSettings] = useState(false)
  const [boostConfirmOpen, setBoostConfirmOpen] = useState(false)
  /** S37-A1: a Cloud action needed an account; the sidebar account entry answers it (never a modal over the meeting). */
  const [accountSignInRequest, setAccountSignInRequest] = useState<number | null>(null)
  const [boostIntent, setBoostIntent] = useState<'performance' | 'simultaneous'>('performance')
  const [boostWorking, setBoostWorking] = useState(false)
  const [boostResumeSignal, setBoostResumeSignal] = useState(0)
  const [settingsSuspended, setSettingsSuspended] = useState(false)
  const [billingState, setBillingState] = useState<BillingState>(initialBillingState)
  const [billingMoney, setBillingMoney] = useState<MoneySnapshot | null>(null)
  const [billingPresentation, setBillingPresentation] = useState<
    'design_preview' | 'live_catalog' | 'personal_reference' | null
  >(null)
  const [commercialRunway, setCommercialRunway] = useState<import('./billing/types').CommercialRunwaySnapshot | null>(null)
  const [billingPrice, setBillingPrice] = useState<PriceSnapshot | null>(null)
  const [billingAction, setBillingAction] = useState<PurchaseActionPresentation | null>(null)
  const [billingSnapshotId, setBillingSnapshotId] = useState<string | null>(null)
  const [billingLegalDocuments, setBillingLegalDocuments] = useState<readonly ConsentDocument[]>([])
  const [billingBanner, setBillingBanner] = useState<'warning' | 'exhausted' | null>(null)
  const [billingAnnouncement, setBillingAnnouncement] = useState<{ id: number; message: string } | null>(null)
  // S26-8: クリッカブルステータスから設定を開く時の節指定(LLMバッジ→apiKey等)
  const [settingsFocus, setSettingsFocus] = useState<'apiKey' | 'devices' | 'consent' | 'calendar' | null>(null)
  // S78-4: 自分のカレンダーが未設定・失効なら、リンクするときに一度だけ聞く(会議中・設定を開いている間は出さない)
  const [myCalendarsAsk, setMyCalendarsAsk] = useState<MyCalendarsView | null>(null)
  const myCalendarsSettledRef = useRef(false)
  /** 起動時の OS の許可ダイアログ(S73-6)を待っている間だけ、前面に戻ったときにも確かめる(許可前は予定を読まないので会議の開始と競合しない) */
  const awaitingCalendarAccessRef = useRef(false)
  // S31-1: 通訳ボタンのキーバッジ用。refではなくstateで持つ(⚙で変えたら即座に見た目へ出す)
  const [pttKey, setPttKey] = useState<PttKey>('fn')
  const [showGuide, setShowGuide] = useState(false)
  const [virtualMicMissing, setVirtualMicMissing] = useState(false)
  // S15-2/R22-3: 逐次通訳の文マーカーと再生位置ハイライト
  const [speakMarkers, setSpeakMarkers] = useState<SpeakMarker[]>([])
  const [playingMarkerIndex, setPlayingMarkerIndex] = useState(-1)
  const [playedBytes, setPlayedBytes] = useState(0)
  // S26/S26-6: 会議履歴(フォルダ含む)と閲覧モード
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([])
  const [historyFolders, setHistoryFolders] = useState<HistoryFolder[]>([])
  const [viewing, setViewing] = useState<HistorySessionData | null>(null)
  const [liveBadge, setLiveBadge] = useState(0)
  // S26-5: 3カラムレイアウト(スプリッタ幅・折りたたみ)。設定から復元
  const [layout, setLayout] = useState<UiLayout>(DEFAULT_UI_LAYOUT)
  const [transcriptDisplay, setTranscriptDisplay] = useState<TranscriptDisplayPreferences>(
    DEFAULT_TRANSCRIPT_DISPLAY
  )
  const [compactViewport, setCompactViewport] = useState(false)
  const [viewportExtent, setViewportExtent] = useState({ width: 420, height: 640 })
  const [compactPanel, setCompactPanel] = useState<CompactPanel>(null)
  const prevSpeakPhase = useRef<SpeakState['phase']>('idle')
  // S18-1: ネイティブ再生のプレイヤー世代(playback-stalled自動復旧で進む)。
  // 世代が変わったら再生位置0リセットなので、live中は旧基準のマーカーを破棄する
  const playbackGeneration = useRef(-1)
  const minutesRefreshTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settingsRef = useRef<SafeSettings | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const billingGatewayRef = useRef(createEditionBillingGateway())
  const billingOriginRef = useRef<'header' | 'banner' | 'settings' | 'boost'>('header')
  const headerBillingButtonRef = useRef<HTMLButtonElement>(null)
  const bannerBillingButtonRef = useRef<HTMLButtonElement>(null)
  const settingsBillingButtonRef = useRef<HTMLButtonElement>(null)
  const settingsDiagnosticButtonRef = useRef<HTMLButtonElement>(null)
  const settingsModalRef = useRef<HTMLDivElement>(null)
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null)
  const performanceButtonRef = useRef<HTMLButtonElement>(null)
  const boostReturnFocusRef = useRef<HTMLElement | null>(null)
  const boostResumeIntentRef = useRef<{
    intent: 'performance' | 'simultaneous'
    generation: number
  } | null>(null)
  const setupGuideReturnFocusRef = useRef<HTMLElement | null>(null)
  const setupGuideFromSettingsRef = useRef(false)
  const settingsScrollTopRef = useRef(0)
  const billingLoadGenerationRef = useRef(0)
  const billingStateRef = useRef<BillingState>(initialBillingState())
  const layoutRef = useRef<UiLayout>(DEFAULT_UI_LAYOUT)
  const viewingRef = useRef(false)
  layoutRef.current = layout
  viewingRef.current = viewing !== null
  billingStateRef.current = billingState

  const openSettingsModal = useCallback((focus: 'apiKey' | 'devices' | 'consent' | 'calendar' | null = null): void => {
    settingsReturnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setSettingsFocus(focus)
    setShowSettings(true)
  }, [])

  const executeBillingEffect = useCallback((effect: BillingEffect): void => {
    switch (effect.type) {
      case 'DEVELOPER_UNKNOWN_EVENT':
        console.warn(`[billing] ignored unknown event: ${effect.eventType}`)
        return
      case 'ANNOUNCE_CREDITED':
        setBillingBanner(null)
        setBillingAnnouncement((previous) => ({
          id: (previous?.id ?? 0) + 1,
          message: uiLanguage.text(
            '残高へ反映しました。クラウド処理への復帰を確認しています。',
            'Allowance added. Checking whether cloud processing can resume.'
          )
        }))
        if (billingOriginRef.current === 'boost' && boostResumeIntentRef.current) {
          setBoostResumeSignal((value) => value + 1)
        }
    }
  }, [uiLanguage])

  const dispatchBilling = useCallback((event: BillingEvent | unknown) => {
    const transition = dispatchBillingEvent(billingStateRef.current, event, executeBillingEffect)
    billingStateRef.current = transition.state
    setBillingState(transition.state)
    return transition
  }, [executeBillingEffect])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width: 420px)')
    const sync = (): void => {
      // Electron page zoom can shrink the rendered viewport without changing the
      // width used by matchMedia. Include the live layout/visual viewport so 200%
      // zoom receives the same one-column treatment as a native 320px window.
      const compact = query.matches
        || window.innerWidth <= 420
        || (window.visualViewport?.width ?? Number.POSITIVE_INFINITY) <= 420
      setViewportExtent({ width: window.innerWidth, height: window.innerHeight })
      setCompactViewport(compact)
      if (!compact) setCompactPanel(null)
    }
    sync()
    query.addEventListener('change', sync)
    window.addEventListener('resize', sync)
    window.visualViewport?.addEventListener('resize', sync)
    return () => {
      query.removeEventListener('change', sync)
      window.removeEventListener('resize', sync)
      window.visualViewport?.removeEventListener('resize', sync)
    }
  }, [])

  useEffect(() => {
    if (!compactViewport || compactPanel === null) return
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setCompactPanel(null)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [compactPanel, compactViewport])

  useEffect(() => {
    const receiveLiveMinutes = (value: unknown): void => {
      const live = value as LiveMinutes | null
      setLiveMinutes(live)
      if (isMinutesDetail(live?.detail)) setMinutesDetail(live.detail)
      if (minutesRefreshTimeout.current) clearTimeout(minutesRefreshTimeout.current)
      minutesRefreshTimeout.current = null
      setRefreshingMinutes(false)
    }
    const receiveSpeakState = (value: unknown): void => {
      const st = value as SpeakState
      setSpeakState(st)
      // §2.3: 通訳キー操作・同時通訳の開始(=会議が動き出した)で閲覧モードから自動復帰
      if (st.phase !== 'idle') setViewing(null)
      // 新しい発話サイクルへの遷移で前回のマーカーと再生位置を破棄する。
      // liveは同時通訳セッションごとにマーカー連番・音声バイト位置が0へ戻る。
      if (
        st.phase !== prevSpeakPhase.current &&
        (st.phase === 'idle' || st.phase === 'recording' || st.phase === 'live')
      ) {
        setSpeakMarkers([])
        setPlayingMarkerIndex(-1)
        setPlayedBytes(0)
      }
      prevSpeakPhase.current = st.phase
    }
    let speakStatePushSeen = false
    let liveMinutesPushSeen = false
    const offs = [
      window.cockpit ? connectTranscript(transcript, window.cockpit, {
        onStatus: setStatus,
        onSegment: (segment, isNew) => {
          if (viewingRef.current && segment.isFinal && isNew) setLiveBadge(b => b + 1)
        },
        onReset: () => setLiveBadge(0)
      }) : undefined,
      window.cockpit?.on(IPC.M2R.LIVE_MINUTES, (value) => {
        liveMinutesPushSeen = true
        receiveLiveMinutes(value)
      }),
      window.cockpit?.on(IPC.M2R.SPEAK_STATE, (s) => {
        speakStatePushSeen = true
        receiveSpeakState(s)
      }),
      window.cockpit?.on(IPC.M2R.SPEAK_AUDIO_MARKER, (m) => {
        const marker = m as SpeakMarker
        setSpeakMarkers((prev) => {
          const next = [...prev, marker]
          return prevSpeakPhase.current === 'live' ? next.slice(-100) : next
        })
      }),
      // S33-4b: 再生はmain所有のネイティブヘルパー。rendererは再生位置イベントを表示に使うだけ
      window.cockpit?.on(IPC.M2R.SPEAK_PLAYBACK_POSITION, (p) => {
        const position = p as SpeakPlaybackPosition
        // 経路不成立(仮想マイク不在等)は⚠「相手に未送出」表示(S8-4のrouted判定の後継)
        setVirtualMicMissing(!position.routed)
        if (playbackGeneration.current !== position.generation) {
          playbackGeneration.current = position.generation
          // S18-1: live中の世代交代(playback-stalled自動復旧)は再生位置0リセット。
          // mainも送出バイト基準を0へ揃えるので、旧基準のマーカーは破棄して整合させる
          if (prevSpeakPhase.current === 'live') setSpeakMarkers([])
        }
        setPlayedBytes(position.playedBytes)
      }),
      window.cockpit?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, (payload) => {
        if (typeof payload !== 'object' || payload === null) return
        const event = payload as { type?: unknown; purchase?: unknown; money?: unknown; level?: unknown }
        if (event.type === 'account_invalidated') {
          refreshPricing(null)
          billingLoadGenerationRef.current += 1
          setBillingMoney(null)
          setCommercialRunway(null)
          setBillingBanner(null)
          setBillingAnnouncement(null)
        }
        if (event.type === 'billing_notification_click') {
          void openBilling('banner', (event as { surface?: unknown }).surface === 'open_recovery' ? 'open_recovery' : 'open_summary')
        }
        if (event.type === 'billing_parity_state') {
          billingParityEvents((event as { state?: unknown }).state)
            ?.forEach((billingEvent) => dispatchBilling(billingEvent))
        }
        if (event.type === 'money_snapshot') {
          const nextMoney = parseMoneySnapshot(event.money)
          if (nextMoney) {
            setBillingMoney(nextMoney)
            refreshPricing(nextMoney.kind === 'commercial_balance' ? nextMoney.balanceJpy : null)
          }
        }
        if (event.type === 'runway_snapshot' && typeof (event as { runway?: unknown }).runway === 'object') {
          setCommercialRunway((event as { runway: import('./billing/types').CommercialRunwaySnapshot }).runway)
        }
        if (event.type === 'runway_unavailable') setCommercialRunway(null)
        if (event.type === 'quota_exhausted') setBillingBanner('exhausted')
        if (event.type === 'purchase_prompt' ||
          (event.type === 'quota_warning' && (event.level === 10 || event.level === 5))) {
          setBillingBanner('warning')
        }
        if (event.type === 'purchase_status' && typeof event.purchase === 'object' && event.purchase !== null) {
          refreshPricing()
          const billingEvent = purchaseStatusEventFromWire(event.purchase)
          if (billingEvent) dispatchBilling(billingEvent)
        }
      })
    ]
    // S7-15: 購読確立「後」に現在状態をpullで同期する。pushだけだと、購読前に
    // mainがannounceした状態(例: E2Eの先行listen-start)を永久に取り逃がす
    void window.cockpit?.getSpeakState?.().then((s) => {
      if (!speakStatePushSeen) receiveSpeakState(s)
    })
    void window.cockpit?.getLiveMinutes?.().then((live) => {
      if (!liveMinutesPushSeen) receiveLiveMinutes(live)
    })
    return () => {
      offs.forEach((off) => off?.())
      if (minutesRefreshTimeout.current) clearTimeout(minutesRefreshTimeout.current)
    }
  }, [dispatchBilling, refreshPricing])

  // S15-1/S18-1(S33-4b): 再生位置はmainのネイティブ再生が押してくる(SPEAK_PLAYBACK_POSITION)。
  // ここでは位置とマーカーから「いま再生中の文」を導出するだけ(旧workletポーリングは撤去)
  useEffect(() => {
    if (speakState.phase !== 'speaking' && speakState.phase !== 'live') {
      setPlayingMarkerIndex(-1)
      setPlayedBytes(0)
      return
    }
    if (speakState.phase === 'live' || speakMarkers.length === 0) {
      setPlayingMarkerIndex(-1)
      return
    }
    setPlayingMarkerIndex(currentMarkerIndex(speakMarkers, playedBytes))
  }, [speakState.phase, speakMarkers, playedBytes])

  // S33-4a/4b: マイク取込・再生・sink解決・デバイス列挙はすべてmainが所有する。
  // rendererは表示用の現在値(status.activeMicLabel / systemMicLabel / virtualMicLabel)を
  // 受け取るだけで、getUserMedia/enumerateDevices/AudioContextによる音声処理は行わない

  // S26: 履歴一覧の更新(起動時・停止後・スレッド初期化後・フォルダ/削除等の操作後)
  const refreshHistory = useCallback(() => {
    void window.cockpit?.historyList?.().then((data) => {
      if (!data) return
      setHistoryEntries(data.entries)
      setHistoryFolders(data.folders)
      // 閲覧中のセッションが削除されていたらライブ表示へ戻す
      setViewing((v) => (v && !data.entries.some((e) => e.stamp === v.stamp) ? null : v))
    })
  }, [])

  useEffect(() => {
    void window.cockpit
      ?.getSettings()
      .then((s) => {
        settingsRef.current = s ?? null
        if (s) {
          setPttKey(s.pttKey)
          setTranscriptDisplay(normalizeTranscriptDisplay(s.transcriptDisplay))
          // 保存済みレイアウトはキー単位で検証して復元(旧形式・欠損キーは既定値へ)
          const l = s.uiLayout as Partial<UiLayout> | undefined
          setLayout({
            sidebarWidth:
              typeof l?.sidebarWidth === 'number' ? l.sidebarWidth : DEFAULT_UI_LAYOUT.sidebarWidth,
            sidebarVisible:
              typeof l?.sidebarVisible === 'boolean'
                ? l.sidebarVisible
                : DEFAULT_UI_LAYOUT.sidebarVisible,
            rightWidth:
              typeof l?.rightWidth === 'number' ? l.rightWidth : DEFAULT_UI_LAYOUT.rightWidth,
            rightVisible:
              typeof l?.rightVisible === 'boolean'
                ? l.rightVisible
                : DEFAULT_UI_LAYOUT.rightVisible
          })
        }
      })
  }, [])

  useEffect(() => {
    refreshHistory()
  }, [refreshHistory, uiLanguage.language])

  /** 設定の差分保存(mainがマージ)。全設定のread-modify-write往復と連打レースを避ける */
  const persistSetting = useCallback((patch: SettingsPatch) => {
    void window.cockpit?.saveSettings(patch).then((saved) => {
      if (saved) settingsRef.current = saved
    })
  }, [])

  const changeTranscriptDisplay = useCallback((next: TranscriptDisplayPreferences) => {
    setTranscriptDisplay(next)
    persistSetting({ transcriptDisplay: next })
  }, [persistSetting])

  // S33-4a/4b: マイク取込(S7系)も再生(barge-in停止・デバッグ録音タップ含む)も
  // mainへ移設済み。rendererに音声資産は残っていない
  const listening = !!status?.listening
  const selfLanguage = languagePreferences.snapshot.preferences.selfLanguage
  const otherLanguage = languagePreferences.snapshot.preferences.otherLanguage
  const myLang = isSelectableLanguageId(selfLanguage) ? toWireV1(selfLanguage) : 'en'
  const meetingLang = isSelectableLanguageId(otherLanguage) ? toWireV1(otherLanguage) : 'auto'
  const billingMode = billingModeForSpeakPhase(speakState.phase)
  const billingBadge = quotaBadgePresentation(
    billingGatewayRef.current.kind,
    billingMoney,
    billingMode,
    billingBanner === 'exhausted',
    uiLanguage.locale
  )

  const loadBillingSnapshot = useCallback(async (generation: number) => {
    try {
      const snapshot = await billingGatewayRef.current.loadSnapshot(uiLanguage.locale)
      if (generation !== billingLoadGenerationRef.current) return
      setBillingPresentation(snapshot.presentation)
      // A design preview deliberately performs no quota read. Preserve the
      // latest independently published balance/runway snapshot in that case.
      if (snapshot.money) setBillingMoney(snapshot.money)
      setBillingPrice(snapshot.price)
      setBillingAction(snapshot.purchaseAction)
      setBillingSnapshotId(snapshot.catalogSnapshotId)
      setBillingLegalDocuments(snapshot.legalDocuments)
      dispatchBilling(snapshot.state
        ? billingStateSyncEvent(snapshot.state)
        : { type: 'SNAPSHOT_OK' })
    } catch {
      if (generation !== billingLoadGenerationRef.current) return
      dispatchBilling({ type: 'SNAPSHOT_INVALID' })
    }
  }, [dispatchBilling, uiLanguage.locale])

  const ticketChipLabel = SHOW_TICKET_CHIP ? uiLanguage.text('料金と利用状況', 'Plans & usage') : null

  const openBilling = useCallback(async (
    origin: 'header' | 'banner' | 'settings' | 'boost',
    surface: 'open_summary' | 'open_recovery' = 'open_summary'
  ) => {
    billingOriginRef.current = origin
    if (origin === 'settings') {
      settingsScrollTopRef.current = settingsModalRef.current?.scrollTop ?? 0
      setSettingsSuspended(true)
    }
    const generation = ++billingLoadGenerationRef.current
    setBillingPresentation(null)
    setBillingPrice(null)
    setBillingAction(null)
    setBillingSnapshotId(null)
    setBillingLegalDocuments([])
    dispatchBilling({ type: 'OPEN', surface })
    await loadBillingSnapshot(generation)
  }, [dispatchBilling, loadBillingSnapshot])

  const retryBillingSnapshot = useCallback(() => {
    const generation = ++billingLoadGenerationRef.current
    setBillingPresentation(null)
    setBillingPrice(null)
    setBillingAction(null)
    setBillingSnapshotId(null)
    setBillingLegalDocuments([])
    dispatchBilling({ type: 'SNAPSHOT_LOADING' })
    void loadBillingSnapshot(generation)
  }, [dispatchBilling, loadBillingSnapshot])

  const preparePurchase = useCallback(() => {
    if (!billingSnapshotId || !billingAction) return
    dispatchBilling({ type: 'SELECT_PACK', snapshotId: billingSnapshotId })
    if (billingAction.kind === 'commercial_checkout') dispatchBilling({ type: 'CONFIRM' })
  }, [billingAction, billingSnapshotId, dispatchBilling])

  const applyEditionResult = useCallback((result: Awaited<ReturnType<typeof billingGatewayRef.current.beginPurchase>>) => {
    if (result.kind === 'started') {
      dispatchBilling({ type: 'CHECKOUT_READY_NEW', attemptId: result.purchaseAttemptId })
    }
    if (result.kind === 'unsupported_in_personal') {
      dispatchBilling({ type: 'PERSONAL_UNSUPPORTED' })
    }
    if (result.kind === 'catalog_changed') {
      dispatchBilling({ type: 'CATALOG_CHANGED', snapshotId: result.snapshot.catalogSnapshotId })
    }
    if (result.kind === 'catalog_changed') retryBillingSnapshot()
  }, [dispatchBilling, retryBillingSnapshot])

  // S70: the tip nudge, run by the onedari engine. Evaluated only at pauses (app opened, meeting ended, minutes opened);
  // never during a meeting; not while a sheet or the settings are open (suppressed = the engine does not even evaluate).
  const [tipJarOpen, setTipJarOpen] = useState(false)
  const [powerUpOpen, setPowerUpOpen] = useState(false)
  const tipListeningRef = useRef(false)
  const tipViewingRef = useRef(false)
  const onedariProduct = PRODUCTS['jido-tsuyaku']
  const onedariLedger = useMemo(() => onedariStore(), [])
  const onedariPatterns = useMemo(() => patternsFor(onedariProduct, uiLanguage.language), [onedariProduct, uiLanguage.language])
  // The app_opened evaluation is scheduled once, before the saved UI language has arrived: read the patterns through a ref.
  const onedariPatternsRef = useRef(onedariPatterns)
  onedariPatternsRef.current = onedariPatterns
  const onedariSuppressed = listening || billingState.surface !== 'closed' || showSettings || myCalendarsAsk !== null
  const nudge = useOnedari<CatalogVisual>({
    schedule: onedariProduct.schedule,
    patterns: onedariPatterns,
    store: onedariLedger,
    facts: () => ({ busy: tipListeningRef.current, eligible: pricingView.tipNudgeEligible, paid: readPaidFacts() }),
    suppressed: onedariSuppressed,
    onSettled: (outcome) => { if (outcome === 'accepted') setTipJarOpen(true) }
  })
  const listeningRef = useRef(listening)
  listeningRef.current = listening
  const showSettingsRef = useRef(showSettings)
  showSettingsRef.current = showSettings
  /** S78-4: 連携 ON・許可済みで、自分のカレンダーが未設定か失効しているときだけシートを出す。決まったら以後は起動し直すまで確かめない */
  const checkMyCalendars = useCallback(async (): Promise<void> => {
    if (myCalendarsSettledRef.current || listeningRef.current || showSettingsRef.current) return
    try {
      const settings = await window.cockpit?.getSettings()
      if (!settings?.calendarSync) return
      const view = await window.cockpit?.myCalendars?.()
      awaitingCalendarAccessRef.current = view?.authorization === 'notDetermined'
      if (!view || view.authorization !== 'fullAccess') return
      if (view.status === 'ok') { myCalendarsSettledRef.current = true; setMyCalendarsAsk(null); return }
      if (view.groups.length > 0 && !listeningRef.current && !showSettingsRef.current) setMyCalendarsAsk(view)
    } catch {
      // 聞けなければ次の機会に(未設定の間は予定を読まないので損失は無い)
    }
  }, [])
  // 聞くのは区切り(起動時・会議の終わり・設定を閉じたとき・連携を ON にした直後)だけ。前面に戻るたびには聞かない
  // (会議を始めた直後やほかのシートの上に割り込むため)
  useEffect(() => {
    void checkMyCalendars()
    const onFocus = (): void => { if (awaitingCalendarAccessRef.current) void checkMyCalendars() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [checkMyCalendars])
  const wasListeningRef = useRef(false)
  useEffect(() => {
    if (wasListeningRef.current && !listening) void checkMyCalendars()
    wasListeningRef.current = listening
  }, [listening, checkMyCalendars])
  // 設定の欄で決めたかもしれない。出しかけのシート(古い推定)は捨て、今の状態で確かめ直す
  const wasSettingsOpenRef = useRef(false)
  useEffect(() => {
    if (wasSettingsOpenRef.current && !showSettings) {
      setMyCalendarsAsk(null)
      void checkMyCalendars()
    }
    wasSettingsOpenRef.current = showSettings
  }, [showSettings, checkMyCalendars])
  const evaluateTipNudge = useCallback((moment: 'app_opened' | 'meeting_ended' | 'minutes_opened') => {
    const forced = takeForcedPatternId()
    const pattern = forced === null ? undefined : onedariPatternsRef.current.find((p) => p.id === forced)
    if (pattern) { nudge.force(pattern); return }
    nudge.evaluate(moment)
  }, [nudge])
  useEffect(() => {
    if (!status) return
    const wasListening = tipListeningRef.current
    tipListeningRef.current = listening
    if (wasListening && !listening) {
      nudge.recordValueEvent()
      evaluateTipNudge('meeting_ended')
    }
  }, [status, listening, nudge, evaluateTipNudge])
  useEffect(() => {
    const wasViewing = tipViewingRef.current
    tipViewingRef.current = viewing !== null
    if (!wasViewing && viewing !== null) evaluateTipNudge('minutes_opened')
  }, [viewing, evaluateTipNudge])
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => evaluateTipNudge('app_opened'), 1500)
    return () => window.clearTimeout(timer)
    // once, after the first status arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status === null, pricingView.tipNudgeEligible])

  const closeBilling = useCallback(() => {
    const restoreSettings = settingsSuspended
    // AP-94 (C-8): Boost 起点の課金 sheet を操作なしで閉じたら、再開意図も捨てる(後日の入金・同意で
    // 利用者の押下なしに Boost が始まる経路を残さない)。resume effect 内の close は intent を先に読んでいる。
    if (billingOriginRef.current === 'boost') boostResumeIntentRef.current = null
    dispatchBilling({ type: 'SURFACE_CLOSED' })
    setSettingsSuspended(false)
    if (restoreSettings) {
      window.setTimeout(() => {
        settingsBillingButtonRef.current?.focus({ preventScroll: true })
        if (settingsModalRef.current) settingsModalRef.current.scrollTop = settingsScrollTopRef.current
      }, 0)
    } else {
      window.setTimeout(() => {
        const origin = billingOriginRef.current === 'banner'
          ? bannerBillingButtonRef.current
          : billingOriginRef.current === 'boost'
            ? boostReturnFocusRef.current
            : headerBillingButtonRef.current
        if (origin?.isConnected && !(origin instanceof HTMLButtonElement && origin.disabled)) origin.focus()
        else headerBillingButtonRef.current?.focus()
      }, 0)
    }
  }, [dispatchBilling, settingsSuspended])

  const openSetupGuide = useCallback((fromSettings: boolean): void => {
    setupGuideReturnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setupGuideFromSettingsRef.current = fromSettings
    if (fromSettings) setSettingsSuspended(true)
    setShowGuide(true)
  }, [])

  const closeSetupGuide = useCallback((): void => {
    const restoreSettings = setupGuideFromSettingsRef.current
    setShowGuide(false)
    if (restoreSettings) setSettingsSuspended(false)
    window.setTimeout(() => {
      const origin = restoreSettings
        ? settingsDiagnosticButtonRef.current
        : setupGuideReturnFocusRef.current
      if (origin?.isConnected) origin.focus({ preventScroll: true })
    }, 0)
  }, [])

  // R19(v4)/S8-7撤廃: 同時通訳の送出は**AI訳のみ**(EpiAgent準拠)。
  // 原声ミックス(boost+compressor+GainNode→仮想マイク)はクリップ・混濁の根源として全廃した

  // R15: 会議音声はmainプロセスのシステム出力タップが取得するため、rendererの取込は不要
  const toggleListen = useCallback(async () => {
    try {
      if (status?.listening) {
        const stopped = await window.cockpit?.listenStop() as AppStatus | undefined
        if (stopped) setStatus(stopped)
        // S26: 停止で自動保存されたセッションを一覧へ反映(議事録の非同期生成分は追い掛け更新)
        refreshHistory()
        setTimeout(refreshHistory, 5000)
        return
      }
      setViewing(null) // §2.3: 会議が始まるのに過去ログを見ていて気づかない事故を防ぐ
      await window.cockpit?.listenStart()
    } catch {
      // IPC rejectをconsoleだけへ落とすと「ボタンが押せない」ように見える。
      // 内部reasonは露出せず、設定確認と再試行へ誘導する固定文をヘッダーへ出す。
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          '開始できませんでした。クラウド接続、APIキー、言語設定を確認して、もう一度お試しください。',
          'Could not start. Check cloud access, credentials, and meeting languages, then try again.'
        )
      } : previous)
    }
  }, [status?.listening, refreshHistory, uiLanguage])

  const enableBoost = useCallback(async (intent: 'performance' | 'simultaneous'): Promise<void> => {
    const next = await window.cockpit?.setMeetingProcessingMode('cloud')
    if (next) setStatus(next)
    if (intent === 'simultaneous' && status?.listening) {
      await window.cockpit?.speakLive(true)
    }
  }, [status?.listening])

  const restoreBoostFocus = useCallback((): void => {
    window.setTimeout(() => {
      const origin = boostReturnFocusRef.current
      if (origin?.isConnected && !(origin instanceof HTMLButtonElement && origin.disabled)) {
        origin.focus({ preventScroll: true })
      } else {
        performanceButtonRef.current?.focus({ preventScroll: true })
      }
    }, 0)
  }, [])

  const refreshBoostEntry = useCallback(async (): Promise<AppStatus | null> => {
    const next = await window.cockpit?.checkBoostEntry()
    if (!next) return null
    setStatus(next)
    return next
  }, [])

  const presentBlockedBoostEntry = useCallback(async (
    checked: AppStatus,
    intent: 'performance' | 'simultaneous'
  ): Promise<boolean> => {
    const state = checked.processingState
    if (state.kind !== 'local' || state.entry.kind === 'ready') return false
    if (state.entry.kind === 'checking' || state.entry.kind === 'unavailable') return true
    setBoostIntent(intent)
    boostResumeIntentRef.current = { intent, generation: state.scope.generation }
    switch (state.entry.action) {
      case 'login':
        if (!HAS_ACCOUNT_ENTRY) {
          boostResumeIntentRef.current = null
          openSettingsModal('apiKey')
          return true
        }
        // The entry sits in the sidebar foot: reveal the sidebar for this request without saving the layout.
        if (compactViewport) setCompactPanel('sidebar')
        else setLayout((current) => current.sidebarVisible ? current : { ...current, sidebarVisible: true })
        setAccountSignInRequest((previous) => (previous ?? 0) + 1)
        return true
      case 'add_time':
      case 'contact_support':
        await openBilling('boost', 'open_recovery')
        return true
      case 'accept_consent':
        openSettingsModal('consent')
        return true
      case 'configure_provider':
        boostResumeIntentRef.current = null
        openSettingsModal('apiKey')
        return true
    }
  }, [compactViewport, openBilling, openSettingsModal])

  const beginReadyBoost = useCallback(async (
    intent: 'performance' | 'simultaneous'
  ): Promise<void> => {
    setBoostIntent(intent)
    if (settingsRef.current?.confirmBeforeBoost !== false) {
      setBoostConfirmOpen(true)
      return
    }
    try {
      await enableBoost(intent)
    } catch {
      const latest = await window.cockpit?.getStatus().catch(() => null)
      if (latest) {
        setStatus(latest)
        if (await presentBlockedBoostEntry(latest, intent)) return
      }
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          "クラウドを開始できませんでした。表示された理由を確認してください。",
          "Could not start Cloud. Check the reason shown in the status."
        )
      } : previous)
    }
  }, [enableBoost, presentBlockedBoostEntry, uiLanguage])

  const routeBoostEntry = useCallback(async (
    checked: AppStatus,
    intent: 'performance' | 'simultaneous'
  ): Promise<void> => {
    const state = checked.processingState
    if (state.kind !== 'local') return
    if (state.entry.kind === 'ready') {
      boostResumeIntentRef.current = null
      await beginReadyBoost(intent)
      return
    }
    await presentBlockedBoostEntry(checked, intent)
  }, [beginReadyBoost, presentBlockedBoostEntry])

  const togglePerformance = useCallback(async (intent: 'performance' | 'simultaneous' = 'performance') => {
    // Keep the actual invoking control across every async recovery path. For
    // a native overflow command this is the overflow button that opened it.
    boostReturnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const isBoostSelected = status ? boostSelected(status.processingState) : false
    // The overflow command is a semantic "start simultaneous" action. During
    // degraded Boost it retries readiness; it must never fall through to the
    // visually opposite Boost-OFF branch.
    if (isBoostSelected && intent === 'simultaneous') {
      try {
        await enableBoost(intent)
      } catch {
        const latest = await window.cockpit?.getStatus().catch(() => null)
        if (latest) setStatus(latest)
        setStatus((previous) => previous ? {
          ...previous,
          message: uiLanguage.text(
            '同時通訳を開始できませんでした。接続と利用状況を確認してください。',
            'Could not start simultaneous interpretation. Check your connection and allowance.'
          )
        } : previous)
      }
      return
    }
    if (!isBoostSelected) {
      try {
        const checked = await refreshBoostEntry()
        if (checked) await routeBoostEntry(checked, intent)
      } catch {
        setStatus((previous) => previous ? {
          ...previous,
          message: uiLanguage.text(
            "クラウドの利用可否を確認できません。ローカルで継続しています。",
            "Cloud access could not be verified. Continuing on-device."
          )
        } : previous)
      }
      return
    }
    try {
      const next = await window.cockpit?.setMeetingProcessingMode('local')
      if (next) setStatus(next)
    } catch {
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          '処理モードを切り替えられませんでした。接続と利用状況を確認してください。',
          'Could not change processing mode. Check your connection and allowance.'
        )
      } : previous)
    }
  }, [enableBoost, refreshBoostEntry, routeBoostEntry, status, uiLanguage])

  /**
   * AP-97: Boost 不可理由のボタン。入場前(local)は togglePerformance が entry から導線を選ぶ。
   * 入場後(縮退・停止中)はラベルどおりに動かす: 再接続=cloud を引き直す / 戻す=端末内へ / 利用時間・サポート=課金面
   */
  const handleBoostReasonAction = useCallback(async (action: BoostAction) => {
    const selected = status ? boostSelected(status.processingState) : false
    if (!selected) { await togglePerformance(); return }
    switch (action) {
      case 'retry':
        try {
          await enableBoost('performance')
        } catch {
          const latest = await window.cockpit?.getStatus().catch(() => null)
          if (latest) setStatus(latest)
        }
        return
      case 'add_time':
      case 'contact_support':
        await openBilling('boost', 'open_recovery')
        return
      default:
        await togglePerformance()
    }
  }, [enableBoost, openBilling, status, togglePerformance])

  const resumeBoostAfterAuthentication = useCallback(async (): Promise<void> => {
    const pending = boostResumeIntentRef.current
    setAccountSignInRequest(null)
    if (!pending) return
    const checked = await refreshBoostEntry()
    if (!checked || checked.processingState.kind !== 'local' ||
      checked.processingState.scope.generation !== pending.generation) {
      boostResumeIntentRef.current = null
      return
    }
    await routeBoostEntry(checked, pending.intent)
  }, [refreshBoostEntry, routeBoostEntry])

  useEffect(() => {
    if (boostResumeSignal === 0) return
    const pending = boostResumeIntentRef.current
    if (!pending) return
    void (async () => {
      const checked = await refreshBoostEntry().catch(() => null)
      if (!checked || checked.processingState.kind !== 'local' ||
        checked.processingState.scope.generation !== pending.generation) {
        boostResumeIntentRef.current = null
        return
      }
      if (checked.processingState.entry.kind !== 'ready') {
        boostResumeIntentRef.current = null // AP-94 (C-8): 解けなかった意図は残さない
        return
      }
      if (billingStateRef.current.surface !== 'closed') closeBilling()
      if (showSettings) setShowSettings(false)
      await routeBoostEntry(checked, pending.intent)
    })()
  }, [boostResumeSignal, closeBilling, refreshBoostEntry, routeBoostEntry, showSettings])

  const confirmBoost = useCallback(async (skipFutureConfirmation: boolean) => {
    setBoostWorking(true)
    try {
      if (skipFutureConfirmation) {
        const current = settingsRef.current
        if (current) settingsRef.current = { ...current, confirmBeforeBoost: false }
        void window.cockpit?.saveSettings({ confirmBeforeBoost: false }).then((saved) => {
          if (saved) settingsRef.current = saved
        }).catch(() => {
          // The meeting action remains immediate. A failed preference write only
          // means the disclosure may appear again after restart.
        })
      }
      await enableBoost(boostIntent)
      setBoostConfirmOpen(false)
      restoreBoostFocus()
    } catch {
      // Commit-time admission can differ from the earlier confirmation proof.
      // Reuse the main-owned reason instead of projecting every failure to billing.
      setBoostConfirmOpen(false)
      const latest = await window.cockpit?.getStatus().catch(() => null)
      if (latest) {
        setStatus(latest)
        if (await presentBlockedBoostEntry(latest, boostIntent)) return
      }
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          "クラウドを開始できませんでした。接続と利用状況を確認してください。",
          "Could not start Cloud. Check your connection and allowance."
        )
      } : previous)
    } finally {
      setBoostWorking(false)
    }
  }, [boostIntent, enableBoost, presentBlockedBoostEntry, restoreBoostFocus, uiLanguage])

  const toggleSimultaneous = useCallback(async (): Promise<void> => {
    if (!status?.listening) return
    try {
      await window.cockpit?.speakLive(speakState.phase !== 'live')
    } catch {
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          '同時通訳を切り替えられませんでした。音声セットアップを確認してください。',
          'Could not change simultaneous interpretation. Check the audio setup.'
        )
      } : previous)
    }
  }, [speakState.phase, status?.listening, uiLanguage])

  // S73-8: 詳細議事録はこのノートの予定にも書く。連携 OFF ならここで聞き、許可→ON→書き込みまで 1 操作で済ませる
  const [exportCalendar, setExportCalendar] = useState<
    null | { kind: 'ask' } | { kind: 'running' } | { kind: 'done'; result: Pick<MinutesExportResult, 'calendar' | 'calendarError'> }
  >(null)
  // S76: 詳細議事録 v2 はポップアップで生成先を選び、校正してから保存する(MINUTES-REBUILD §2)
  const [draftDialog, setDraftDialog] = useState<null | { stamp?: string }>(null)
  // 保存した会議(省略 = 開いている会議)。「カレンダーにも残す」をその会議の表示にだけ出し、その会議へ書く
  const [exportCalendarStamp, setExportCalendarStamp] = useState<string | undefined>(undefined)
  const exportMinutes = useCallback((stamp?: string) => {
    setExportCalendar(null)
    setDraftDialog(stamp ? { stamp } : {})
  }, [])
  const onDraftSaved = useCallback((result: MinutesDraftSaveResult) => {
    setExportCalendarStamp(draftDialog?.stamp)
    if (result.ok && result.calendar) setExportCalendar(result.calendar === 'off' ? { kind: 'ask' } : { kind: 'done', result })
  }, [draftDialog])
  const keepExportInCalendar = useCallback(async () => {
    setExportCalendar({ kind: 'running' })
    try {
      const access = await window.cockpit?.requestCalendarAccess()
      if (!access?.granted) {
        setExportCalendar({ kind: 'done', result: { calendar: 'failed', calendarError: 'calendar_access_denied' } })
        return
      }
      await window.cockpit?.saveSettings({ calendarSync: true })
      const result = await window.cockpit?.calendarSyncNote?.(exportCalendarStamp)
      setExportCalendar({ kind: 'done', result: result ?? { calendar: 'failed' } })
      // S78-4: ここで連携を ON にした利用者にも、どれが自分のカレンダーかを聞く
      myCalendarsSettledRef.current = false
      void checkMyCalendars()
    } catch (error) {
      setExportCalendar({ kind: 'done', result: { calendar: 'failed', calendarError: (error as Error).message } })
    }
  }, [exportCalendarStamp, checkMyCalendars])

  // S5-2: 発言ログだけの書き出し(LLM生成なし)。exporting表示は議事録と共有する
  const exportTranscript = useCallback(async () => {
    setExporting(true)
    try {
      ;(await window.cockpit?.exportTranscript?.()) as MinutesExportResult | undefined
    } finally {
      setExporting(false)
    }
  }, [])

  const refreshMinutes = useCallback((detail: MinutesDetail) => {
    setMinutesDetail(detail)
    setRefreshingMinutes(true)
    if (minutesRefreshTimeout.current) clearTimeout(minutesRefreshTimeout.current)
    minutesRefreshTimeout.current = setTimeout(() => {
      minutesRefreshTimeout.current = null
      setRefreshingMinutes(false)
    }, 60_000)
    const request = window.cockpit?.refreshMinutes?.(detail)
    if (!request) {
      clearTimeout(minutesRefreshTimeout.current)
      minutesRefreshTimeout.current = null
      setRefreshingMinutes(false)
      return
    }
    void request
      .then((scheduled) => {
        if (scheduled) return
        if (minutesRefreshTimeout.current) clearTimeout(minutesRefreshTimeout.current)
        minutesRefreshTimeout.current = null
        setRefreshingMinutes(false)
      })
      .catch(() => {
        if (minutesRefreshTimeout.current) clearTimeout(minutesRefreshTimeout.current)
        minutesRefreshTimeout.current = null
        setRefreshingMinutes(false)
      })
  }, [])

  const resetThread = useCallback(async () => {
    if (!window.confirm(uiLanguage.text(
      '新しいノートを開きますか？現在のノートは履歴に保存され、発言ログ・議事録・文脈は空になります。',
      'Open a new note? The current note is kept in History; the transcript, minutes, and context start empty.'
    ))) return
    try {
      await window.cockpit?.threadReset()
    } catch {
      // AP-94: 停止のcleanup保留(meeting-cleanup-pending)等で拒否されたときに無言で終わらない
      setStatus((previous) => previous ? {
        ...previous,
        message: uiLanguage.text(
          '新しいノートを開けませんでした。前の会議の停止が完了していません。停止をやり直してからもう一度お試しください。',
          'Could not open a new note. The previous meeting has not finished stopping. Retry Stop, then try again.'
        )
      } : previous)
      return
    }
    transcript.reset()
    setLiveMinutes(null)
    setDraftEn('')
    refreshHistory()
  }, [refreshHistory, uiLanguage])

  // S31-4: 会議の自動命名・議事録の遅延保存はLLM待ちで数秒〜かかる。
  // 完了をmainからpushしてもらい、一覧のタイトルを取りこぼさず反映する
  useEffect(() => {
    const off = window.cockpit?.on(IPC.M2R.HISTORY_CHANGED, () => refreshHistory())
    return () => {
      off?.()
    }
  }, [refreshHistory])

  // ── S26-5: レイアウト操作(スプリッタ・折りたたみ)。永続化はUserSettings.uiLayout ──
  const applyLayout = useCallback(
    (next: UiLayout, persist: boolean) => {
      setLayout(next)
      if (persist) persistSetting({ uiLayout: next })
    },
    [persistSetting]
  )

  const startSidebarDrag = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect) return
      const onMove = (ev: PointerEvent): void => {
        const r = resolveSidebarDrag(ev.clientX - rect.left)
        setLayout((l) => ({ ...l, sidebarVisible: r.visible, sidebarWidth: r.width }))
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        persistSetting({ uiLayout: layoutRef.current })
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [persistSetting]
  )

  const startRightDrag = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect) return
      const onMove = (ev: PointerEvent): void => {
        const r = resolveRightDrag(rect.right - ev.clientX)
        setLayout((l) => ({ ...l, rightVisible: r.visible, rightWidth: r.width }))
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        persistSetting({ uiLayout: layoutRef.current })
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [persistSetting]
  )

  // S26: 履歴の選択(閲覧モード)。パイプラインには一切触れない
  const openHistory = useCallback((stamp: string) => {
    void window.cockpit?.historyGet?.(stamp).then((session) => {
      if (session) {
        setViewing(session)
        setLiveBadge(0)
      }
    })
  }, [])

  useEffect(() => {
    const off = window.cockpit?.on(IPC.M2R.NOTE_OPEN, (stamp) => {
      if (typeof stamp === 'string') openHistory(stamp)
    })
    return () => { off?.() }
  }, [openHistory])

  // S26-7: 「…」オーバーフローメニュー(低頻度操作)。表示はmainのネイティブメニュー、
  // 実処理(確認ダイアログ・状態更新)はここで行う
  const openOverflowMenu = useCallback(() => {
    const listening = status?.listening ?? false
    const recording = status?.recordingEnabled ?? false
    // D-4/CORE-7: ヘッダーのスイッチと同じ selector(開始ゲート込み)から導く
    const { live, liveAvailable, liveRequiresBoost } = status
      ? simultaneousMenuState(status.processingState, status.simultaneousGuard, { listening, live: speakState.phase === 'live' })
      : { live: false, liveAvailable: false, liveRequiresBoost: false }
    void window.cockpit?.headerMenu?.({
      hasTranscript,
      exporting,
      listening,
      recording,
      live,
      liveAvailable,
      liveRequiresBoost,
      uiLanguage: uiLanguage.language
    }).then((r) => {
      if (r?.action === 'reset') void resetThread()
      if (r?.action === 'export') exportMinutes()
      if (r?.action === 'show-caption') void window.cockpit?.captionShow()
      if (r?.action === 'toggle-live') {
        if (live) void window.cockpit?.speakLive(false)
        else if (liveAvailable) void window.cockpit?.speakLive(true)
        else void togglePerformance('simultaneous')
      }
      if (r?.action === 'toggle-recording') {
        if (!recording && !window.confirm(
          [uiLanguage.text('全参加者の同意がある会議だけ音声を保存してください。', 'Save audio only with every participant’s consent.'), localMeetingRetentionDisclosure(uiLanguage.language), uiLanguage.text('この会議の音声保存を開始しますか？', 'Start saving audio for this meeting?')].join('\n\n')
        )) return
        void window.cockpit?.setRecording(recording
          ? { enabled: false }
          : { enabled: true, policyVersion: 'recording-v1', attestedAt: new Date().toISOString() })
      }
    })
  }, [hasTranscript, exporting, status, speakState.phase, resetThread, exportMinutes, togglePerformance, uiLanguage])

  // S26-8⑧: ペインメニュー(オブジェクト→ペイン→グローバルの3層)。表示はmain、実行はここ
  const openPaneMenu = useCallback(
    (pane: 'transcript' | 'minutes', segment?: SegmentMenuPayload) => {
      const shown = viewing ? viewing.segments : transcript.getSnapshot()
      const hasContent =
        pane === 'transcript' ? shown.length > 0 : !!(viewing ? viewing.minutesMd : liveMinutes)
      void window.cockpit
        ?.paneMenu?.({ pane, segment, hasContent, canExport: hasTranscript, exporting, uiLanguage: uiLanguage.language })
        .then((r) => {
          switch (r?.action) {
            case 'copyAll': {
              const text = shown
                .map((s) =>
                  [
                    `${displaySpeakerLabel(s.speaker, uiLanguage.language)}: ${s.text}`,
                    ...Object.values(s.translations ?? {}).filter(Boolean)
                  ].join('\n')
                )
                .join('\n')
              void navigator.clipboard.writeText(text)
              break
            }
            case 'copyMinutes': {
              const md = viewing
                ? (viewing.minutesMd ?? '')
                : liveMinutes
                  ? minutesToMarkdown(liveMinutes, uiLanguage.language)
                  : ''
              if (md) void navigator.clipboard.writeText(md)
              break
            }
            case 'export':
              exportMinutes(viewing?.stamp)
              break
            case 'exportTranscript':
              void exportTranscript()
              break
            case 'reset':
              void resetThread()
              break
            case 'settings':
              openSettingsModal()
              break
          }
        })
    },
    [viewing, transcript, liveMinutes, hasTranscript, exporting, exportMinutes, exportTranscript, resetThread, openSettingsModal, uiLanguage]
  )

  const responsivePanels = resolveResponsivePanels(layout, compactViewport, compactPanel)
  const { sidebarShown, rightShown } = responsivePanels

  // S78-4: 自分のカレンダーのシートは、会議中・ほかのシートや設定が開いている間は出さない
  const myCalendarsSheetOpen = myCalendarsAsk !== null && !listening && !showSettings && !draftDialog && !powerUpOpen &&
    !tipJarOpen && !boostConfirmOpen && !showGuide && billingState.surface === 'closed'

  return (
    <div
      className={`cockpit ${compactViewport ? 'is-compact' : ''}`}
      ref={rootRef}
      style={{
        '--effective-viewport-width': `${viewportExtent.width}px`,
        '--effective-viewport-height': `${viewportExtent.height}px`
      } as CSSProperties}
    >
      {sidebarShown && (
        <>
          <div className={`sidebar-slot ${compactViewport ? 'compact-drawer compact-drawer-start' : ''}`} inert={billingState.surface !== 'closed' || boostConfirmOpen || showSettings || showGuide || myCalendarsSheetOpen} style={{ width: layout.sidebarWidth }}>
            <HistorySidebar
              onPowerUp={() => { if (SHOW_TICKET_CHIP) void openBilling('settings'); else setPowerUpOpen(true) }}
              renderAccountEntry={HAS_ACCOUNT_ENTRY ? (plan) => (
                <EditionAccountEntry
                  planLabel={plan.label}
                  planBeta={plan.beta}
                  signInRequest={accountSignInRequest}
                  onSignInRequestSettled={(outcome) => {
                    if (outcome === 'signed_in') { void resumeBoostAfterAuthentication(); return }
                    setAccountSignInRequest(null)
                    boostResumeIntentRef.current = null
                    setBoostIntent('performance')
                  }}
                  meetingActive={listening}
                  onOpenAccountSettings={() => openSettingsModal('apiKey')}
                  onOpenPlans={() => void openBilling('settings')}
                />
              ) : undefined}
              folders={historyFolders}
              entries={historyEntries}
              selectedStamp={viewing?.stamp ?? null}
              listening={listening}
              recording={!!status?.recordingEnabled}
              liveBadge={liveBadge}
              onSelect={openHistory}
              onSelectLive={() => {
                setViewing(null)
                setLiveBadge(0)
              }}
              onChanged={refreshHistory}
              onNewThread={() => void resetThread()}
              onHide={() => compactViewport
                ? setCompactPanel(null)
                : applyLayout({ ...layout, sidebarVisible: false }, true)}
            />
          </div>
          {!compactViewport && <div
            className="vsplit"
            title={uiLanguage.text('ドラッグで幅を調整(ダブルクリックで既定幅)', 'Drag to resize (double-click to restore the default width)')}
            onPointerDown={startSidebarDrag}
            onDoubleClick={() =>
              applyLayout(
                { ...layout, sidebarVisible: true, sidebarWidth: DEFAULT_UI_LAYOUT.sidebarWidth },
                true
              )
            }
          />}
        </>
      )}
      <div className="main-region" inert={billingState.surface !== 'closed' || boostConfirmOpen || showSettings || showGuide || myCalendarsSheetOpen}>
        <HeaderBar
          status={status}
          speakPhase={speakState.phase}
          interpreterPath={speakState.phase === 'live' ? speakState.path : undefined}
          sidebarVisible={responsivePanels.headerSidebarVisible}
          rightVisible={responsivePanels.headerRightVisible}
          onToggleSidebar={() => compactViewport
            ? setCompactPanel((current) => current === 'sidebar' ? null : 'sidebar')
            : applyLayout({ ...layout, sidebarVisible: !layout.sidebarVisible }, true)}
          onToggleRight={() => compactViewport
            ? setCompactPanel((current) => current === 'right' ? null : 'right')
            : applyLayout({ ...layout, rightVisible: !layout.rightVisible }, true)}
          onOpenMenu={openOverflowMenu}
          onToggleListen={() => void toggleListen()}
          onNewNote={() => void resetThread()}
          onTogglePerformance={() => void togglePerformance()}
          onBoostReasonAction={(action) => void handleBoostReasonAction(action)}
          onToggleSimultaneous={() => void toggleSimultaneous()}
          onOpenIssue={() => openSetupGuide(false)}
          onOpenSettings={() => {
            openSettingsModal()
          }}
          onOpenBilling={() => void openBilling('header')}
          settingsButtonRef={settingsButtonRef}
          performanceButtonRef={performanceButtonRef}
          billingButtonRef={headerBillingButtonRef}
          billingBadge={billingBadge}
          ticketLabel={ticketChipLabel}
        />
        <OperationalStatusNotice
          status={status}
        />
        <LanguagePreferenceNotices />
        {billingBanner && billingState.surface === 'closed' && (
          <div className={`billing-banner ${billingBanner}`} role={billingBanner === 'exhausted' ? 'alert' : 'status'} aria-live={billingBanner === 'exhausted' ? 'assertive' : 'polite'}>
            <span>{billingBanner === 'exhausted'
              ? uiLanguage.text('残高が不足したため、ローカル処理で会議を続けています。', 'Cloud allowance has run out. The meeting is continuing on-device.')
              : uiLanguage.text('クラウド利用枠が少なくなっています。', 'Cloud allowance is running low.')}</span>
            <button ref={bannerBillingButtonRef} onClick={() => void openBilling('banner', 'open_recovery')}>{uiLanguage.text('残高を追加', 'Top up')}</button>
          </div>
        )}
        <div className="content-row">
          <section className="center-col">
            {viewing && (
              <div className="viewing-banner">
                <span>{uiLanguage.text("📖 {0} を閲覧中（読み取り専用）", "📖 Viewing {0} (read only)", { 0: viewing.title })}</span>
                {/* S35 Phase3: 破損ヘルスを隠さない(読めた範囲で表示していることの明示) */}
                {viewing.health &&
                  (viewing.health.dropped > 0 ||
                    viewing.health.seqRegression ||
                    viewing.health.metaBroken) && (
                    <span
                      className="viewing-health"
                      title={uiLanguage.text('会議ログの一部が壊れています。読めた範囲を表示しています', 'Part of the meeting log is damaged. Showing the readable content.')}
                    >
                      ⚠{' '}
                      {[
                        viewing.health.dropped > 0 ? uiLanguage.text("{0}行破損", "{0} damaged lines", { 0: viewing.health.dropped }) : null,
                        viewing.health.seqRegression ? uiLanguage.text('ログ順序の不整合', 'Log sequence mismatch') : null,
                        viewing.health.metaBroken ? uiLanguage.text('会議情報（meeting.json）破損', 'Meeting metadata damaged') : null
                      ]
                        .filter(Boolean)
                        .join(' / ')}
                    </span>
                  )}
                {viewing.finalization && viewing.finalization.kind !== 'complete' && (
                  <span
                    className="viewing-health"
                    role="status"
                    title={uiLanguage.text('会議終了時に一部の処理が確定しませんでした', 'Some processing did not complete when the meeting ended')}
                  >
                    {viewing.finalization.kind === 'failed' ? uiLanguage.text('⚠ 終了処理失敗', '⚠ Finalization failed') : uiLanguage.text('⚠ 終了処理未完了', '⚠ Finalization incomplete')}
                  </span>
                )}
                <button className="secondary mini" onClick={() => setViewing(null)}>
                  {uiLanguage.text('ライブへ戻る', 'Return to live')}
                </button>
              </div>
            )}
            <ErrorBoundary label={uiLanguage.text('発言ログ', 'Transcript')}>
            <LiveTranscriptPane
              source={transcript}
              history={viewing?.segments}
              meetingLang={meetingLang}
              myLang={myLang}
              listening={viewing ? false : (status?.listening ?? false)}
              display={transcriptDisplay}
              onDisplayChange={changeTranscriptDisplay}
              onPaneMenu={(segment) => openPaneMenu('transcript', segment)}
            />
            </ErrorBoundary>
            <SpeakBar
              speakState={speakState}
              draftEn={draftEn}
              onDraftChange={setDraftEn}
              pttKey={pttKey}
              pttReady={status?.pttReady ?? false}
              pttFallbackReady={status?.pttFallbackReady ?? false}
              routeWarning={virtualMicMissing}
              onRouteWarningClick={() => openSetupGuide(false)}
              speakMarkers={speakMarkers}
              playingMarkerIndex={playingMarkerIndex}
              playedBytes={playedBytes}
              consecutiveGuard={status?.consecutiveGuard}
              meetingActive={status?.listening === true}
            />
          </section>
          {rightShown && (
            <>
              {!compactViewport && <div
                className="vsplit"
                title={uiLanguage.text('ドラッグで幅を調整(ダブルクリックで既定幅)', 'Drag to resize (double-click to restore the default width)')}
                onPointerDown={startRightDrag}
                onDoubleClick={() =>
                  applyLayout(
                    { ...layout, rightVisible: true, rightWidth: DEFAULT_UI_LAYOUT.rightWidth },
                    true
                  )
                }
              />}
              <div className={`right-slot ${compactViewport ? 'compact-drawer compact-drawer-end' : ''}`} style={{ width: layout.rightWidth }}>
                {/* S30-12: 議事録はLLMの自由出力を描画する唯一の場所。
                    壊れた値が来ても画面全体を巻き添えにしない(通訳・字幕は動かし続ける) */}
                <ErrorBoundary label={uiLanguage.text('議事録', 'Minutes')}>
                <MinutesPanel
                  live={liveMinutes}
                  viewingMinutesMd={viewing ? viewing.minutesMd : null}
                  viewingTitle={viewing ? viewing.title : null}
                  viewingStamp={viewing?.stamp ?? null}
                  canExport={viewing ? true : hasTranscript}
                  exporting={exporting || draftDialog !== null}
                  onExport={() => exportMinutes(viewing?.stamp)}
                  refreshing={refreshingMinutes}
                  detail={minutesDetail}
                  onDetailChange={refreshMinutes}
                  onRefresh={() => refreshMinutes(minutesDetail)}
                  onPaneMenu={() => openPaneMenu('minutes')}
                  minutesStudioEnabled={minutesStudioEnabled}
                  onOpenPowerUp={() => { if (SHOW_TICKET_CHIP) void openBilling('settings'); else setPowerUpOpen(true) }}
                  onOpenCalendarSettings={() => openSettingsModal('calendar')}
                  exportCalendarNotice={exportCalendar && (viewing ? exportCalendarStamp === viewing.stamp : !exportCalendarStamp) && (
                    <p className="minutes-linkage-status" data-export-calendar={exportCalendar.kind === 'done' ? exportCalendar.result.calendar : exportCalendar.kind}>
                      {exportCalendar.kind === 'ask' && <>
                        {uiLanguage.text('カレンダー連携がオフのため、予定には残っていません。', 'Calendar writing is off, so no event was kept.')}{' '}
                        <button type="button" className="link" onClick={() => void keepExportInCalendar()}>{uiLanguage.text('カレンダーにも残す', 'Keep in Calendar too')}</button>
                      </>}
                      {exportCalendar.kind === 'running' && uiLanguage.text('カレンダーへ書き込んでいます…', 'Writing to Calendar…')}
                      {exportCalendar.kind === 'done' && exportCalendar.result.calendar === 'written' && uiLanguage.text('詳細議事録をカレンダーの予定に残しました。', 'Kept the detailed minutes in your calendar event.')}
                      {exportCalendar.kind === 'done' && exportCalendar.result.calendar === 'failed' && <>
                        {uiLanguage.text('カレンダーへ書き込めませんでした: {reason}', 'Could not write to Calendar: {reason}', { reason: exportCalendar.result.calendarError === 'calendar_access_denied'
                          ? uiLanguage.text('アクセスが許可されていません', 'access is not allowed')
                          : exportCalendar.result.calendarError ?? '' })}{' '}
                        <button type="button" className="link" onClick={() => void window.cockpit?.openPrivacySettings('calendars')}>{uiLanguage.text('権限設定を開く…', 'Open permission settings…')}</button>
                      </>}
                    </p>
                  )}
                  onHide={() => compactViewport
                    ? setCompactPanel(null)
                    : applyLayout({ ...layout, rightVisible: false }, true)}
                />
                </ErrorBoundary>
              </div>
            </>
          )}
        </div>
      </div>
      {compactViewport && compactPanel !== null && (
        <button
          type="button"
          className="compact-panel-backdrop"
          aria-label={uiLanguage.text('サイドパネルを閉じる', 'Close side panel')}
          onClick={() => setCompactPanel(null)}
        />
      )}
      {showSettings && (
        <SettingsModal
          dedicatedBilling={SHOW_TICKET_CHIP}
          deviceInfo={{
            // S33-4a: 現在値はmainの取込セッション/デバイス監視が公開する(表示のみ)
            activeMicLabel: status?.activeMicLabel ?? null,
            systemMicLabel: status?.systemMicLabel ?? null,
            virtualMicLabel: status?.virtualMicLabel ?? null
          }}
          focusSection={settingsFocus}
          onOpenTipJar={() => setTipJarOpen(true)}
          onOpenPowerUp={() => { if (SHOW_TICKET_CHIP) void openBilling('settings'); else setPowerUpOpen(true) }}
          onClose={() => {
            boostResumeIntentRef.current = null // AP-94 (C-8): 同意/ログインせずに閉じたら再開意図も捨てる
            setShowSettings(false)
            setTimeout(() => {
              const origin = settingsReturnFocusRef.current
              if (origin?.isConnected && !(origin instanceof HTMLButtonElement && origin.disabled)) {
                origin.focus({ preventScroll: true })
              } else {
                settingsButtonRef.current?.focus({ preventScroll: true })
              }
            }, 0)
          }}
          onSaved={(next) => {
            settingsRef.current = next
            setPttKey(next.pttKey)
            uiLanguage.setPreference(next.uiLanguage)
            setTranscriptDisplay(normalizeTranscriptDisplay(next.transcriptDisplay))
          }}
          onOpenGuide={() => {
            openSetupGuide(true)
          }}
          onOpenBilling={() => void openBilling('settings')}
          onAccountStateChanged={() => {
            refreshPricing()
            void refreshMinutesStudioEntitlement()
            if (boostResumeIntentRef.current) setBoostResumeSignal((value) => value + 1)
          }}
          billingSummary={billingBadge.label}
          billingButtonRef={settingsBillingButtonRef}
          diagnosticButtonRef={settingsDiagnosticButtonRef}
          modalRef={settingsModalRef}
          suspended={settingsSuspended}
        />
      )}
      {boostConfirmOpen && billingState.surface === 'closed' && (
        <BoostConfirmDialog
          intent={boostIntent}
          working={boostWorking}
          onConfirm={(skipFutureConfirmation) => void confirmBoost(skipFutureConfirmation)}
          onClose={() => {
            setBoostConfirmOpen(false)
            setBoostIntent('performance')
            restoreBoostFocus()
          }}
        />
      )}
      {billingAnnouncement && (
        <div key={billingAnnouncement.id} role="status" aria-live="polite" data-billing-announcement="credited">
          {billingAnnouncement.message}
        </div>
      )}
      {nudge.current && !onedariSuppressed && (
        <OnedariCard current={nudge.current} actions={nudge} className={nudge.current.pattern.visual.kind === 'game' ? 'is-game' : undefined}
          labels={{ accept: uiLanguage.text('300円から応援する', 'Support from ¥300'), decline: uiLanguage.text('また今度', 'Maybe later'), close: uiLanguage.text('閉じる', 'Close'), title: uiLanguage.text('応援のおねだり', 'A little request for support') }}
          visual={(current) => <OnedariVisual current={current} />}
          body={(current, actions) => onedariBody(current, actions, uiLanguage.text)} />
      )}
      {myCalendarsSheetOpen && myCalendarsAsk && (
        <MyCalendarsSheet
          view={myCalendarsAsk}
          onDecided={() => { myCalendarsSettledRef.current = true; setMyCalendarsAsk(null) }}
          onLater={() => { myCalendarsSettledRef.current = true; setMyCalendarsAsk(null) }}
        />
      )}
      {tipJarOpen && <TipJarSheet locale={uiLanguage.locale} onClose={() => setTipJarOpen(false)} />}
      {draftDialog && <MinutesDraftDialog stamp={draftDialog.stamp} onClose={() => setDraftDialog(null)} onSaved={onDraftSaved} />}
      {powerUpOpen && (pricingView.doorB.kind === 'plans' ? <PlanSheet plan={pricingView.doorB} locale={uiLanguage.locale} onClose={() => setPowerUpOpen(false)} /> : <PowerUpSheet locale={uiLanguage.locale} onClose={() => setPowerUpOpen(false)} onCorporateInquiry={() => { setPowerUpOpen(false); openSettingsModal('consent') }} />)}
      {billingState.surface !== 'closed' && (
        <div className={`billing-sheet-backdrop ${billingState.surface === 'open_recovery' ? 'is-recovery' : 'is-decision'}`} onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeBilling()
        }}>
          <AccountBillingSurface
            state={billingState}
            pricingPresentation={billingPresentation}
            money={billingMoney}
            price={billingPrice}
            purchaseAction={billingAction}
            locale={uiLanguage.locale}
            currentLaneLabel={!status || effectiveProcessingMode(status.processingState) === 'local'
              ? uiLanguage.text('ローカル処理', 'On-device processing')
              : uiLanguage.text('クラウド処理', 'Cloud processing')}
            meetingActive={listening}
            runway={commercialRunway}
            onCorporateInquiry={() => { closeBilling(); openSettingsModal('consent') }}
            onPurchaseAction={() => {
              preparePurchase()
              return billingGatewayRef.current.beginPurchase()
            }}
            onEditionResult={applyEditionResult}
            onReopenCheckout={() => billingGatewayRef.current.reopenCheckout()}
            onRecheck={() => {
              void billingGatewayRef.current.recheck().then((next) => {
                if (next) dispatchBilling(billingStateSyncEvent(next))
              })
            }}
            onRetrySnapshot={retryBillingSnapshot}
            legalDocuments={billingLegalDocuments}
            onOpenLegalDocument={(kind, version) => {
              return billingGatewayRef.current.openLegalDocument(kind, version)
            }}
            onClose={closeBilling}
          />
        </div>
      )}
      {showGuide && <SetupGuideModal status={status} onClose={closeSetupGuide} />}
    </div>
  )
}
