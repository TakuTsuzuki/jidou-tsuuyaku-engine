# 文書地図

> **役割**: どの情報がどの文書のものかを決める唯一の表。迷ったらここを見る。
> **更新条件**: 文書を追加・廃止・役割変更したとき。

## 単一情報源のオーナー

**1つの事実には1つのオーナー文書がある。** 他所は要約1行+リンクまで。全文コピーは禁止。
唯一の例外は [AGENTS.md](../AGENTS.md)(= CLAUDE.md)で、毎ターン自動で読まれるため
要約の重複を許す。

| 情報 | オーナー | 他所での扱い |
|---|---|---|
| 要求(何を作るか) | [REQUIREMENTS.md](REQUIREMENTS.md) | R番号で参照 |
| 絶対に守る規則 | [PRINCIPLES.md](PRINCIPLES.md) | CORE番号で参照。AGENTS.md のみ1行要約可 |
| **モード×レーン表** | [PRINCIPLES.md#core-1](PRINCIPLES.md#core-1) | **コピー禁止。必ずリンク** |
| 事故・撤廃した試行 | [ANTIPATTERNS.md](ANTIPATTERNS.md) | AP番号で参照 |
| 現行の振る舞い | [SPECS.md](SPECS.md) | S番号で参照。コード・テストからも参照 |
| レイテンシ予算・モデル選定 | [ARCHITECTURE.md](ARCHITECTURE.md) | — |
| UIの構成と操作設計 | [DESIGN-UI-COCKPIT-V2.md](DESIGN-UI-COCKPIT-V2.md) | 実装済み分は SPECS が正 |
| 話者分離の設計 | [DIARIZATION.md](DIARIZATION.md) | 実装済み分は SPECS S10 が正 |
| 商用化・配布の方針 | [COMMERCIAL-BRIEF.md](COMMERCIAL-BRIEF.md) | — |
| いま何をやっているか | [TASKS.md](TASKS.md) | 完了分は git 履歴 |

## 現役の文書

| 文書 | 規模 | 役割 |
|---|---|---|
| [../AGENTS.md](../AGENTS.md) | 小 | **索引**。毎ターン自動で読まれる。規則1行+トリガー+リンクのみ |
| [PRINCIPLES.md](PRINCIPLES.md) | 中 | 不変条件 CORE-0〜CORE-5 の完全形。モード×レーン表 |
| [ANTIPATTERNS.md](ANTIPATTERNS.md) | 中 | 症状から引く事故ログ AP-01〜。撤廃した試行の理由 |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 中 | 要求 R1〜R24 + 受け入れ検証 V1〜V11。**唯一の正** |
| [SPECS.md](SPECS.md) | 大 | 現行仕様⇔テスト対応表。仕様IDはコード・テストから参照される |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 中 | レイテンシ予算・モデル選定・音声トポロジ |
| [DESIGN-UI-COCKPIT-V2.md](DESIGN-UI-COCKPIT-V2.md) | 大 | コクピットUIの構成・操作アクセス経路・未実装フェーズ |
| [DIARIZATION.md](DIARIZATION.md) | 中 | 話者分離の方式比較と設計(実装は S10、調整継続中) |
| [COMMERCIAL-BRIEF.md](COMMERCIAL-BRIEF.md) | 中 | 商用化方針・配布形態・ライセンス |
| [TASKS.md](TASKS.md) | 小 | オープンタスクのみ。完了サイクルは要約1行 |

## 読む順(実装者向け)

1. [PRINCIPLES.md](PRINCIPLES.md) — 該当する CORE だけ。**実装前に必ず**
2. 指示書に書かれた [SPECS.md](SPECS.md) の該当章だけ
3. 詰まったら [ANTIPATTERNS.md](ANTIPATTERNS.md) の症状インデックス

**全部読む必要はない。** 各文書は冒頭3行に「役割 / 更新条件 / 読み方」を持つので、
自分に関係するかを最初に判断できる。

## 仕様IDの規約

- **S番号は永久に変えない。** コード・テスト 144 ファイルから 139 種類が参照している
- 章の並べ替えは自由。**IDと章の対応は固定しない**(ID は歴史的な採番、章はレーン別)
- 廃止した仕様は SPECS から削除し、[archive/SPECS-retired.md](archive/SPECS-retired.md) へ
  ID と1行の理由だけ残す。全文は git 履歴にある
- 番号の再利用は禁止(過去に ID 衝突による改番が2回発生している)

## アーカイブ

`docs/archive/` は**役割を終えた文書**。現行の振る舞いの根拠にしない。
実装が生きている内容は PRINCIPLES / SPECS / ANTIPATTERNS へ吸収済み。

| 文書 | 役割終了の理由 |
|---|---|
| [archive/DESIGN-AUDIO-ENGINE-V4.md](archive/DESIGN-AUDIO-ENGINE-V4.md) | W1〜W4 実装完了。原則は [CORE-2](PRINCIPLES.md#core-2) へ |
| [archive/DESIGN-THREE-AGENTS-V9.md](archive/DESIGN-THREE-AGENTS-V9.md) | S17 として実装完了 |
| [archive/DESIGN-SENDSIDE-V8.md](archive/DESIGN-SENDSIDE-V8.md) | 送信側 EpiAgent 準拠。S17 に吸収 |
| [archive/DESIGN-LOG-ARBITER-S19.md](archive/DESIGN-LOG-ARBITER-S19.md) | S19 として実装完了 |
| [archive/DESIGN-LOCAL-STACK.md](archive/DESIGN-LOCAL-STACK.md) | Qwen/Kokoro 前提。S30 で全面撤廃(理由は [ANTIPATTERNS](ANTIPATTERNS.md#撤廃した試行なぜやめたか)) |
| [archive/SPECS-retired.md](archive/SPECS-retired.md) | 廃止された仕様IDの一覧 |
| `archive/codex/` | 完了済みの実装指示書 |
| `archive/reviews/` | 過去のレビュー記録 |

## 追跡外のファイル

`docs/IP-*` と `docs/fto-triage-*` は知財関連の作業成果物で、`.gitignore` によりコミット対象外。
リポジトリの設計文書ではない。

## 新しい文書を作る前に

**まず既存のオーナー文書に足せないかを検討する。** 文書が増えるほど、どこに書いたか・
どこを読むべきかが分からなくなる(これが 2026-08-11 のドキュメント再設計の動機)。

新規作成が正当なのは次の場合だけ:
- 単一の設計判断に長い論証が必要で、SPECS の1行に収まらない(→ 実装完了後に archive へ)
- 既存文書のオーナー範囲がどれにも当てはまらない新しい情報種別
