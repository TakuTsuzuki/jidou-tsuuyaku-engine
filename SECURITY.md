---
id: engine/security-policy
type: runbook
status: active
tags: [security]
updated: 2026-08-25
---

# セキュリティポリシー

> **役割**: 自動通訳くんengineの脆弱性報告経路、対象範囲、support状態を定める。
> **更新条件**: 報告経路、対象範囲、または公開release状態が変わるとき。

## 脆弱性の報告

唯一の報告経路は、GitHub の Security タブにある Private vulnerability reporting の
「Report a vulnerability」です。脆弱性の内容を公開 Issue、Discussion、Pull Requestへ
投稿しないでください。

報告画面が表示されない場合も、脆弱性を公開せず、repository ownerがprivate reportingを
利用可能にするまで待ってください。

## 対象範囲とsupport状態

対象は、このrepositoryのengine source、build・verification script、および配布物です。
engineはGA前の未リリース状態であり、現時点でsupport対象の公開versionはありません。

個人開発のため、初回応答時間や解決時間は保証しません。

Copyright (c) 2026 Taku Tsuzuki. All rights reserved.
