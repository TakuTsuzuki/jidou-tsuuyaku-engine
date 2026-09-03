import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppStatus,
  LiveMinutes,
  MinutesExportResult,
  PttKey,
  SafeSettings,
  SettingsPatch,
  SpeakState,
  TranscriptDisplayPreferences,
  TranscriptSegment,
  TranslationUpdate
} from '@shared/types'
import { DEFAULT_TRANSCRIPT_DISPLAY } from '@shared/types'
import { normalizeTranscriptDisplay } from '@shared/transcriptView'
import {
  applyTranslationUpdate,
  transcriptAfterListeningChange,
  upsertTranscriptSegment
} from '@shared/transcriptTimeline'
import { IPC } from '@shared/ipc'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import type { HistoryEntry, HistoryFolder, HistorySessionData } from '@shared/history'
import {
  DEFAULT_UI_LAYOUT,
  resolveRightDrag,
  resolveSidebarDrag,
  type UiLayout
} from '@shared/cockpitLayout'
import { TranscriptPane, type SegmentMenuPayload } from './components/TranscriptPane'
import { ErrorBoundary } from './components/ErrorBoundary'
import { MinutesPanel, minutesToMarkdown } from './components/MinutesPanel'
import { SpeakBar } from './components/SpeakBar'
import { HeaderBar } from './components/HeaderBar'
import { HistorySidebar } from './components/HistorySidebar'
import { SettingsModal } from './components/SettingsModal'
import { SetupGuideModal } from './components/SetupGuideModal'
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
import { createEditionBillingGateway } from '@edition/renderer'
import { AccountBillingSurface } from './billing/AccountBillingSurface'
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
import { isMinutesDetail, type MinutesDetail } from '@shared/minutesDetail'
import { LOCAL_MEETING_RETENTION_DISCLOSURE_JA } from '@shared/retention'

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
  const languagePreferences = useLanguagePreferences()
  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [liveMinutes, setLiveMinutes] = useState<LiveMinutes | null>(null)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [speakState, setSpeakState] = useState<SpeakState>({ phase: 'idle' })
  const [draftEn, setDraftEn] = useState('')
  const [exporting, setExporting] = useState(false)
  // S49: 議事録パネルの全体更新/粒度変更(即時再生成。ファイルは書かない)
  const [refreshingMinutes, setRefreshingMinutes] = useState(false)
  const [minutesDetail, setMinutesDetail] = useState<MinutesDetail>('standard')
  const [showSettings, setShowSettings] = useState(false)
  const [settingsSuspended, setSettingsSuspended] = useState(false)
  const [billingState, setBillingState] = useState<BillingState>(initialBillingState)
  const [billingMoney, setBillingMoney] = useState<MoneySnapshot | null>(null)
  const [commercialRunway, setCommercialRunway] = useState<import('./billing/types').CommercialRunwaySnapshot | null>(null)
  const [billingPrice, setBillingPrice] = useState<PriceSnapshot | null>(null)
  const [billingAction, setBillingAction] = useState<PurchaseActionPresentation | null>(null)
  const [billingSnapshotId, setBillingSnapshotId] = useState<string | null>(null)
  const [billingLegalDocuments, setBillingLegalDocuments] = useState<readonly ConsentDocument[]>([])
  const [billingBanner, setBillingBanner] = useState<'warning' | 'exhausted' | null>(null)
  const [billingAnnouncement, setBillingAnnouncement] = useState<{ id: number; message: string } | null>(null)
  // S26-8: クリッカブルステータスから設定を開く時の節指定(LLMバッジ→apiKey等)
  const [settingsFocus, setSettingsFocus] = useState<'apiKey' | 'devices' | null>(null)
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
  const [compactPanel, setCompactPanel] = useState<CompactPanel>(null)
  const prevSpeakPhase = useRef<SpeakState['phase']>('idle')
  const prevListening = useRef(false)
  // S18-1: ネイティブ再生のプレイヤー世代(playback-stalled自動復旧で進む)。
  // 世代が変わったら再生位置0リセットなので、live中は旧基準のマーカーを破棄する
  const playbackGeneration = useRef(-1)
  const minutesRefreshTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settingsRef = useRef<SafeSettings | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const billingGatewayRef = useRef(createEditionBillingGateway())
  const billingOriginRef = useRef<'header' | 'banner' | 'settings'>('header')
  const headerBillingButtonRef = useRef<HTMLButtonElement>(null)
  const bannerBillingButtonRef = useRef<HTMLButtonElement>(null)
  const settingsBillingButtonRef = useRef<HTMLButtonElement>(null)
  const settingsModalRef = useRef<HTMLDivElement>(null)
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const settingsScrollTopRef = useRef(0)
  const billingLoadGenerationRef = useRef(0)
  const billingStateRef = useRef<BillingState>(initialBillingState())
  const layoutRef = useRef<UiLayout>(DEFAULT_UI_LAYOUT)
  const viewingRef = useRef(false)
  layoutRef.current = layout
  viewingRef.current = viewing !== null
  billingStateRef.current = billingState

  const executeBillingEffect = useCallback((effect: BillingEffect): void => {
    switch (effect.type) {
      case 'DEVELOPER_UNKNOWN_EVENT':
        console.warn(`[billing] ignored unknown event: ${effect.eventType}`)
        return
      case 'ANNOUNCE_CREDITED':
        setBillingBanner(null)
        setBillingAnnouncement((previous) => ({
          id: (previous?.id ?? 0) + 1,
          message: '残高へ反映しました。クラウド処理への復帰を確認しています。'
        }))
    }
  }, [])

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
      setCompactViewport(query.matches)
      if (!query.matches) setCompactPanel(null)
    }
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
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
    const receiveStatus = (value: unknown): void => {
      const st = value as AppStatus
      const wasListening = prevListening.current
      const nextListening = !!st.listening
      // S43-5: updater実行時にはrefが次状態へ進んでいるため、遷移前値を先に固定する。
      prevListening.current = nextListening
      setSegments((prev) =>
        transcriptAfterListeningChange(prev, wasListening, nextListening)
      )
      setStatus(st)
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
    let statusPushSeen = false
    let speakStatePushSeen = false
    let liveMinutesPushSeen = false
    const offs = [
      window.cockpit?.on(IPC.M2R.TRANSCRIPT, (seg) => {
        const s = seg as TranscriptSegment
        setSegments((prev) => {
          const i = prev.findIndex((p) => p.id === s.id)
          if (i < 0) {
            // S26: 閲覧モード中の新着finalはサイドバーの未読バッジで知らせる(§2.3)
            if (viewingRef.current && s.isFinal) setLiveBadge((b) => b + 1)
          }
          return upsertTranscriptSegment(prev, s)
        })
      }),
      window.cockpit?.on(IPC.M2R.TRANSCRIPT_REMOVE, (payload) => {
        const { id } = payload as { id: string }
        setSegments((prev) => prev.filter((segment) => segment.id !== id))
      }),
      window.cockpit?.on(IPC.M2R.TRANSLATION, (u) => {
        const t = u as TranslationUpdate
        setSegments((prev) => applyTranslationUpdate(prev, t))
      }),
      window.cockpit?.on(IPC.M2R.LIVE_MINUTES, (value) => {
        liveMinutesPushSeen = true
        receiveLiveMinutes(value)
      }),
      window.cockpit?.on(IPC.M2R.STATUS, (s) => {
        statusPushSeen = true
        receiveStatus(s)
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
        if (event.type === 'billing_notification_click') {
          void openBilling('banner', (event as { surface?: unknown }).surface === 'open_recovery' ? 'open_recovery' : 'open_summary')
        }
        if (event.type === 'billing_parity_state') {
          billingParityEvents((event as { state?: unknown }).state)
            ?.forEach((billingEvent) => dispatchBilling(billingEvent))
        }
        if (event.type === 'money_snapshot') {
          const nextMoney = parseMoneySnapshot(event.money)
          if (nextMoney) setBillingMoney(nextMoney)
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
          const billingEvent = purchaseStatusEventFromWire(event.purchase)
          if (billingEvent) dispatchBilling(billingEvent)
        }
      })
    ]
    // S7-15: 購読確立「後」に現在状態をpullで同期する。pushだけだと、購読前に
    // mainがannounceした状態(例: E2Eの先行listen-start)を永久に取り逃がす
    void window.cockpit?.getStatus?.().then((s) => {
      if (!statusPushSeen) receiveStatus(s)
    })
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
  }, [dispatchBilling])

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
    refreshHistory()
  }, [refreshHistory])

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
    billingBanner === 'exhausted'
  )

  const loadBillingSnapshot = useCallback(async (generation: number) => {
    try {
      const snapshot = await billingGatewayRef.current.loadSnapshot(navigator.language || 'ja-JP')
      if (generation !== billingLoadGenerationRef.current) return
      setBillingMoney(snapshot.money)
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
  }, [dispatchBilling])

  const openBilling = useCallback(async (
    origin: 'header' | 'banner' | 'settings',
    surface: 'open_summary' | 'open_recovery' = 'open_summary'
  ) => {
    billingOriginRef.current = origin
    if (origin === 'settings') {
      settingsScrollTopRef.current = settingsModalRef.current?.scrollTop ?? 0
      setSettingsSuspended(true)
    }
    const generation = ++billingLoadGenerationRef.current
    setBillingMoney(null)
    setBillingPrice(null)
    setBillingAction(null)
    setBillingSnapshotId(null)
    setBillingLegalDocuments([])
    dispatchBilling({ type: 'OPEN', surface })
    await loadBillingSnapshot(generation)
  }, [dispatchBilling, loadBillingSnapshot])

  const retryBillingSnapshot = useCallback(() => {
    const generation = ++billingLoadGenerationRef.current
    setBillingMoney(null)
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

  const closeBilling = useCallback(() => {
    const restoreSettings = settingsSuspended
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
          : headerBillingButtonRef.current
        if (origin?.isConnected && !origin.disabled) origin.focus()
        else headerBillingButtonRef.current?.focus()
      }, 0)
    }
  }, [dispatchBilling, settingsSuspended])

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
        message: '開始できませんでした。クラウド接続、APIキー、言語設定を確認して、もう一度お試しください。'
      } : previous)
    }
  }, [status?.listening, refreshHistory])

  const exportMinutes = useCallback(async () => {
    setExporting(true)
    try {
      ;(await window.cockpit?.exportMinutes()) as MinutesExportResult | undefined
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
    if (!window.confirm('現在の発言ログ・議事録・文脈を初期化しますか？')) return
    await window.cockpit?.threadReset()
    setSegments([])
    setLiveMinutes(null)
    setDraftEn('')
    refreshHistory()
  }, [refreshHistory])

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

  // S26-7: 「…」オーバーフローメニュー(低頻度操作)。表示はmainのネイティブメニュー、
  // 実処理(確認ダイアログ・状態更新)はここで行う
  const hasTranscript = segments.some((s) => s.isFinal)
  const openOverflowMenu = useCallback(() => {
    const listening = status?.listening ?? false
    const recording = status?.recordingEnabled ?? false
    const live = speakState.phase === 'live'
    const liveAvailable = listening && status?.processingMode !== 'local' && status?.cloudActive !== false
    void window.cockpit?.headerMenu?.({
      hasTranscript,
      exporting,
      listening,
      recording,
      live,
      liveAvailable
    }).then((r) => {
      if (r?.action === 'reset') void resetThread()
      if (r?.action === 'export') void exportMinutes()
      if (r?.action === 'show-caption') void window.cockpit?.captionShow()
      if (r?.action === 'toggle-live') void window.cockpit?.speakLive(!live)
      if (r?.action === 'toggle-recording') {
        if (!recording && !window.confirm(
          `相手の許可を得た会議だけ音声を保存してください。\n\n${LOCAL_MEETING_RETENTION_DISCLOSURE_JA}\n\nこの会議の音声保存を開始しますか？`
        )) return
        void window.cockpit?.setRecording(recording
          ? { enabled: false }
          : { enabled: true, policyVersion: 'recording-v1', attestedAt: new Date().toISOString() })
      }
    })
  }, [hasTranscript, exporting, status, speakState.phase, resetThread, exportMinutes])

  // S26-8⑧: ペインメニュー(オブジェクト→ペイン→グローバルの3層)。表示はmain、実行はここ
  const openPaneMenu = useCallback(
    (pane: 'transcript' | 'minutes', segment?: SegmentMenuPayload) => {
      const shown = viewing ? viewing.segments : segments
      const hasContent =
        pane === 'transcript' ? shown.length > 0 : !!(viewing ? viewing.minutesMd : liveMinutes)
      void window.cockpit
        ?.paneMenu?.({ pane, segment, hasContent, canExport: hasTranscript, exporting })
        .then((r) => {
          switch (r?.action) {
            case 'copyAll': {
              const text = shown
                .map((s) =>
                  [
                    `${displaySpeakerLabel(s.speaker)}: ${s.text}`,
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
                  ? minutesToMarkdown(liveMinutes)
                  : ''
              if (md) void navigator.clipboard.writeText(md)
              break
            }
            case 'export':
              void exportMinutes()
              break
            case 'reset':
              void resetThread()
              break
            case 'settings':
              setSettingsFocus(null)
              setShowSettings(true)
              break
          }
        })
    },
    [viewing, segments, liveMinutes, hasTranscript, exporting, exportMinutes, resetThread]
  )

  const responsivePanels = resolveResponsivePanels(layout, compactViewport, compactPanel)
  const { sidebarShown, rightShown } = responsivePanels

  return (
    <div className="cockpit" ref={rootRef}>
      {sidebarShown && (
        <>
          <div className={`sidebar-slot ${compactViewport ? 'compact-drawer compact-drawer-start' : ''}`} inert={billingState.surface !== 'closed'} style={{ width: layout.sidebarWidth }}>
            <HistorySidebar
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
            title="ドラッグで幅を調整(ダブルクリックで既定幅)"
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
      <div className="main-region" inert={billingState.surface !== 'closed'}>
        <HeaderBar
          status={status}
          speakPhase={speakState.phase}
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
          onOpenSettings={() => {
            setSettingsFocus(null)
            setShowSettings(true)
          }}
          onOpenBilling={() => void openBilling('header')}
          onRetryWhisperModel={() => void window.cockpit?.retryWhisperModel()}
          settingsButtonRef={settingsButtonRef}
          billingButtonRef={headerBillingButtonRef}
          billingBadge={billingBadge}
        />
        <LanguagePreferenceNotices />
        {billingBanner && billingState.surface === 'closed' && (
          <div className={`billing-banner ${billingBanner}`} role={billingBanner === 'exhausted' ? 'alert' : 'status'} aria-live={billingBanner === 'exhausted' ? 'assertive' : 'polite'}>
            <span>{billingBanner === 'exhausted' ? '残高が不足したため、ローカル処理で会議を続けています。' : 'クラウド利用枠が少なくなっています。'}</span>
            <button ref={bannerBillingButtonRef} onClick={() => void openBilling('banner', 'open_recovery')}>残高を追加</button>
          </div>
        )}
        <div className="content-row">
          <section className="center-col">
            {viewing && (
              <div className="viewing-banner">
                <span>📖 {viewing.title} を閲覧中(読み取り専用)</span>
                {/* S35 Phase3: 破損ヘルスを隠さない(読めた範囲で表示していることの明示) */}
                {viewing.health &&
                  (viewing.health.dropped > 0 ||
                    viewing.health.seqRegression ||
                    viewing.health.metaBroken) && (
                    <span
                      className="viewing-health"
                      title="会議ログの一部が壊れています。読めた範囲を表示しています"
                    >
                      ⚠{' '}
                      {[
                        viewing.health.dropped > 0 ? `${viewing.health.dropped}行破損` : null,
                        viewing.health.seqRegression ? 'ログ順序の不整合' : null,
                        viewing.health.metaBroken ? '会議情報(meeting.json)破損' : null
                      ]
                        .filter(Boolean)
                        .join(' / ')}
                    </span>
                  )}
                {viewing.finalization && viewing.finalization.kind !== 'complete' && (
                  <span
                    className="viewing-health"
                    role="status"
                    title="会議終了時に一部の処理が確定しませんでした"
                  >
                    ⚠ 終了処理{viewing.finalization.kind === 'failed' ? '失敗' : '未完了'}
                  </span>
                )}
                <button className="secondary mini" onClick={() => setViewing(null)}>
                  ライブへ戻る
                </button>
              </div>
            )}
            <ErrorBoundary label="発言ログ">
            <TranscriptPane
              segments={viewing ? viewing.segments : segments}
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
              routeWarning={virtualMicMissing}
              onRouteWarningClick={() => setShowGuide(true)}
              speakMarkers={speakMarkers}
              playingMarkerIndex={playingMarkerIndex}
              playedBytes={playedBytes}
            />
          </section>
          {rightShown && (
            <>
              {!compactViewport && <div
                className="vsplit"
                title="ドラッグで幅を調整(ダブルクリックで既定幅)"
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
                <ErrorBoundary label="議事録">
                <MinutesPanel
                  live={liveMinutes}
                  viewingMinutesMd={viewing ? viewing.minutesMd : null}
                  viewingTitle={viewing ? viewing.title : null}
                  canExport={hasTranscript}
                  exporting={exporting}
                  onExport={() => void exportMinutes()}
                  refreshing={refreshingMinutes}
                  detail={minutesDetail}
                  onDetailChange={refreshMinutes}
                  onRefresh={() => refreshMinutes(minutesDetail)}
                  onPaneMenu={() => openPaneMenu('minutes')}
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
          aria-label="サイドパネルを閉じる"
          onClick={() => setCompactPanel(null)}
        />
      )}
      {showSettings && (
        <SettingsModal
          deviceInfo={{
            // S33-4a: 現在値はmainの取込セッション/デバイス監視が公開する(表示のみ)
            activeMicLabel: status?.activeMicLabel ?? null,
            systemMicLabel: status?.systemMicLabel ?? null,
            virtualMicLabel: status?.virtualMicLabel ?? null
          }}
          focusSection={settingsFocus}
          onClose={() => {
            setShowSettings(false)
            setTimeout(() => settingsButtonRef.current?.focus({ preventScroll: true }), 0)
          }}
          onSaved={(next) => {
            settingsRef.current = next
            setPttKey(next.pttKey)
          }}
          onOpenGuide={() => {
            setShowSettings(false)
            setShowGuide(true)
          }}
          onOpenBilling={() => void openBilling('settings')}
          billingButtonRef={settingsBillingButtonRef}
          modalRef={settingsModalRef}
          suspended={settingsSuspended}
        />
      )}
      {billingAnnouncement && (
        <div key={billingAnnouncement.id} role="status" aria-live="polite" data-billing-announcement="credited">
          {billingAnnouncement.message}
        </div>
      )}
      {billingState.surface !== 'closed' && (
        <div className="billing-sheet-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeBilling()
        }}>
          <AccountBillingSurface
            state={billingState}
            money={billingMoney}
            price={billingPrice}
            purchaseAction={billingAction}
            locale={navigator.language || 'ja-JP'}
            currentLaneLabel={status?.processingMode === 'local' ? 'ローカル処理' : 'クラウド処理'}
            runway={commercialRunway}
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
      {showGuide && <SetupGuideModal status={status} onClose={() => setShowGuide(false)} />}
    </div>
  )
}
