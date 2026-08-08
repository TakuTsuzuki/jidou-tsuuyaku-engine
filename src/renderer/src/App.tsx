import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppStatus,
  Lang,
  ListenLang,
  LiveMinutes,
  MinutesExportResult,
  SafeSettings,
  SettingsPatch,
  SpeakState,
  Suggestion,
  TranscriptSegment,
  TranslationUpdate
} from '@shared/types'
import { IPC } from '@shared/ipc'
import { TranscriptPane } from './components/TranscriptPane'
import { LiveMinutesPane } from './components/LiveMinutesPane'
import { CopilotPane } from './components/CopilotPane'
import { SpeakBar } from './components/SpeakBar'
import { HeaderBar } from './components/HeaderBar'
import { SettingsModal } from './components/SettingsModal'
import { SetupGuideModal } from './components/SetupGuideModal'
import { listAudioInputs, startCapture, type AudioInputInfo, type CaptureHandle } from './audio/capture'
import { playTts, stopTts } from './audio/playback'
import {
  attachMicMix,
  setMixGains,
  detachMicMix,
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
  SilentInputDetector,
  SPEAK_MIX_ORIGINAL_VOICE_GAIN
} from '@shared/micRouting'
import { rmsInt16 } from '@shared/pcm'
import {
  currentMarkerIndex,
  playedInputBytes,
  type SpeakMarker
} from '@shared/playbackPosition'

/**
 * コクピット(docs/ARCHITECTURE.md §7)
 * ┌─ Header(相手: 言語+音声ソース / 自分: 言語+マイク / 開始・議事録・⚙)─┐
 * ├──────────────────────┬──────────┤
 * │ 発言ログ(原文|訳)     │ Copilot  │
 * │ Live Minutes          │          │
 * ├──────────────────────┴──────────┤
 * │ SpeakBar(録音キー・ドラフト・発話状態)│
 * └─────────────────────────────────┘
 */
