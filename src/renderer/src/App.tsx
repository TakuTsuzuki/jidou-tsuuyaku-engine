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
import { playTts, stopTts } from './audio/playback'
import { setVirtualMicCandidates } from './audio/virtualMicPrefs'
import {
  endSpeakStream,
  getWorkletAudioStats,
  getWorkletPushedCount,
  pushSpeakChunk,
  setDebugTxCapture,
  setSpeakStreamCallbacks
} from './audio/speakStream'
import {
  currentMarkerIndex,
  playedInputBytes,
  type SpeakMarker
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
  const settingsRef = useRef<SafeSettings | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const layoutRef = useRef<UiLayout>(DEFAULT_UI_LAYOUT)
  const viewingRef = useRef(false)
  layoutRef.current = layout
  viewingRef.current = viewing !== null

  useEffect(() => {
    setSpeakStreamCallbacks({
      onDrained: () => void window.cockpit?.speakPlaybackDone()
    })
    // S14: 再生投入カウンタをmainのFlowMonitorへ定期報告する
    const flowTimer = setInterval(() => {
      const stats = getWorkletAudioStats()
      window.cockpit?.reportAudioFlow(
        getWorkletPushedCount(),
        stats.underruns,
        stats.rebuffers,
        stats.pushPeak,
        stats.routed
      )
    }, 2000)
    return () => {
      clearInterval(flowTimer)
      setSpeakStreamCallbacks({})
    }
  }, [])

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
      window.cockpit?.on(IPC.M2R.STATUS, (s) => {
        setStatus(s as AppStatus)
        // 仮想マイク候補はmainのconfigが単一ソース(S6系)。sink解決/マイク除外へ反映
        setVirtualMicCandidates((s as AppStatus).virtualMicCandidates)
      }),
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
      window.cockpit?.on(IPC.M2R.TTS_AUDIO, (wav) => {
        void playTts(wav as ArrayBuffer, () => void window.cockpit?.speakPlaybackDone()).then(
          ({ routedToMeeting }) => setVirtualMicMissing(!routedToMeeting)
        )
      }),
      // S8-4: リアルタイム通訳音声のストリーム再生(仮想マイクへ)。
      // 破棄チャンク(accepted:false)を経路NG扱いすると「⚠︎相手に未送出」が誤表示される
      window.cockpit?.on(IPC.M2R.SPEAK_AUDIO_CHUNK, (pcm) => {
        void pushSpeakChunk(pcm as ArrayBuffer).then(({ accepted, routedToMeeting }) => {
          if (accepted) setVirtualMicMissing(!routedToMeeting)
        })
      }),
      window.cockpit?.on(IPC.M2R.SPEAK_AUDIO_DONE, (d) => {
        endSpeakStream(!!(d as { abort?: boolean } | undefined)?.abort)
        // S18-1: live中のDONE(playback-stalled自動復旧)はプレイヤー作り直し=再生位置0リセット。
        // mainも送出バイト基準を0へ揃えるので、旧基準のマーカーは破棄して整合させる
        if (prevSpeakPhase.current === 'live') {
          setSpeakMarkers([])
          setPlayedBytes(0)
        }
      })
    ]
    // S7-15: 購読確立「後」に現在状態をpullで同期する。pushだけだと、購読前に
    // mainがannounceした状態(例: E2Eの先行listen-start)を永久に取り逃がす
    void window.cockpit?.getStatus?.().then((s) => setStatus(s))
    return () => offs.forEach((off) => off?.())
  }, [])

  // S15-1/S18-1: 逐次・同時通訳中はworkletの再生位置を250ms周期で追跡する。
  useEffect(() => {
    if (speakState.phase !== 'speaking' && speakState.phase !== 'live') {
      setPlayingMarkerIndex(-1)
      setPlayedBytes(0)
      return
    }

    if (speakState.phase === 'speaking' && speakMarkers.length === 0) {
      setPlayingMarkerIndex(-1)
      return
    }

    const updatePosition = (): void => {
      const stats = getWorkletAudioStats()
      const bytes = playedInputBytes(stats.playedSamples, stats.outputRate)
      if (speakState.phase === 'live') {
        setPlayedBytes(bytes)
        setPlayingMarkerIndex(-1)
      } else {
        setPlayingMarkerIndex(currentMarkerIndex(speakMarkers, bytes))
      }
    }
    updatePosition()
    const timer = setInterval(updatePosition, 250)
    return () => clearInterval(timer)
  }, [speakState.phase, speakMarkers])

  // S33-4a: マイク取込・デバイス列挙はmainのネイティブセッションが所有する。
  // rendererは表示用の現在値(status.activeMicLabel / systemMicLabel / virtualMicLabel)を
  // 受け取るだけで、getUserMedia/enumerateDevicesによる取込・解決は行わない
  // (再生sink解決=playback/speakStreamは段階4bまで従来どおり)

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

  // S33-4a: マイク取込(S7系: ダッキング/既定入力追従/死亡フェイルオーバー)は
  // mainのMicSessionControllerへ移設した。rendererに残る音声資産は再生系
  // (playback/speakStream=段階4b対象)のみで、取込のgetUserMedia/enumerateDevicesは無い。
  const listening = !!status?.listening

  // 逐次通訳のidle復帰でローカルTTS再生を確実に止める(旧マイク管理エフェクトから分離)
  useEffect(() => {
    if (speakState.phase === 'idle') stopTts()
  }, [speakState.phase])

  // S9-6拡張v3: JIDO_DEBUG時のみ、再生worklet出力タップ(dbg-tx-ai)を有効化する。
  // 仮想マイク最終ミックス(dbg-vmic)の録音はS33-4aでmainのネイティブ取込へ移設済み
  useEffect(() => {
    setDebugTxCapture(!!status?.debugAudioCapture)
  }, [status?.debugAudioCapture])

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
