# portraits — クソコラ用の肖像(パブリックドメインのみ)

ここに `<key>.jpg|png` を置くと、onedari catalog(`src/catalog/patterns/ja.ts`)で `visual: { kind: 'quote', portrait: '<key>' }` を持つ文言で実写が使われ、
`src/renderer/src/onedari/Visuals.tsx` が目の位置に水色の涙と下がった眉をペイント風に描き込む(クソコラ処理)。無い間は額縁カメオ。

規則: 没後70年超の人物のパブリックドメイン画像(Wikimedia Commons の PD 表示があるもの)だけ。
`manifest.json` に key / 出典URL / ライセンス / 目の座標(0〜1) を必ず書く。取得はownerの承認後に行う。