export function App(): React.JSX.Element {
  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const [liveMinutes, setLiveMinutes] = useState<LiveMinutes | null>(null)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [speakState, setSpeakState] = useState<SpeakState>({ phase: 'idle' })
  const [draftEn, setDraftEn] = useState('')
  const [inputs, setInputs] = useState<AudioInputInfo[]>([])
  const [meetingLang, setMeetingLang] = useState<ListenLang>('auto')
  const [myLang, setMyLang] = useState<Lang>('ja')
  const [exporting, setExporting] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showGuide, setShowGuide] = useState(false)
  const [virtualMicMissing, setVirtualMicMissing] = useState(false)
  // S15-2/R22-3: 逐次通訳の文マーカーと再生位置ハイライト
  const [speakMarkers, setSpeakMarkers] = useState<SpeakMarker[]>([])
  const [playingMarkerIndex, setPlayingMarkerIndex] = useState(-1)
  const prevSpeakPhase = useRef<SpeakState['phase']>('idle')
  const micCapture = useRef<CaptureHandle | null>(null)
  const [micStream, setMicStream] = useState<MediaStream | null>(null)
  const micStarting = useRef(false)
  const micGeneration = useRef(0)
  // S7-14: マイクデバイス消失(BT切断等)でトラックがendedになったら再解決を促す
  const [micEpoch, setMicEpoch] = useState(0)
  // S7-18: デジタル無音が続いたデバイスは「死んでいる」として除外し自動フェイルオーバー
  const deadMicLabels = useRef<Set<string>>(new Set())
  const deadMicDetector = useRef(new SilentInputDetector(DEAD_INPUT_RMS, DEAD_INPUT_WINDOW_MS))
  const settingsRef = useRef<SafeSettings | null>(null)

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
          if (i < 0) return [...prev, s]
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
      window.cockpit?.on(IPC.M2R.SUGGESTION, (s) => setSuggestion(s as Suggestion)),
      window.cockpit?.on(IPC.M2R.LIVE_MINUTES, (l) => setLiveMinutes(l as LiveMinutes)),
      window.cockpit?.on(IPC.M2R.STATUS, (s) => setStatus(s as AppStatus)),
      window.cockpit?.on(IPC.M2R.SPEAK_STATE, (s) => {
        const st = s as SpeakState
        setSpeakState(st)
        // 新しい発話サイクル(idle復帰・録音開始)への遷移で前回のマーカーを破棄する
        if (
          st.phase !== prevSpeakPhase.current &&
          (st.phase === 'idle' || st.phase === 'recording')
        ) {
          setSpeakMarkers([])
          setPlayingMarkerIndex(-1)
        }
        prevSpeakPhase.current = st.phase
      }),
      window.cockpit?.on(IPC.M2R.SPEAK_AUDIO_MARKER, (m) =>
        setSpeakMarkers((prev) => [...prev, m as SpeakMarker])
      ),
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
      window.cockpit?.on(IPC.M2R.SPEAK_AUDIO_DONE, (d) =>
        endSpeakStream(!!(d as { abort?: boolean } | undefined)?.abort)
      )
    ]
    // S7-15: 購読確立「後」に現在状態をpullで同期する。pushだけだと、購読前に
    // mainがannounceした状態(例: E2Eの先行listen-start)を永久に取り逃がす
    void window.cockpit?.getStatus?.().then((s) => setStatus(s))
    return () => offs.forEach((off) => off?.())
  }, [])

  // S15-1/R22-3: 発話中はworkletの再生位置(250ms)から「いま再生中の文」を解決する
  useEffect(() => {
    if (speakState.phase !== 'speaking' || speakMarkers.length === 0) {
      setPlayingMarkerIndex(-1)
      return
    }
    const timer = setInterval(() => {
      const stats = getWorkletAudioStats()
      setPlayingMarkerIndex(
        currentMarkerIndex(speakMarkers, playedInputBytes(stats.playedSamples, stats.outputRate))
      )
    }, 250)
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
      // マイク解決とBH16出力解決がセッション中ずっと壊れたままになる(実地: 起動→即開始)
      if (deviceRetry.current < 10) {
        deviceRetry.current += 1
        setTimeout(() => void refreshDevices(), 1000)
      }
    }
  }, [])

  useEffect(() => {
    void window.cockpit
      ?.getSettings()
      .then((s) => {
        settingsRef.current = s ?? null
        if (s) {
          setMeetingLang(s.meetingLang)
          setMyLang(s.myLang)
          setMixGains(s.mixOriginalGain, s.mixTranslatedGain)
        }
      })
      .finally(() => void refreshDevices())
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refreshDevices)
  }, [refreshDevices])

  /** 設定の差分保存(mainがマージ)。全設定のread-modify-write往復と連打レースを避ける */
  const persistSetting = useCallback((patch: SettingsPatch) => {
    void window.cockpit?.saveSettings(patch).then((saved) => {
      if (saved) settingsRef.current = saved
    })
  }, [])

  // 自分のマイク管理(S7-4改2)。idleのListen中、recording中、live中だけキャプチャし、
  // translating/speaking中はgetUserMedia自体を閉じてAI音声へのダッキングを防ぐ。
  // 通訳モード区間は既定入力がBH16へ一時切替されるため、常に実マイクへ固定する(S4-3)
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
      setMicStream(null)
    }
    // S7-10(v3): live区間のみVPIO無効。VPIO有効中はmacOSが他の再生音声をダッキングするため、
    // ユーザーが話すたびにBH16上のAI訳音声が沈む(実地 2026-08-08「ブツブツ途切れる」の一因)。
    // v2で撤回された「live中VPIO無効」の退行原因(AGC喪失×固定閾値VAD=書き起こし全滅)は、
    // S1-11の適応VAD+キャプチャ側boostで解消済みのため再適用する。逐次・idleは従来どおり有効
    // (S7-6のエコキャンはスピーカー利用時の回り込み対策。live+スピーカーはR19どおりヘッドホン推奨)
    const wantVp = speakState.phase !== 'live'
    // S7-10(v4): live中はVPIO(=echoCancellation)のみOFFにしてmacOSの再生ダッキングを回避し、
    // ノイズ抑制/AGCはソフトウェア実装を維持する(全OFFは環境ノイズがゲートを超えて
    // APIへ流れ続け幻覚翻訳を誘発した=実地 2026-08-08)
    const wantConstraints = wantVp
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      : { echoCancellation: false, noiseSuppression: true, autoGainControl: true }
    const wantKey = `ec:${wantConstraints.echoCancellation}/ns:${wantConstraints.noiseSuppression}/agc:${wantConstraints.autoGainControl}`
    if (active && micCapture.current && micCapture.current.processingKey !== wantKey) {
      micGeneration.current += 1
      micCapture.current.stop()
      micCapture.current = null
      setMicStream(null)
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
      setMicStream(null)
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
          // E2E上書き(V9: BH16ループバック)中は無効(再生前の無音は正当=誤判定してしまう)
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
            setMicStream(null)
            setMicEpoch((e) => e + 1)
          }
        },
        {
          voiceProcessing: wantVp, // S7-6/S7-10
          constraints: wantConstraints // S7-10(v4)
        }
      )
        .then((h) => {
          // 解決前にphaseがtranslating/speakingへ進んでいたら即閉じる。
          // 放置するとS7-4違反(getUserMedia開きっぱなし)でAI音声がダッキングされる
          if (generation !== micGeneration.current) h.stop()
          else {
            micCapture.current = h
            setMicStream(h.stream) // S7-10: ミックスは同じストリームを共有する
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
        setMicStream(null)
      }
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

  // S9-6拡張: JIDO_DEBUG時のみ、BH16入力(=相手が実際に聞く最終ミックス)を並行キャプチャして
  // mainへ送りWAV保存する。製品動作(debugAudioCapture未設定)では一切動かない
  const debugBh16Capture = useRef<CaptureHandle | null>(null)
  const debugBh16Generation = useRef(0)
  const debugBh16DeviceId = inputs.find((d) => d.isBlackhole && d.deviceId !== 'default')?.deviceId
  useEffect(() => {
    const wanted = !!status?.debugAudioCapture
    // S9-6拡張v3: 注入信号タップ(dbg-tx-ai)はBH16列挙に依存しないため先に切り替える
    setDebugTxCapture(wanted)
    if (!wanted || !debugBh16DeviceId) {
      debugBh16Generation.current += 1
      debugBh16Capture.current?.stop()
      debugBh16Capture.current = null
      return
    }
    if (debugBh16Capture.current) return
    // in-flight世代ガード: effect再実行(デバイス列挙更新)との競合で並行キャプチャが
    // 積み上がると、同一音声がフレーム単位でインターリーブ録音される(実地: 4本併走=4倍尺)
    const generation = ++debugBh16Generation.current
    void startCapture(debugBh16DeviceId, (f) => window.cockpit?.sendDebugBh16Audio?.(f), {
      voiceProcessing: false // ループバックは無加工で観測する
    })
      .then((h) => {
        if (generation !== debugBh16Generation.current || debugBh16Capture.current) h.stop()
        else debugBh16Capture.current = h
      })
      .catch((err) => console.warn('[debug] BH16ミックス録音の開始に失敗:', err))
    return () => {
      debugBh16Generation.current += 1
      debugBh16Capture.current?.stop()
      debugBh16Capture.current = null
    }
  }, [status?.debugAudioCapture, debugBh16DeviceId])

  // S8-7/R19: 同時通訳の通訳モード区間だけ、実マイクの原声をBH16へミックス。
  const micMixActive = speakState.phase === 'live'
  useEffect(() => {
    if (!micMixActive || !micStream) {
      detachMicMix()
      return
    }

    let stale = false
    // S7-10: 新たにgetUserMediaせず、STTキャプチャと同じストリームをミックスへ共有する
    void attachMicMix(
      micStream,
      settingsRef.current?.mixOriginalGain ?? SPEAK_MIX_ORIGINAL_VOICE_GAIN
    ).then(
      ({ attached, routedToMeeting }) => {
        if (!stale && attached) setVirtualMicMissing(!routedToMeeting)
      },
      () => {
        if (!stale) setVirtualMicMissing(true)
      }
    )
    return () => {
      stale = true
      detachMicMix()
    }
  }, [micMixActive, micStream])

  // R15: 会議音声はmainプロセスのシステム出力タップが取得するため、rendererの取込は不要
  const toggleListen = useCallback(async () => {
    if (status?.listening) {
      await window.cockpit?.listenStop()
      return
    }
    await window.cockpit?.listenStart({ meetingLang, myLang })
  }, [status?.listening, meetingLang, myLang])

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
    setSuggestion(null)
    setDraftEn('')
  }, [])

  return (
    <div className="cockpit">
      <HeaderBar
        status={status}
        meetingLang={meetingLang}
        myLang={myLang}
        speakPhase={speakState.phase}
        hasTranscript={segments.some((s) => s.isFinal)}
        exporting={exporting}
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
        onExportMinutes={() => void exportMinutes()}
        onResetThread={() => void resetThread()}
        onOpenSettings={() => setShowSettings(true)}
      />
      <div className="left-col">
        <TranscriptPane segments={segments} meetingLang={meetingLang} myLang={myLang} />
        <LiveMinutesPane live={liveMinutes} />
      </div>
      <CopilotPane suggestion={suggestion} onPick={(en) => setDraftEn(en)} />
      <SpeakBar
        speakState={speakState}
        draftEn={draftEn}
        onDraftChange={setDraftEn}
        routeWarning={virtualMicMissing}
        speakMarkers={speakMarkers}
        playingMarkerIndex={playingMarkerIndex}
      />
      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onSaved={(next) => {
            setMixGains(next.mixOriginalGain, next.mixTranslatedGain)
            settingsRef.current = next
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
