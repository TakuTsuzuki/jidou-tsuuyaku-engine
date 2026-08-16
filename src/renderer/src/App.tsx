import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppStatus,
  Lang,
  ListenLang,
  LiveMinutes,
  MinutesExportResult,
  PttKey,
  SafeSettings,
  SettingsPatch,
  SpeakState,
  TranscriptSegment,
  TranslationUpdate
} from '@shared/types'
import { IPC } from '@shared/ipc'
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

/**
 * コクピット v2(docs/DESIGN-UI-COCKPIT-V2.md §2)
 * ┌─サイドバー─┬─ヘッダー(言語/同時通訳/🛡/📝/⚙/●開始)──────────┐
 * │ 履歴(上下貫通)├─発言ログ(全縦+下端に発話ドック)─┬─リアルタイム議事録─┤
 * └──────────┴─────────────────────┴─────────────┘
 * 境界はドラッグでリサイズ(S26-5)。共有セーフモード(S22)でサイドバー等を隠す。
 */
export function App(): React.JSX.Element {
  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [liveMinutes, setLiveMinutes] = useState<LiveMinutes | null>(null)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [speakState, setSpeakState] = useState<SpeakState>({ phase: 'idle' })
  const [draftEn, setDraftEn] = useState('')
  const [meetingLang, setMeetingLang] = useState<ListenLang>('auto')
  const [myLang, setMyLang] = useState<Lang>('ja')
  const [exporting, setExporting] = useState(false)
  // S31-3: 議事録パネルの「更新」(即時再生成。ファイルは書かない)
  const [refreshingMinutes, setRefreshingMinutes] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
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
  const prevSpeakPhase = useRef<SpeakState['phase']>('idle')
  // S18-1: ネイティブ再生のプレイヤー世代(playback-stalled自動復旧で進む)。
  // 世代が変わったら再生位置0リセットなので、live中は旧基準のマーカーを破棄する
  const playbackGeneration = useRef(-1)
  const settingsRef = useRef<SafeSettings | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const layoutRef = useRef<UiLayout>(DEFAULT_UI_LAYOUT)
  const viewingRef = useRef(false)
  layoutRef.current = layout
  viewingRef.current = viewing !== null

  useEffect(() => {
    const offs = [
      window.cockpit?.on(IPC.M2R.TRANSCRIPT, (seg) => {
        const s = seg as TranscriptSegment
        setSegments((prev) => {
          const i = prev.findIndex((p) => p.id === s.id)
          if (i < 0) {
            // S26: 閲覧モード中の新着finalはサイドバーの未読バッジで知らせる(§2.3)
            if (viewingRef.current && s.isFinal) setLiveBadge((b) => b + 1)
            return [...prev, s]
          }
          const next = [...prev]
          next[i] = { ...next[i], ...s }
          return next
        })
      }),
      window.cockpit?.on(IPC.M2R.TRANSCRIPT_REMOVE, (payload) => {
        const { id } = payload as { id: string }
        setSegments((prev) => prev.filter((segment) => segment.id !== id))
      }),
      window.cockpit?.on(IPC.M2R.TRANSLATION, (u) => {
        const t = u as TranslationUpdate
        setSegments((prev) =>
          prev.map((p) =>
            p.id === t.segmentId
              ? { ...p, translations: { ...p.translations, [t.lang]: t.text } }
              : p
          )
        )
      }),
      window.cockpit?.on(IPC.M2R.LIVE_MINUTES, (l) => setLiveMinutes(l as LiveMinutes)),
      window.cockpit?.on(IPC.M2R.STATUS, (s) => setStatus(s as AppStatus)),
      window.cockpit?.on(IPC.M2R.SPEAK_STATE, (s) => {
        const st = s as SpeakState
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
      })
    ]
    // S7-15: 購読確立「後」に現在状態をpullで同期する。pushだけだと、購読前に
    // mainがannounceした状態(例: E2Eの先行listen-start)を永久に取り逃がす
    void window.cockpit?.getStatus?.().then((s) => setStatus(s))
    return () => offs.forEach((off) => off?.())
  }, [])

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
          setMeetingLang(s.meetingLang)
          setMyLang(s.myLang)
          setPttKey(s.pttKey)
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

  // S33-4a/4b: マイク取込(S7系)も再生(barge-in停止・デバッグ録音タップ含む)も
  // mainへ移設済み。rendererに音声資産は残っていない
  const listening = !!status?.listening

  // R19(v4)/S8-7撤廃: 同時通訳の送出は**AI訳のみ**(EpiAgent準拠)。
  // 原声ミックス(boost+compressor+GainNode→仮想マイク)はクリップ・混濁の根源として全廃した

  // R15: 会議音声はmainプロセスのシステム出力タップが取得するため、rendererの取込は不要
  const toggleListen = useCallback(async () => {
    if (status?.listening) {
      await window.cockpit?.listenStop()
      // S26: 停止で自動保存されたセッションを一覧へ反映(議事録の非同期生成分は追い掛け更新)
      refreshHistory()
      setTimeout(refreshHistory, 5000)
      return
    }
    setViewing(null) // §2.3: 会議が始まるのに過去ログを見ていて気づかない事故を防ぐ
    await window.cockpit?.listenStart({ meetingLang, myLang })
  }, [status?.listening, meetingLang, myLang, refreshHistory])

  const exportMinutes = useCallback(async () => {
    setExporting(true)
    try {
      ;(await window.cockpit?.exportMinutes()) as MinutesExportResult | undefined
    } finally {
      setExporting(false)
    }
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
    void window.cockpit?.headerMenu?.({ hasTranscript, exporting }).then((r) => {
      if (r?.action === 'reset') void resetThread()
      if (r?.action === 'export') void exportMinutes()
    })
  }, [hasTranscript, exporting, resetThread, exportMinutes])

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
                    `${s.speaker}: ${s.text}`,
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

  const sidebarShown = layout.sidebarVisible

  return (
    <div className="cockpit" ref={rootRef}>
      {sidebarShown && (
        <>
          <div className="sidebar-slot" style={{ width: layout.sidebarWidth }}>
            <HistorySidebar
              folders={historyFolders}
              entries={historyEntries}
              selectedStamp={viewing?.stamp ?? null}
              listening={listening}
              liveBadge={liveBadge}
              onSelect={openHistory}
              onSelectLive={() => {
                setViewing(null)
                setLiveBadge(0)
              }}
              onChanged={refreshHistory}
              onNewThread={() => void resetThread()}
              onHide={() => applyLayout({ ...layout, sidebarVisible: false }, true)}
            />
          </div>
          <div
            className="vsplit"
            title="ドラッグで幅を調整(ダブルクリックで既定幅)"
            onPointerDown={startSidebarDrag}
            onDoubleClick={() =>
              applyLayout(
                { ...layout, sidebarVisible: true, sidebarWidth: DEFAULT_UI_LAYOUT.sidebarWidth },
                true
              )
            }
          />
        </>
      )}
      <div className="main-region">
        <HeaderBar
          status={status}
          meetingLang={meetingLang}
          myLang={myLang}
          speakPhase={speakState.phase}
          sidebarVisible={layout.sidebarVisible}
          rightVisible={layout.rightVisible}
          onToggleSidebar={() =>
            applyLayout({ ...layout, sidebarVisible: !layout.sidebarVisible }, true)
          }
          onToggleRight={() => applyLayout({ ...layout, rightVisible: !layout.rightVisible }, true)}
          onOpenMenu={openOverflowMenu}
          onMeetingLangChange={(l) => {
            setMeetingLang(l)
            persistSetting({ meetingLang: l })
            if (listening) void window.cockpit?.setListenLangs({ meetingLang: l, myLang })
          }}
          onMyLangChange={(l) => {
            setMyLang(l)
            persistSetting({ myLang: l })
            if (listening) void window.cockpit?.setListenLangs({ meetingLang, myLang: l })
          }}
          onToggleListen={() => void toggleListen()}
          onToggleLive={() => void window.cockpit?.speakLive(speakState.phase !== 'live')}
          onOpenSettings={() => {
            setSettingsFocus(null)
            setShowSettings(true)
          }}
          onOpenApiSettings={() => {
            setSettingsFocus('apiKey')
            setShowSettings(true)
          }}
        />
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
          {layout.rightVisible && (
            <>
              <div
                className="vsplit"
                title="ドラッグで幅を調整(ダブルクリックで既定幅)"
                onPointerDown={startRightDrag}
                onDoubleClick={() =>
                  applyLayout(
                    { ...layout, rightVisible: true, rightWidth: DEFAULT_UI_LAYOUT.rightWidth },
                    true
                  )
                }
              />
              <div className="right-slot" style={{ width: layout.rightWidth }}>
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
                  onRefresh={() => {
                    setRefreshingMinutes(true)
                    void window.cockpit
                      ?.refreshMinutes?.()
                      // 生成完了はLIVE_MINUTESのpushで届く。ここでは連打だけ抑える
                      .finally(() => setTimeout(() => setRefreshingMinutes(false), 1200))
                  }}
                  onPaneMenu={() => openPaneMenu('minutes')}
                  onHide={() => applyLayout({ ...layout, rightVisible: false }, true)}
                />
                </ErrorBoundary>
              </div>
            </>
          )}
        </div>
      </div>
      {showSettings && (
        <SettingsModal
          deviceInfo={{
            // S33-4a: 現在値はmainの取込セッション/デバイス監視が公開する(表示のみ)
            activeMicLabel: status?.activeMicLabel ?? null,
            systemMicLabel: status?.systemMicLabel ?? null,
            virtualMicLabel: status?.virtualMicLabel ?? null
          }}
          focusSection={settingsFocus}
          onClose={() => setShowSettings(false)}
          onSaved={(next) => {
            settingsRef.current = next
            setPttKey(next.pttKey)
          }}
          onOpenGuide={() => {
            setShowSettings(false)
            setShowGuide(true)
          }}
        />
      )}
      {showGuide && <SetupGuideModal status={status} onClose={() => setShowGuide(false)} />}
    </div>
  )
}
