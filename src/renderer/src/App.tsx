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
import { resolveVirtualMicName } from '@shared/virtualMic'
import { ErrorBoundary } from './components/ErrorBoundary'
import { MinutesPanel, minutesToMarkdown } from './components/MinutesPanel'
import { SpeakBar } from './components/SpeakBar'
import { HeaderBar } from './components/HeaderBar'
import { HistorySidebar } from './components/HistorySidebar'
import { SettingsModal } from './components/SettingsModal'
import { SetupGuideModal } from './components/SetupGuideModal'
import { listAudioInputs, startCapture, type AudioInputInfo, type CaptureHandle } from './audio/capture'
import { playTts, stopTts } from './audio/playback'
import { setVirtualMicCandidates, virtualMicCandidates } from './audio/virtualMicPrefs'
import {
  endSpeakStream,
  getWorkletAudioStats,
  getWorkletPushedCount,
  pushSpeakChunk,
  setDebugTxCapture,
  setSpeakStreamCallbacks
} from './audio/speakStream'
import { resolveMicDeviceId } from '@shared/micResolve'
import {
  DEAD_INPUT_RMS,
  DEAD_INPUT_WINDOW_MS,
  myMicCaptureActive,
  SilentInputDetector
} from '@shared/micRouting'
import { rmsInt16 } from '@shared/pcm'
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
  const [inputs, setInputs] = useState<AudioInputInfo[]>([])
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
  // S25: 設定のデバイス状態表示用: いま実際にキャプチャ中のマイクラベル
  const [activeMicLabel, setActiveMicLabel] = useState<string | null>(null)
  const prevSpeakPhase = useRef<SpeakState['phase']>('idle')
  const micCapture = useRef<CaptureHandle | null>(null)
  const micStarting = useRef(false)
  const micGeneration = useRef(0)
  // S7-14: マイクデバイス消失(BT切断等)でトラックがendedになったら再解決を促す
  const [micEpoch, setMicEpoch] = useState(0)
  // S7-18: デジタル無音が続いたデバイスは「死んでいる」として除外し自動フェイルオーバー
  const deadMicLabels = useRef<Set<string>>(new Set())
  const deadMicDetector = useRef(new SilentInputDetector(DEAD_INPUT_RMS, DEAD_INPUT_WINDOW_MS))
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

  // デバイス一覧の同期: 起動時+抜き差し(devicechange)で更新。
  // 会議音声はシステム出力タップ(R15)のためデバイス選択は不要。マイクは 記憶 > 自動
  const deviceRetry = useRef(0)
  const refreshDevices = useCallback(async () => {
    try {
      const list = await listAudioInputs()
      deviceRetry.current = 0
      // S7-18: デバイス構成が変わったら死亡判定をリセット(BT再接続後の復活に道を残す)
      deadMicLabels.current.clear()
      setInputs(list)
    } catch {
      setInputs([])
      // S7-16: 起動直後は列挙probeが失敗しうる。devicechange頼みにせず自前で再試行しないと、
      // マイク解決と仮想マイク出力解決がセッション中ずっと壊れたままになる(実地: 起動→即開始)
      if (deviceRetry.current < 10) {
        deviceRetry.current += 1
        setTimeout(() => void refreshDevices(), 1000)
      }
    }
  }, [])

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
      .finally(() => void refreshDevices())
    refreshHistory()
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refreshDevices)
  }, [refreshDevices, refreshHistory])

  /** 設定の差分保存(mainがマージ)。全設定のread-modify-write往復と連打レースを避ける */
  const persistSetting = useCallback((patch: SettingsPatch) => {
    void window.cockpit?.saveSettings(patch).then((saved) => {
      if (saved) settingsRef.current = saved
    })
  }, [])

  // 自分のマイク管理(S7-4改3/S17-3)。live音声通訳はnative VoiceAgentが直接取込し、
  // live中のme書き言葉はS-Tが担う。renderer取込はlive中も将来用途のため開くが本タスクでは消費しない。
  // translating/speaking中はgetUserMedia自体を閉じてAI音声へのダッキングを防ぐ。
  // 通訳モード区間は既定入力が仮想マイクへ一時切替されるため、常に実マイクへ固定する(S4-3)
  const listening = !!status?.listening
  useEffect(() => {
    // S7-18: Listen停止で死亡判定をリセット(次セッションは既定解決からやり直す)
    if (!listening) deadMicLabels.current.clear()
  }, [listening])
  const lastResolvedMic = useRef<string | null>(null)
  useEffect(() => {
    const active = myMicCaptureActive(listening, speakState.phase)
    // S7-7: 通訳モード中は切替前の実マイク、通常時はシステム既定入力と同一機へ固定解決。
    // S7-18: 死んだデバイス(デジタル無音が継続)は除外して次の実マイクへ
    const resolved = resolveMicDeviceId(
      inputs,
      'default',
      status?.realMicLabel ?? status?.systemMicLabel ?? null,
      status?.e2eMicLabel ?? null, // V9: E2E時のみのループバック検証用上書き
      [...deadMicLabels.current]
    )
    // S7-14: 掴んでいるデバイスが消えた(BT切断等)死にストリームは破棄して再解決へ。
    // 放置するとミックス/STTが無音のまま固着する(実地: Shokz OFF→内蔵マイクへ移らない)
    if (
      micCapture.current &&
      micCapture.current.stream.getAudioTracks().every((t) => t.readyState === 'ended')
    ) {
      micGeneration.current += 1
      micCapture.current.stop()
      micCapture.current = null
    }
    // S7-19(v2): EpiAgentのAudioQueue直結と揃え、全フェーズで完全raw取込に固定する。
    // EC/NS/AGCを一切使わず、フェーズ遷移による音声処理の切替・再オープンも発生させない。
    // 旧「全OFFで幻覚翻訳」の知見は16k→24kアップサンプル時代のもので、48k直送の実測により撤回。
    // S7-19(v2): 製品動作は完全raw取込。T80-①の実測A/B時のみstatus経由で上書きする
    const ec = status?.captureVoiceProcessing ?? false
    const wantConstraints = {
      echoCancellation: ec,
      noiseSuppression: ec,
      autoGainControl: ec
    }
    const wantKey = `ec:${wantConstraints.echoCancellation}/ns:${wantConstraints.noiseSuppression}/agc:${wantConstraints.autoGainControl}`
    if (active && micCapture.current && micCapture.current.processingKey !== wantKey) {
      micGeneration.current += 1
      micCapture.current.stop()
      micCapture.current = null
    }
    // S7-7(v2): 解決先が変わったらキャプチャを張り替える(E2E上書きの遅延到着=V9ブートレース、
    // システム既定入力の切替、S7-18の死亡除外)。従来はトラックended時しか張り替えず、
    // 起動直後のlisten-startで実マイクに張られたキャプチャが解決変更後も残り続けた
    if (
      active &&
      micCapture.current &&
      resolved !== null &&
      lastResolvedMic.current !== resolved
    ) {
      micGeneration.current += 1
      micCapture.current.stop()
      micCapture.current = null
    }
    if (active && !micCapture.current && !micStarting.current) {
      micStarting.current = true
      const generation = micGeneration.current
      lastResolvedMic.current = resolved
      console.log(
        `[mic] resolve: e2e=${status?.e2eMicLabel ?? '-'} sys=${status?.systemMicLabel ?? '-'} -> ${
          inputs.find((d) => d.deviceId === resolved)?.label ?? resolved
        } (inputs=${inputs.map((d) => d.label).join('|')})`
      )
      const resolvedLabel = inputs.find((d) => d.deviceId === resolved)?.label ?? null
      deadMicDetector.current.reset()
      void startCapture(
        resolved,
        (f) => {
          window.cockpit?.sendMicAudio(f)
          // S7-18: BT(HFP)マイクの会議アプリ占有等でデジタル無音が続くデバイスを検知し、
          // 警告して人に確認させるのではなく自動で別の実マイクへフェイルオーバーする。
          // E2E上書き(V9: 仮想マイクループバック)中は無効(再生前の無音は正当=誤判定してしまう)
          const pcm = new Int16Array(f)
          if (
            !status?.e2eMicLabel &&
            deadMicDetector.current.observe(rmsInt16(pcm), (pcm.length / 16000) * 1000) &&
            resolvedLabel &&
            !deadMicLabels.current.has(resolvedLabel)
          ) {
            deadMicLabels.current.add(resolvedLabel)
            console.warn(`[mic] S7-18: ${resolvedLabel} がデジタル無音のため除外し、別のマイクへ自動切替します`)
            micGeneration.current += 1
            micCapture.current?.stop()
            micCapture.current = null
            setMicEpoch((e) => e + 1)
          }
        },
        {
          voiceProcessing: false,
          constraints: wantConstraints // S7-19(v2): EpiAgent同等の完全raw
        }
      )
        .then((h) => {
          // 解決前にphaseがtranslating/speakingへ進んでいたら即閉じる。
          // 放置するとS7-4違反(getUserMedia開きっぱなし)でAI音声がダッキングされる
          if (generation !== micGeneration.current) h.stop()
          else {
            micCapture.current = h
            // S25: 設定の音声デバイス表示用に「いま実際に使っているマイク」を公開する
            setActiveMicLabel(resolvedLabel)
            // S7-14: デバイス消失は即座にエフェクト再実行で拾う(devicechange未発火環境の保険)
            h.stream.getAudioTracks().forEach((t) =>
              t.addEventListener('ended', () => setMicEpoch((e) => e + 1), { once: true })
            )
            // S7-7(v2): キャプチャ確立中にデバイス列挙やstatus(E2E上書き等)が更新されていた
            // 場合に備え、確立直後に一度だけ再調停する。in-flight中の更新はeffect再実行が
            // 素通りし、空のデバイス一覧で既定マイクに固着するブートレースがあった(V9で実証)
            setMicEpoch((e) => e + 1)
          }
        })
        // S7-13/S7-16: キャプチャ起動失敗は無言で握りつぶさず、2秒後に再試行する
        // (起動直後の一時的な失敗がセッション全体の無音として固着する実地バグの対策)
        .catch((err) => {
          console.error('[mic] startCapture failed:', err)
          setTimeout(() => setMicEpoch((e) => e + 1), 2000)
        })
        .finally(() => {
          micStarting.current = false
        })
    } else if (!active) {
      micGeneration.current += 1 // 起動途中(in-flight)のstartCaptureを無効化する
      if (micCapture.current) {
        micCapture.current.stop()
        micCapture.current = null
      }
      setActiveMicLabel(null)
    }
    if (speakState.phase === 'idle') stopTts()
  }, [
    speakState.phase,
    inputs,
    listening,
    micEpoch,
    status?.realMicLabel,
    status?.systemMicLabel,
    status?.e2eMicLabel
  ])

  // S9-6拡張: JIDO_DEBUG時のみ、仮想マイク入力(=相手が実際に聞く最終ミックス)を並行キャプチャして
  // mainへ送りWAV保存する。製品動作(debugAudioCapture未設定)では一切動かない
  const debugVmicCapture = useRef<CaptureHandle | null>(null)
  const debugVmicGeneration = useRef(0)
  // S30-14: 再生先(playTtsのfindVirtualMic)と**同じ優先順**で解決する。
  // 旧実装は列挙順の最初の仮想マイクを掴んでおり、仮想マイクが2つ入った端末で
  // 再生先と録音先が食い違い「相手が聞く音」の録音が無音のままになっていた
  const debugVmicDeviceId = (() => {
    const candidates = inputs.filter((d) => d.isVirtualMic && d.deviceId !== 'default')
    const name = resolveVirtualMicName(
      candidates.map((d) => d.label),
      virtualMicCandidates()
    )
    return candidates.find((d) => d.label.toLowerCase() === name?.toLowerCase())?.deviceId
  })()
  useEffect(() => {
    const wanted = !!status?.debugAudioCapture
    // S9-6拡張v3: 注入信号タップ(dbg-tx-ai)は仮想マイク列挙に依存しないため先に切り替える
    setDebugTxCapture(wanted)
    if (!wanted || !debugVmicDeviceId) {
      debugVmicGeneration.current += 1
      debugVmicCapture.current?.stop()
      debugVmicCapture.current = null
      return
    }
    if (debugVmicCapture.current) return
    // in-flight世代ガード: effect再実行(デバイス列挙更新)との競合で並行キャプチャが
    // 積み上がると、同一音声がフレーム単位でインターリーブ録音される(実地: 4本併走=4倍尺)
    const generation = ++debugVmicGeneration.current
    void startCapture(debugVmicDeviceId, (f) => window.cockpit?.sendDebugVmicAudio?.(f), {
      voiceProcessing: false // ループバックは無加工で観測する
    })
      .then((h) => {
        if (generation !== debugVmicGeneration.current || debugVmicCapture.current) h.stop()
        else debugVmicCapture.current = h
      })
      .catch((err) => console.warn('[debug] 仮想マイクミックス録音の開始に失敗:', err))
    return () => {
      debugVmicGeneration.current += 1
      debugVmicCapture.current?.stop()
      debugVmicCapture.current = null
    }
  }, [status?.debugAudioCapture, debugVmicDeviceId])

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
  const virtualMicLabel =
    inputs.find((d) => d.isVirtualMic && d.deviceId !== 'default')?.label ?? null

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
            activeMicLabel,
            systemMicLabel: status?.systemMicLabel ?? null,
            virtualMicLabel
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
      {showGuide && (
        <SetupGuideModal status={status} devices={inputs} onClose={() => setShowGuide(false)} />
      )}
    </div>
  )
}
