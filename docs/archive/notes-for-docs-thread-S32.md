---
id: engine/archive/s32-doc-thread-notes
type: handover
status: superseded
tags: [stt]
updated: 2026-08-18
superseded_by: ../REQUIREMENTS.md
---

# 文書スレッドへの引き継ぎ: S32(クラウドSTT主経路)+T71(S33)による要求・索引の改訂依頼

> **役割**: S32/S33文書改訂へ渡した入力を履歴として保存する。
> **更新条件**: 更新しない。現行要求は [REQUIREMENTS](../REQUIREMENTS.md)、現行構成は
> [ARCHITECTURE](../ARCHITECTURE.md) を参照する。
> 実装・SPECS・PRINCIPLES(CORE-1表/CORE-4)・
> ANTIPATTERNS(AP-20)は実装側で更新済み。ここに挙げるのは**あちらが正**とされている
> REQUIREMENTS と AGENTS.md(索引)の残りだけ。

## 決定(2026-08-14、ユーザー)

実声A/Bベンチ(213秒・日英切替込み・4エンジン)の結果を受けて:

1. クラウドモードのSTTは **OpenAI Realtime transcription を主経路**にする(品質最優先)。
   既定モデル `gpt-4o-mini-transcribe`(`config.openaiStt`)
2. **縮退・ローカルは whisper.cpp**。Apple SpeechAnalyzer(stt-apple)は**実装ごと撤去**
   (translate-apple / tts-apple / llm-apple は残る)
3. サービス上 **クラウド=正式版、ローカル=ベータ/フォールバック**。
   起動時はクラウド前提。**オンライン+APIキー有=クラウド活性**、非活性時は
   「クラウドなし」表示+whisper縮退+同時通訳不可(既存S30-6)

判断材料(実測): フィクスチャCERは whisper/OpenAI=0.0%・Apple=1.8%で最下位。
実声213秒では OpenAI 2モデルがほぼ完璧、whisperは反復幻覚1件、Appleは日英切替で崩壊。
ベンチ=`scripts/experiments/stt-bench-cloud.ts`(コミット済み)/実声レポートはPMセッションの
scratchpad(要約はHANDOVER §0.5)。

## 改訂が必要な箇所

### REQUIREMENTS.md(唯一の正)

- **R25(新設案)**: 「処理はクラウド(API)を正とし、ローカル(macOS内蔵AI+whisper)は
  ベータ/縮退として提供する。クラウド活性(ネットワーク到達+APIキー)はアプリが自動判定し、
  非活性時は明示表示の上で縮退する。STTのクラウド主経路は OpenAI、縮退は whisper.cpp」
  — 前提(CORE-0b)として実測ベンチ結果を書き添えること
- 「STTは常にオンデバイス」を前提にした既存記述(R系・受け入れ検証)の洗い出しと改訂。
  E2Eは `JIDO_STT_ENGINE=localWhisper` 強制で従来どおりオフライン緑(scripts/e2e/run.ts)

### AGENTS.md(=CLAUDE.md、索引)

- 冒頭: 「**STTは両モード共通で常にオンデバイス**」→ 偽になった。
  「STTはクラウド主(OpenAI)+whisper縮退。翻訳/TTS/LLMのローカル実装はApple内蔵AI」の趣旨へ
- リポジトリ地図: `pipeline/stt/` の説明に `appleSpeech` が残っている →
  `openaiSpeech(クラウド)+serverPool(ch別whisper)+scheduler+streamingSession` へ
- 冒頭の「処理モード」説明: ローカル=ベータ/フォールバックの位置づけを反映

### AGENTS.md リポジトリ地図(T71=S33完了分。2026-08-15追記)

- `src/renderer/` の「+ audio/(capture・speakStream・診断)」→ **audio/ は消滅**
  (S33-4a/4b。rendererは表示と入力のみ=AP-22)
- `src/main/` に追記が必要: `helperProcesses.ts`(外部プロセス・デバイス操作の単一マネージャ、
  S33-2/3)/ `audio/micFeed.ts`+`micSession.ts`(ネイティブ取込、S33-4a)/
  `audio/pcmPlayer.ts`+`speak/playback.ts`(ネイティブ再生、S33-4b)/
  `cloudHealth.ts`(S32-2)
- 「この環境の罠」への追記候補: audio-feed / audio-play は**mtime自動リビルド対象外**。
  Swift変更後は手動 `swiftc -O scripts/<name>.swift -o vendor/bin/<name>` が必要
  (S33-4a/4bの受け入れで2回とも踏んだ)

### ARCHITECTURE.md(任意)

- モデル選定根拠に S32 ベンチ結果を追記。OpenAI公式は新モデル(`gpt-live-transcribe` /
  `gpt-transcribe`)も案内しており、将来の乗換候補としてメモ(現行4o系は実API動作確認済み)

## 実装側で更新済み(重複作業をしないこと)

- SPECS: S32-1〜S32-4 新設、S27のSTT行は retired(docs/archive/SPECS-retired.md)
- PRINCIPLES: CORE-1 モード×レーン表(STT3行+WSレーン分離の注記)、CORE-4 適用箇所、
  プロセス棚卸し表(9→8)
- ANTIPATTERNS: AP-20 をクラスごと解消として更新(教訓は残置)
- HANDOVER: §0.5 に決定と受け入れ状況、§4/§5 の該当行
