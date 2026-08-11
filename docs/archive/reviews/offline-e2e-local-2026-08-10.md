# オフライン完走証跡(S20-10) 2026-08-10

`npm run test:e2e:local:offline` の生ログ(seatbelt外部遮断)。

```

> jido-tsuyaku-kun@0.1.0 test:e2e:local:offline
> sandbox-exec -f scripts/e2e/offline.sb sh -c 'JIDO_E2E_PROFILE=local JIDO_E2E_OFFLINE=1 tsx scripts/e2e/run.ts'

[preflight] checking local model and Ollama
[preflight] model ✅ /Users/taku/自動通訳くん/engine/.claude/worktrees/vibrant-haibt-4a4ebf/data/models/ggml-large-v3-turbo.bin
[local preflight] llama-server/model ✅ ローカル Qwen3-4B (llama.cpp, Metal)
[local preflight] translation checks are required (SKIP disabled)
[fixtures] ready en/ja/zh under /Users/taku/自動通訳くん/engine/.claude/worktrees/vibrant-haibt-4a4ebf/scripts/e2e/fixtures
[startup] JIDO_E2E=1 JIDO_E2E_FEED_DEVICE="NinjaMic 16ch" JIDO_PROCESSING_MODE=local npm run dev
[startup] debug API ✅ http://127.0.0.1:8299/state
[V1] injecting English meeting PCM
[V2] injecting Japanese mic PCM (Speak idle / Listen active)
[V5] forcing speaking phase, then waiting 25 seconds
[V8/V12] starting live interpreter session with native virtual-mic feed (NinjaMic 16ch)
[V8/V12] playing Japanese fixture to NinjaMic 16ch
[V11] injecting meeting(en) and mic(ja) simultaneously
[V11] injecting meeting(en) during forced speaking phase (S4-2v3)
[V11] R23 non-default pair: meetingLang=zh

=== E2E self-check results ===
[offline] external egress blocked  ✅  api.openai.com was unreachable within the seatbelt sandbox
[local] llmEngine                  ✅  ローカル Qwen3-4B (llama.cpp, Metal)
[local] V1                         ✅  en: The quarterly budget review is scheduled for next Friday.
[local] V1 translation             ✅  ja: 四半期予算審査は来週金曜日に予定されている。
[local] V2                         ✅  me/ja: 来週の金曜日に予算のレビューを行います。
[local] V2 translation             ✅  en: The budget review is scheduled for next Friday.
[local] V5                         ✅  speaking returned to idle and a new final segment was observed
[local] live=simul                 ✅  debugState.liveEngine=simul
[local] V8                         ✅  live, rtAudioBytes=513600, flow(mic=276/gate=276/out=1/worklet=0/underrun=0/rebuf=0), me/ja: 来週の金曜日に予算の
[local] V8 idle復帰                  ✅  live returned to idle
[local] V11 同時発話                   ✅  remote final=true(502ms<=5000ms: true), me final=true
[local] V11 speaking中              ✅  remote final during speaking: The quarterly budget review is scheduled for next Friday.
[local] V11 流量                     ✅  remote(in=501/dropped=0/finals=4), me(in=290/dropped=0/finals=2)
[local] V11 zh(R23)                ✅  zh: 我们下周五进行预算审查
[exit] 0
```
