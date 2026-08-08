# T62 検証ノート

2026-08-08 Codex実行。

## 自動検証結果

- `npm test`: 45 files / 374 tests passed
- `npm run typecheck`: passed
- `npm run build`: passed(main/preload/renderer)
- `npx tsx scripts/e2e/run.ts`: 実行環境のサンドボック制約で実行不能
  - tsxが作る`/var/folders/.../T/tsx-501/*.pipe`への`listen`が`EPERM`
  - IPC serverを使わない`node --import tsx scripts/e2e/run.ts`でも確認したが、
    Electron/Vite起動時の`listen ::1:5173`が`EPERM`
  - モデル存在確認、en/ja/zh fixture準備、main/preloadビルドまでは成功
- `npx tsx scripts/e2e/consecutive.ts`: 同じtsx IPC pipeの`listen EPERM`で実行不能

## PMへの実機検証委譲

サンドボック外で、他のElectron開発プロセスと8299を終了してから次を実行する。

```bash
npx tsx scripts/e2e/run.ts
npx tsx scripts/e2e/consecutive.ts
```

`run.ts`は`JIDO_E2E_FEED_DEVICE="BlackHole 16ch"`をdev起動envへ自動付与する。
V8(V12方式)は`audio-play`でja WAVをBH16へ再生し、VoiceAgent取込流量、
`rtAudioBytes`、S-T由来のme final、idle復帰を判定する。
