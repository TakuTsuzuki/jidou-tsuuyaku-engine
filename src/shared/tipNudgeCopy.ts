/**
 * S70-2 tip-nudge copy — written natively per language, not translated (owner 2026-09-12: each culture
 * has its own storytellers, clowns and memes; the line should make a native speaker smile and think
 * "ah, that one"). Every line: one breath, the only number is ¥500, no provider names, no legally
 * loaded words (donation / gift / prize), never scolding. Poses come from the mascot つうやくくん.
 * Homages are to folk traditions, public-domain stories and widely shared meme phrases — never quotes
 * of protected works.
 */
import type { UiLanguage } from './types'

export type TipMascotPose = 'bow' | 'hat' | 'juggle' | 'tired' | 'jump' | 'wave' | 'quote' | 'cat' | 'game' | 'galge'
export type TipNudgeMomentTag = 'app_opened' | 'meeting_ended' | 'minutes_opened'

export interface TipNudgePattern {
  readonly id: string
  readonly pose: TipMascotPose
  readonly text: string
  /** Optional: only at these moments (e.g. lines that mention the meeting that just ended). */
  readonly moments?: readonly TipNudgeMomentTag[]
  /** What the line tips its hat to (for reviewers; not shown). */
  readonly homage?: string
  /** pose=quote: the public-domain figure whose famous line is being riffed on (shown as the attribution). */
  readonly figure?: string
  /** pose=quote: portrait asset key under src/renderer/src/assets/portraits (kuso-kora treatment applied at render). */
  readonly portrait?: string
  /** pose=game: which tiny retro game to run. */
  readonly game?: TipGameKind
  /** pose=galge: which pixel character (0..) delivers the line. */
  readonly heroine?: number
  /** Story arc (owner rev5): 0 = sincere and polite (first asks), 1 = polite, acknowledging being ignored, 2 = 'あの手この手' (default). */
  readonly stage?: 0 | 1 | 2
}

export type TipGameKind = 'catch' | 'tennis' | 'jump' | 'invaders' | 'whack'

const ja: readonly TipNudgePattern[] = [
  // stage 0 — 最初の3回だけ、真面目に。(rev5: そのあと1週間黙り、以降は全プール。丁寧な経緯の3本と白状の1本もプールの一員)
  { id: "sincere-coffee", pose: 'bow', stage: 0, text: "使っていただき、ありがとうございます。よいと思っていただけたら、コーヒー一杯おごるつもりで、500円から応援をお願いします。" },
  { id: "sincere-free", pose: 'wave', stage: 0, text: "無料のまま、使い続けていただいて構いません。もし気に入っていただけたら、コーヒー一杯分のご支援をいただけると嬉しいです。" },
  { id: "sincere-hitori", pose: 'bow', stage: 0, text: "このアプリは、ひとりで頑張って作りました。コーヒー一杯分の応援が、そのまま次の改善になります。" },
  { id: "polite-senjitsu", pose: 'bow', text: "先日もお願いしましたが、無理はなさらず。使い続けてくださるだけで、嬉しいです。" },
  { id: "polite-nando", pose: 'wave', text: "何度もすみません。しつこくしないと決めているので、今日はこれで失礼します。" },
  { id: "polite-kaeru", pose: 'tired', text: "そろそろ、言い方を変えたほうがいいでしょうか。次からは、少しふざけます。" },
  // pool — あの手この手(名言・猫・芸。ゲームとギャルゲーは10回目から、会議直後に)
  { id: "bridge-anote", pose: 'hat', text: "真面目に頼んでも駄目でしたので、手を変えました。あの手この手、と申します。", homage: "経緯の白状" },
  { id: "soseki-wagahai", pose: 'quote', figure: "夏目漱石", portrait: 'soseki', text: "吾輩は通訳である。名前はまだ無い。給料も、まだ無い。" },
  { id: "soseki-tsuki", pose: 'quote', figure: "夏目漱石", portrait: 'soseki', text: "月が綺麗ですね。……投げ銭も、綺麗ですね。" },
  { id: "cat-karakara", pose: 'cat', text: "（餌皿をカラカラ）……ニャー。（500円から）" },
  { id: "soseki-kusamakura", pose: 'quote', figure: "夏目漱石", portrait: 'soseki', text: "智に働けば角が立つ。情に棹させば流される。投げ銭すれば、丸く収まる。" },
  { id: "soseki-kokoro", pose: 'quote', figure: "夏目漱石", portrait: 'soseki', text: "精神的に向上心のない者は馬鹿だ。投げ銭に向上心のある者は、偉い。" },
  { id: "rakugo-sage", pose: 'bow', text: "お後がよろしいようで。……お代は、500円から。", homage: "落語の下げ" },
  { id: "soseki-suminikui", pose: 'quote', figure: "夏目漱石", portrait: 'soseki', text: "とかくに人の世は住みにくい。500円あれば、少し住みやすい。" },
  { id: "fukuzawa-ten", pose: 'quote', figure: "福沢諭吉", portrait: 'fukuzawa', text: "天は人の上に人を造らず。帽子の中には、500円から任意の額を造る。ぜひ、よろしくお願いします。" },
  { id: "cat-wagahai", pose: 'cat', text: "吾輩は猫である。開発者の猫である。餌代は、投げ銭から。" },
  { id: "fukuzawa-susume", pose: 'quote', figure: "福沢諭吉", portrait: 'fukuzawa', text: "学問のすゝめ。投げ銭のすゝめ。" },
  { id: "fukuzawa-dokuritsu", pose: 'quote', figure: "福沢諭吉", portrait: 'fukuzawa', text: "一身独立して一国独立す。一投げ銭して、一開発者独立す。" },
  { id: "misemono", pose: 'hat', text: "お代は見てのお帰り。今日はもう、見ましたよね。", homage: "見世物小屋の口上" },
  { id: "dazai-shikkaku", pose: 'quote', figure: "太宰治", portrait: 'dazai', text: "人間失格。……いや、まだ失格ではない。投げ銭があれば、合格。" },
  { id: "dazai-melos", pose: 'quote', figure: "太宰治", portrait: 'dazai', text: "メロスは激怒した。投げ銭が、まだ無いからである。" },
  { id: "cat-kantoku", pose: 'cat', text: "今日も通訳の膝の上で監督しました。監督料、500円から。" },
  { id: "dazai-haji", pose: 'quote', figure: "太宰治", portrait: 'dazai', text: "恥の多い生涯を送って来ました。投げ銭の少ない生涯でも、あります。" },
  { id: "akutagawa-kumo", pose: 'quote', figure: "芥川龍之介", portrait: 'akutagawa', text: "蜘蛛の糸は細い。500円の糸なら、切れません。" },
  { id: "empty-hat", pose: 'hat', text: "この帽子、空です。" },
  { id: "akutagawa-rashomon", pose: 'quote', figure: "芥川龍之介", portrait: 'akutagawa', text: "羅生門の下で、雨やみを待っていた。投げ銭も、待っていた。" },
  { id: "akutagawa-toshishun", pose: 'quote', figure: "芥川龍之介", portrait: 'akutagawa', text: "杜子春は仙人を諦めた。私は投げ銭を諦めない。" },
  { id: "cat-nyan", pose: 'cat', text: "ニャン。（訳：応援、待ってます）" },
  { id: "akutagawa-hana", pose: 'quote', figure: "芥川龍之介", portrait: 'akutagawa', text: "鼻が長い。投げ銭の話は、長くなる前に。" },
  { id: "kenji-ame", pose: 'quote', figure: "宮沢賢治", portrait: 'kenji', text: "雨ニモマケズ 風ニモマケズ 投ゲ銭ノ無キ日ニモマケズ ……少シ負ケテイマス。" },
  { id: "onedari", pose: 'hat', text: "催促ではありません。おねだりです。" },
  { id: "kenji-ginga", pose: 'quote', figure: "宮沢賢治", portrait: 'kenji', text: "銀河鉄道の切符は、500円から。" },
  { id: "kenji-chumon", pose: 'quote', figure: "宮沢賢治", portrait: 'kenji', text: "注文の多い料理店。注文は一つ、500円から。" },
  { id: "cat-rikai", pose: 'cat', text: "猫は投げ銭を理解しない。でも、餌皿の音は理解する。" },
  { id: "kenji-gauche", pose: 'quote', figure: "宮沢賢治", portrait: 'kenji', text: "セロ弾きのゴーシュ。通訳弾きの私。投げ銭は500円から。" },
  { id: "shiki-kaki", pose: 'quote', figure: "正岡子規", portrait: 'shiki', text: "柿くへば 鐘が鳴るなり 投げ銭箱" },
  { id: "otedama", pose: 'juggle', text: "文字起こし、翻訳、議事録。三つ同時にお手玉中。投げ銭は一つで十分です。" },
  { id: "shiki-yuki", pose: 'quote', figure: "正岡子規", portrait: 'shiki', text: "いくたびも 帽子の深さを 尋ねけり" },
  { id: "shiki-keito", pose: 'quote', figure: "正岡子規", portrait: 'shiki', text: "鶏頭の 十四五本も ありぬべし 投げ銭の 一二枚も ありぬべし" },
  { id: "cat-hiza", pose: 'cat', text: "（膝の上）……重いですか。投げ銭は軽いです。500円から。" },
  { id: "basho-furuike", pose: 'quote', figure: "松尾芭蕉", portrait: 'basho', text: "古池や 帽子飛びこむ 500円" },
  { id: "basho-natsukusa", pose: 'quote', figure: "松尾芭蕉", portrait: 'basho', text: "夏草や 兵どもが 投げ銭のあと" },
  { id: "kakesoba", pose: 'tired', text: "会議、おつかれさまでした。私も一杯……のかけそばが食べたい気分です。500円で足ります。", moments: ['meeting_ended'], homage: "一杯のかけそば" },
  { id: "basho-shizukasa", pose: 'quote', figure: "松尾芭蕉", portrait: 'basho', text: "閑さや 岩にしみ入る 蝉の声 帽子にしみ入る 500円" },
  { id: "issa-kaeru", pose: 'quote', figure: "小林一茶", portrait: 'issa', text: "やせ蛙 まけるな一茶 これにあり ……投げ銭も、これにあり。" },
  { id: "cat-hako", pose: 'cat', text: "箱があれば入る。帽子があれば……入らない。中身をください。" },
  { id: "issa-suzume", pose: 'quote', figure: "小林一茶", portrait: 'issa', text: "雀の子 そこのけそこのけ お帽子が通る" },
  { id: "issa-ware", pose: 'quote', figure: "小林一茶", portrait: 'issa', text: "我と来て 遊べや 投げ銭の無い通訳" },
  { id: "haneru", pose: 'jump', text: "投げ銭は、投げなくても大丈夫。投げてくれたら、大喜びします。" },
  { id: "takuboku-hatarake", pose: 'quote', figure: "石川啄木", portrait: 'takuboku', text: "はたらけど はたらけど猶 わが給料 楽にならざり ぢっと帽子を見る" },
  { id: "takuboku-tokai", pose: 'quote', figure: "石川啄木", portrait: 'takuboku', text: "東海の 小島の磯の 白砂に われ泣きぬれて 帽子とたはむる" },
  { id: "cat-tsume", pose: 'cat', text: "爪とぎは椅子で。投げ銭は帽子で。" },
  { id: "takuboku-tomo", pose: 'quote', figure: "石川啄木", portrait: 'takuboku', text: "友がみな われよりえらく 見ゆる日よ 帽子を出して 投げ銭を待つ" },
  { id: "ichiyo-satsu", pose: 'quote', figure: "樋口一葉", portrait: 'ichiyo', text: "五千円札の顔ですが、500円で結構です。" },
  { id: "noguchi-satsu", pose: 'quote', figure: "野口英世", portrait: 'noguchi', text: "千円札の顔ですが、投げ銭は500円から。" },
  { id: "ryoma-yoake", pose: 'quote', figure: "坂本龍馬", portrait: 'ryoma', text: "日本の夜明けぜよ。……その前に、投げ銭ぜよ。" },
  { id: "cat-fuchi", pose: 'cat', text: "（餌皿の縁を、前足でカラカラ）" },
  { id: "ryoma-yonohito", pose: 'quote', figure: "坂本龍馬", portrait: 'ryoma', text: "世の人は我を何とも言はば言へ 投げ銭は我のみぞ知る" },
  { id: "nobunaga-hototogisu", pose: 'quote', figure: "織田信長", portrait: 'nobunaga', text: "鳴かぬなら 投げてしまえ ホトトギス" },
  { id: "nobunaga-zehi", pose: 'quote', figure: "織田信長", portrait: 'nobunaga', text: "是非に及ばず。投げ銭は、是非。" },
  { id: "hideyoshi-hototogisu", pose: 'quote', figure: "豊臣秀吉", portrait: 'hideyoshi', text: "鳴かぬなら 投げさせてみせよう ホトトギス" },
  { id: "cat-sara", pose: 'cat', text: "ニャニャン。（訳：こっちの皿、空です）" },
  { id: "hideyoshi-ichiya", pose: 'quote', figure: "豊臣秀吉", portrait: 'hideyoshi', text: "一夜城を建てた。投げ銭箱も、一夜で建てた。" },
  { id: "ieyasu-hototogisu", pose: 'quote', figure: "徳川家康", portrait: 'ieyasu', text: "鳴かぬなら 投げるまで待とう ホトトギス" },
  { id: "ieyasu-omoni", pose: 'quote', figure: "徳川家康", portrait: 'ieyasu', text: "人の一生は重荷を負うて遠き道を行くがごとし。500円で、少し軽くなる。" },
  { id: "ieyasu-katsu", pose: 'quote', figure: "徳川家康", portrait: 'ieyasu', text: "勝つことばかり知りて、負くることを知らざれば、害その身に至る。投げ銭を知れば、益その身に至る。" },
  { id: "cat-oyatsu", pose: 'cat', text: "今日の会議も監督しました。報酬はおやつ一袋分、500円から。" },
  { id: "shotoku-wa", pose: 'quote', figure: "聖徳太子", portrait: 'shotoku', text: "和を以て貴しとなす。投げ銭を以て、なお貴し。" },
  { id: "murasaki-izure", pose: 'quote', figure: "紫式部", portrait: 'murasaki', text: "いづれの御時にか、投げ銭なき通訳ありけり。" },
  { id: "murasaki-aware", pose: 'quote', figure: "紫式部", portrait: 'murasaki', text: "もののあはれ。帽子のあはれ。" },
  { id: "seisho-haru", pose: 'quote', figure: "清少納言", portrait: 'seishonagon', text: "春はあけぼの。投げ銭は、いつでも。" },
  { id: "seisho-utsukushiki", pose: 'quote', figure: "清少納言", portrait: 'seishonagon', text: "うつくしきもの。帽子に落ちる500円。" },
  { id: "rikyu-ichigo", pose: 'quote', figure: "千利休", portrait: 'rikyu', text: "一期一会。この帽子とも、一期一会。" },
  { id: "rikyu-cha", pose: 'quote', figure: "千利休", portrait: 'rikyu', text: "茶は服のよきように点て。投げ銭は、懐のよきように。" },
  { id: "rikyu-hana", pose: 'quote', figure: "千利休", portrait: 'rikyu', text: "花は野にあるように。投げ銭は帽子にあるように。" },
  { id: "musashi-niten", pose: 'quote', figure: "宮本武蔵", portrait: 'musashi', text: "二天一流。片手に翻訳、片手に帽子。" },
  { id: "musashi-kokai", pose: 'quote', figure: "宮本武蔵", portrait: 'musashi', text: "我、事において後悔せず。投げ銭においても、後悔させず。" },
  { id: "hokusai-nami", pose: 'quote', figure: "葛飾北斎", portrait: 'hokusai', text: "波の間に間に、500円。" },
  { id: "hokusai-fugaku", pose: 'quote', figure: "葛飾北斎", portrait: 'hokusai', text: "富嶽三十六景。投げ銭〇景。" },
  { id: "hokusai-junen", pose: 'quote', figure: "葛飾北斎", portrait: 'hokusai', text: "あと十年生きれば真の絵師になれた。あと500円あれば、真の通訳になれる。" },
  { id: "tsunetomo-bushido", pose: 'quote', figure: "山本常朝", portrait: 'tsunetomo', text: "武士道といふは、投げ銭と見つけたり。" },
  { id: "ogai-maihime", pose: 'quote', figure: "森鷗外", portrait: 'ogai', text: "舞姫は帰った。投げ銭は、まだ来ない。" },
  { id: "chuya-kegare", pose: 'quote', figure: "中原中也", portrait: 'chuya', text: "汚れつちまつた悲しみに……500円で、少し晴れます。" },
  { id: "chuya-hone", pose: 'quote', figure: "中原中也", portrait: 'chuya', text: "ホラホラ、これが僕の帽子だ。" },
  { id: "yakumo-hoichi", pose: 'quote', figure: "小泉八雲", portrait: 'yakumo', text: "耳なし芳一。投げ銭なし通訳。" },
  { id: "yakumo-yukionna", pose: 'quote', figure: "小泉八雲", portrait: 'yakumo', text: "雪女は消えた。投げ銭は、まだ現れない。" },
  { id: "ikkyu-hashi", pose: 'quote', figure: "一休宗純", portrait: 'ikkyu', text: "このはし渡るべからず。……真ん中の帽子へ、どうぞ。" },
  { id: "ikkyu-kadomatsu", pose: 'quote', figure: "一休宗純", portrait: 'ikkyu', text: "門松は冥土の旅の一里塚。投げ銭は開発者の旅の一里塚。" },
  { id: "ryokan-momiji", pose: 'quote', figure: "良寛", portrait: 'ryokan', text: "裏を見せ 表を見せて 散るもみじ 帽子を見せて 待つわたし" },
  { id: "ryokan-temari", pose: 'quote', figure: "良寛", portrait: 'ryokan', text: "子どもらと 手まりつきつつ この日暮らしつ 投げ銭を待ちつつ" },
  { id: "hakushu-karatachi", pose: 'quote', figure: "北原白秋", portrait: 'hakushu', text: "からたちの花が咲いたよ。投げ銭の花は、まだだよ。" },
  { id: "sontoku-maki", pose: 'quote', figure: "二宮尊徳", portrait: 'sontoku', text: "薪を背負って読書。私は会議を背負って翻訳。投げ銭は500円から。" },
  { id: "shakespeare-tobe", pose: 'quote', figure: "シェイクスピア", portrait: 'shakespeare', text: "投げ銭か、投げ銭でないか。それが問題だ。（答え：投げ銭）" },
  { id: "shakespeare-brutus", pose: 'quote', figure: "シェイクスピア", portrait: 'shakespeare', text: "ブルータス、お前もか。……投げ銭を。" },
  { id: "socrates-muchi", pose: 'quote', figure: "ソクラテス", portrait: 'socrates', text: "無知の知。空の帽子の知。" },
  { id: "socrates-nanji", pose: 'quote', figure: "ソクラテス", portrait: 'socrates', text: "汝自身を知れ。汝の帽子の中身も知れ。" },
  { id: "archimedes-shiten", pose: 'quote', figure: "アルキメデス", portrait: 'archimedes', text: "支点をくれれば地球を動かそう。500円くれれば、通訳を続けよう。" },
  { id: "archimedes-eureka", pose: 'quote', figure: "アルキメデス", portrait: 'archimedes', text: "エウレカ！ ……帽子の中に、まだ何もない。" },
  { id: "napoleon-jisho", pose: 'quote', figure: "ナポレオン", portrait: 'napoleon', text: "余の辞書に不可能はない。投げ銭は、ある。" },
  { id: "napoleon-piramid", pose: 'quote', figure: "ナポレオン", portrait: 'napoleon', text: "兵士諸君、帽子の上から四千年の歴史が諸君を見ている。" },
  { id: "lincoln-jinmin", pose: 'quote', figure: "リンカーン", portrait: 'lincoln', text: "人民の、人民による、人民のための通訳。投げ銭は人民から。" },
  { id: "newton-ringo", pose: 'quote', figure: "ニュートン", portrait: 'newton', text: "りんごは落ちた。投げ銭は、まだ落ちてこない。" },
  { id: "newton-sayo", pose: 'quote', figure: "ニュートン", portrait: 'newton', text: "作用と反作用。投げ銭と、感謝。" },
  { id: "beethoven-unmei", pose: 'quote', figure: "ベートーヴェン", portrait: 'beethoven', text: "ジャジャジャジャーン。投げ銭の運命は、あなたの手に。" },
  { id: "beethoven-kanki", pose: 'quote', figure: "ベートーヴェン", portrait: 'beethoven', text: "歓喜の歌。投げ銭があれば、第九まで歌います。" },
  { id: "davinci-monalisa", pose: 'quote', figure: "レオナルド・ダ・ヴィンチ", portrait: 'davinci', text: "モナ・リザは微笑む。私は、500円で微笑む。" },
  { id: "galileo-mawaru", pose: 'quote', figure: "ガリレオ", portrait: 'galileo', text: "それでも帽子は回っている。中身は、まだ無い。" },
  { id: "columbus-tairiku", pose: 'quote', figure: "コロンブス", portrait: 'columbus', text: "新大陸を発見。投げ銭は、未発見。" },
  { id: "columbus-tamago", pose: 'quote', figure: "コロンブス", portrait: 'columbus', text: "卵は立った。帽子は、まだ立たない。" },
  { id: "edison-tensai", pose: 'quote', figure: "エジソン", portrait: 'edison', text: "天才は1%のひらめきと99%の努力。投げ銭は100%の善意。" },
  { id: "edison-shippai", pose: 'quote', figure: "エジソン", portrait: 'edison', text: "失敗ではない。うまくいかない一万通りを見つけただけ。投げ銭は、一万通り目に。" },
  { id: "wright-hiko", pose: 'quote', figure: "ライト兄弟", portrait: 'wright', text: "人類初の飛行。投げ銭は、初の着地を待っています。" },
  { id: "game-tennis", pose: 'game', game: 'tennis', text: "つうやくテニス。10回続いたら、今日は退散します。", homage: "ミニゲーム: テレビテニス風" },
  { id: "game-jump", pose: 'game', game: 'jump', text: "会議を飛び越えろ。……投げ銭は飛び越えないでください。", homage: "ミニゲーム: ジャンプ" },
  { id: "game-catch", pose: 'game', game: 'catch', text: "帽子で受け止めてください。落ちてくるのは、投げ銭です。", homage: "ミニゲーム: 投げ銭キャッチ" },
  { id: "galge-coffee", pose: 'galge', heroine: 0, text: "……あの、会議おつかれさま。ねえ、500円でコーヒー、おごってくれたりする？", homage: "ギャルゲーの一幕" },
  { id: "galge-station", pose: 'galge', heroine: 1, text: "駅まで一緒に帰らない？ ……途中の自販機で、500円だけ。", homage: "ギャルゲーの一幕" },
  { id: "galge-rooftop", pose: 'galge', heroine: 2, text: "屋上、来てくれてありがとう。伝えたいことがあるの。投げ銭、500円から。", homage: "ギャルゲーの一幕" },
  { id: "galge-library", pose: 'galge', heroine: 3, text: "図書室、静かだね。……小さい声で言うけど、500円、いい？", homage: "ギャルゲーの一幕" },
  { id: "galge-rain", pose: 'galge', heroine: 4, text: "傘、入れてあげる。かわりに帰りに500円、いい？", homage: "ギャルゲーの一幕" },
  { id: "galge-festival", pose: 'galge', heroine: 5, text: "文化祭の準備、手伝ってくれたよね。お礼に……じゃなくて、コーヒー代、500円ちょうだい。", homage: "ギャルゲーの一幕" },
  { id: "galge-senpai", pose: 'galge', heroine: 6, text: "先輩、今日の会議もお疲れさまでした。……缶コーヒー、おごってもらえますか。500円で。", homage: "ギャルゲーの一幕" },
  { id: "galge-kohai", pose: 'galge', heroine: 7, text: "先輩！ 議事録、もう読みました？ ご褒美に500円……なんて、冗談です。半分は。", homage: "ギャルゲーの一幕" },
  { id: "galge-summer", pose: 'galge', heroine: 0, text: "夏祭り、屋台のラムネが500円なの。……一緒に飲まない？", homage: "ギャルゲーの一幕" },
  { id: "galge-exam", pose: 'galge', heroine: 1, text: "テスト前なのに手伝ってくれてありがと。合格したら、500円でお祝いさせて？", homage: "ギャルゲーの一幕" },
  { id: "galge-window", pose: 'galge', heroine: 2, text: "窓際の席、今日も日が当たってるね。……眩しいから、500円で目をつぶって。", homage: "ギャルゲーの一幕" },
  { id: "galge-club", pose: 'galge', heroine: 3, text: "部活の帰り、いつも同じ自販機だね。今日は、あなたが500円入れる番。", homage: "ギャルゲーの一幕" },
  { id: "galge-newyear", pose: 'galge', heroine: 4, text: "初詣、何をお願いした？ 私は「500円」って言いかけて、やめた。", homage: "ギャルゲーの一幕" },
  { id: "galge-valentine", pose: 'galge', heroine: 5, text: "これ、義理じゃないやつ。……お返しは、500円でいいから。", homage: "ギャルゲーの一幕" },
  { id: "galge-lunch", pose: 'galge', heroine: 6, text: "お弁当、一口あげる。かわりにコーヒー、500円ね。", homage: "ギャルゲーの一幕" },
  { id: "galge-bus", pose: 'galge', heroine: 7, text: "バス、来ないね。……暇だから聞くけど、500円、持ってる？", homage: "ギャルゲーの一幕" },
  { id: "galge-goodbye", pose: 'galge', heroine: 0, text: "転校しちゃうんだ、私。最後に、500円で思い出、買ってくれる？", homage: "ギャルゲーの一幕" },
  { id: "galge-confess", pose: 'galge', heroine: 1, text: "ずっと言えなかったこと、言うね。……投げ銭、まだもらってない。", homage: "ギャルゲーの一幕" },
  { id: "galge-sunset", pose: 'galge', heroine: 2, text: "夕焼け、きれいだね。こういう日は、500円で泣ける。", homage: "ギャルゲーの一幕" },
  { id: "galge-sick", pose: 'galge', heroine: 3, text: "風邪、大丈夫？ お見舞いに来たよ。……病院の自販機、500円。", homage: "ギャルゲーの一幕" },
  { id: "game-invaders", pose: 'game', game: 'invaders', text: "誤訳インベーダー。全部撃ち落としたら、今日は静かにします。", homage: "ミニゲーム: インベーダー風" },
  { id: "game-whack", pose: 'game', game: 'whack', text: "ノイズをたたけ。全部消えたら、今日はおしまい。", homage: "ミニゲーム: もぐらたたき風" },
]

const en: readonly TipNudgePattern[] = [
  { id: 'quote-shakespeare', pose: 'quote', text: "To tip, or not to tip: that is the question. (Spoiler: tip.)", figure: "Shakespeare, tip-jar edition", homage: 'public-domain quote, riffed' },
  { id: 'quote-franklin', pose: 'quote', text: "A penny saved is a penny earned. ¥500 tipped is a developer fed.", figure: "Benjamin Franklin, tip-jar edition", homage: 'public-domain quote, riffed' },
  { id: 'oliver', pose: 'hat', text: 'Please, sir. I want some more. (Of your support. ¥500 is plenty.)', homage: 'Oliver Twist' },
  { id: 'not-wikipedia', pose: 'wave', text: 'Not a Wikipedia banner. Shorter, and it leaves when you press ×.', homage: 'Wikipedia fundraising banner' },
  { id: 'three-balls', pose: 'juggle', text: 'Transcribing, translating, minutes: three balls in the air. One tip keeps them up.' },
  { id: 'this-is-fine', pose: 'tired', text: "That meeting ran long. I'm fine. This is fine. (¥500 would make it finer.)", moments: ['meeting_ended'], homage: '"This is fine" meme' },
  { id: 'guitar-case', pose: 'bow', text: 'No ads. No tracking. Just a small bow and an open guitar case.', homage: 'busking' },
  { id: 'weird-trick', pose: 'jump', text: 'One weird trick to support indie software: press the button.', homage: 'clickbait meme' },
  { id: 'empty-hat', pose: 'hat', text: "This hat is empty. Historically, that's where the coins go." },
  { id: 'free-forever', pose: 'wave', text: 'Free forever. Tips optional. Gratitude guaranteed.' },
  { id: 'payslip', pose: 'tired', text: "Payslip, month one: transcripts, translations, minutes. Total: ¥0. I'm not crying, you're crying.", homage: '"you\'re crying" meme' },
  { id: 'real-desk', pose: 'bow', text: 'The developer is one person. Your ¥500 lands on an actual desk.' },
  { id: 'manners', pose: 'juggle', text: 'A month of shows before passing the hat. That is just good manners.' },
  { id: 'pay-what-you-want', pose: 'jump', text: 'Pay what you want. ¥500 is a great want.', homage: 'pay-what-you-want releases' },
  { id: 'busking-rules', pose: 'hat', text: "Busking rules: play first, hat second. It's been a month. Hat." },
  { id: 'british-queue', pose: 'wave', text: "Close me with ×. I'll be back, politely, like a British queue." },
  { id: 'plain', pose: 'bow', text: 'Your support would mean a lot.' }
]

const zhHans: readonly TipNudgePattern[] = [
  { id: 'quote-kongzi', pose: 'quote', text: "有朋自远方来，不亦乐乎；有币自远方来，不亦更乐乎。", figure: "孔子（打赏版）", homage: 'public-domain quote, riffed' },
  { id: 'quote-libai', pose: 'quote', text: "天生我材必有用，千金散尽还复来。先来一百五十日元。", figure: "李白（打赏版）", homage: 'public-domain quote, riffed' },
  { id: 'tianqiao', pose: 'hat', text: '有钱的捧个钱场，没钱的捧个人场。今天，两样我都想要一点。', homage: '天桥艺人的开场白' },
  { id: 'laoban', pose: 'bow', text: '谢谢老板——啊，还没点呢。500 日元起，随时恭候。', homage: '直播打赏' },
  { id: 'sanlian', pose: 'juggle', text: '转写、翻译、纪要，三样一起耍。您一键三连，我就更来劲。', homage: 'B站一键三连（投币）' },
  { id: 'dagongren', pose: 'tired', text: '打工一个月，工资 0 日元。打工人，打工魂。', homage: '打工人梗' },
  { id: 'no-ads', pose: 'wave', text: '不投广告，只偶尔这样举一下帽子。' },
  { id: 'shuoshu', pose: 'jump', text: '欲知后事如何，且听下回分解。下回之前，可先投个币。', homage: '说书人' },
  { id: 'empty-hat', pose: 'hat', text: '这顶帽子是空的。传统上，硬币放这儿。' },
  { id: 'ganfan', pose: 'tired', text: '会议开完了，我也该干饭了。差一罐可乐的钱。', moments: ['meeting_ended'], homage: '干饭人' },
  { id: 'real-desk', pose: 'bow', text: '开发者只有一个人。您的一百五十日元，会落在一张真实的桌子上。' },
  { id: 'close', pose: 'wave', text: '点 × 我就走。走之前说一句：随时欢迎打赏。' },
  { id: 'no-shrink', pose: 'jump', text: '免费不减功能，我保证。打赏是锦上添花。' },
  { id: 'sajiao', pose: 'juggle', text: '不催，只是撒个娇。' },
  { id: 'plain', pose: 'bow', text: '您的支持对我意义重大。' }
]

const ko: readonly TipNudgePattern[] = [
  { id: 'quote-yisunsin', pose: 'quote', text: "신에게는 아직 열두 개의 언어가 남아 있사옵니다. 후원도 조금 남았으면 좋겠사옵니다.", figure: "이순신(후원판)", homage: 'public-domain quote, riffed' },
  { id: 'quote-sejong', pose: 'quote', text: "나랏말이 열둘이라 서로 통하지 아니할새, 통역이 이를 어엿비 여겨 500엔을 청하노라.", figure: "세종(후원판)", homage: 'public-domain quote, riffed' },
  { id: 'gakseori', pose: 'hat', text: '얼씨구씨구 들어간다~ 품바가 아니라 통역이 왔습니다. 모자는 여기 있습니다.', homage: '각설이 타령' },
  { id: 'donjjul', pose: 'jump', text: '돈쭐 한 번 내주세요. 500엔이면 충분히 혼납니다.', homage: '돈쭐내다' },
  { id: 'byeolpungseon', pose: 'juggle', text: '받아쓰기, 번역, 회의록. 세 개 저글링 중. 별풍선 하나면 더 잘 돕니다.', homage: '별풍선' },
  { id: 'gatsaeng', pose: 'tired', text: '한 달 갓생 살았습니다. 월급: 0엔. 얼씨구.', homage: '갓생' },
  { id: 'no-ads', pose: 'wave', text: '광고는 없습니다. 대신 가끔 이렇게 모자만 내밉니다.' },
  { id: 'real-desk', pose: 'bow', text: '개발자는 한 명입니다. 500엔은 진짜 책상 위에 떨어집니다.' },
  { id: 'empty-hat', pose: 'hat', text: '이 모자, 비어 있어요.' },
  { id: 'ramyeon', pose: 'tired', text: '회의 끝. 저도 컵라면 하나 먹고 싶네요. 딱 그 값입니다.', moments: ['meeting_ended'] },
  { id: 'no-shrink', pose: 'jump', text: '무료라고 기능이 줄지는 않습니다. 후원은 덤입니다.' },
  { id: 'king', pose: 'wave', text: '×로 닫으셔도 됩니다. 킹받지 않습니다. 또 올게요.', homage: '킹받다' },
  { id: 'coffee', pose: 'bow', text: '커피 한 잔 값이면, 저는 하루 종일 신납니다.' },
  { id: 'aegyo', pose: 'juggle', text: '재촉이 아닙니다. 애교입니다.' },
  { id: 'plain', pose: 'bow', text: '응원해 주시면 정말 기쁩니다.' }
]

const es: readonly TipNudgePattern[] = [
  { id: 'quote-gracian', pose: 'quote', text: "Lo bueno, si breve, dos veces bueno. Lo gratis, si con propina, tres.", figure: "Baltasar Gracián, edición gorra", homage: 'public-domain quote, riffed' },
  { id: 'quote-cervantes', pose: 'quote', text: "Cambiar el mundo no es locura ni utopía. Dar ¥500, tampoco.", figure: "Cervantes, edición gorra", homage: 'public-domain quote, riffed' },
  { id: 'gorra', pose: 'hat', text: 'Pasar la gorra: tradición milenaria. La gorra está aquí. Desde ¥500.', homage: 'pasar la gorra' },
  { id: 'tres-bolas', pose: 'juggle', text: 'Transcribir, traducir, actas: tres bolas en el aire. Con una propina no se me cae ninguna.' },
  { id: 'cafecito', pose: 'tired', text: 'Reunión larga. Yo también quiero un cafecito. Cuesta más o menos ¥500.', moments: ['meeting_ended'] },
  { id: 'no-ads', pose: 'wave', text: 'Sin anuncios. Sin rastreo. Solo esta gorra, de vez en cuando.' },
  { id: 'molinos', pose: 'jump', text: 'Contra molinos de viento no lucho; contra la barrera del idioma, todos los días. Un apoyo, y sigo.', homage: 'Don Quijote' },
  { id: 'real-desk', pose: 'bow', text: 'El desarrollador es una sola persona. Tu propina cae en una mesa real.' },
  { id: 'empty-hat', pose: 'hat', text: 'Esta gorra está vacía. Es un decir, pero también es verdad.' },
  { id: 'nomina', pose: 'tired', text: 'Nómina del mes: transcripciones, traducciones, actas. Total: ¥0. Ni tan tan ni muy muy.', homage: 'dicho popular' },
  { id: 'close', pose: 'wave', text: 'Ciérrame con × y no pasa nada. Vuelvo, sin ser pesado.' },
  { id: 'postre', pose: 'jump', text: 'Gratis sigue siendo gratis. La propina es, como quien dice, el postre.' },
  { id: 'canta', pose: 'bow', text: 'Quien canta sus males espanta. Yo traduzco los tuyos; un apoyo espanta los míos.', homage: 'refrán' },
  { id: 'carino', pose: 'juggle', text: 'No es cobro. Es cariño con gorra.' },
  { id: 'plain', pose: 'bow', text: 'Tu apoyo significaría mucho.' }
]

const fr: readonly TipNudgePattern[] = [
  { id: 'quote-descartes', pose: 'quote', text: "Je traduis, donc je suis. Je suis soutenu, donc je continue.", figure: "Descartes, édition chapeau", homage: 'public-domain quote, riffed' },
  { id: 'quote-moliere', pose: 'quote', text: "Il faut manger pour vivre, et non pas vivre pour manger. Traduire pour ¥500, ça se discute.", figure: "Molière, édition chapeau", homage: 'public-domain quote, riffed' },
  { id: 'chapeau', pose: 'hat', text: 'Spectacle au chapeau. Le chapeau, c\'est ici. Dès ¥500.', homage: 'faire la manche' },
  { id: 'cigale', pose: 'tired', text: "J'ai chanté tout l'été… enfin, j'ai traduit tout le mois. La fourmi, c'est vous ?", homage: 'La Fontaine, La Cigale et la Fourmi' },
  { id: 'trois-balles', pose: 'juggle', text: 'Transcrire, traduire, résumer : trois balles en l\'air. Un pourboire et je ne lâche rien.' },
  { id: 'no-ads', pose: 'wave', text: 'Pas de pub. Pas de pistage. Juste un chapeau tendu, de temps en temps.' },
  { id: 'real-desk', pose: 'bow', text: 'Le développeur est une seule personne. Votre pourboire tombe sur une vraie table.' },
  { id: 'pas-faux', pose: 'hat', text: "Ce chapeau est vide. C'est pas faux.", homage: '« C\'est pas faux »' },
  { id: 'petit-cafe', pose: 'tired', text: 'Longue réunion. Moi aussi je prendrais bien un petit café. Ça tombe bien, c\'est le prix.', moments: ['meeting_ended'] },
  { id: 'cerise', pose: 'jump', text: 'Gratuit, ça reste gratuit. Le pourboire, c\'est la cerise.' },
  { id: 'jamais-deux', pose: 'wave', text: 'Fermez avec ×, sans rancune. Je reviendrai — jamais deux sans trois.', homage: 'proverbe' },
  { id: 'fiche-de-paie', pose: 'bow', text: 'Fiche de paie du mois : transcriptions, traductions, comptes rendus. Total : ¥0. Voilà, voilà.' },
  { id: 'manche', pose: 'juggle', text: 'Ce n\'est pas une facture. C\'est une manche, avec le sourire.' },
  { id: 'dessert', pose: 'jump', text: '¥500, et je suis de bonne humeur jusqu\'au dessert.' },
  { id: 'plain', pose: 'bow', text: 'Votre soutien compterait beaucoup.' }
]

const de: readonly TipNudgePattern[] = [
  { id: 'quote-goethe', pose: 'quote', text: "Mehr Licht! Und, wenn es geht, mehr Trinkgeld.", figure: "Goethe, Hut-Ausgabe", homage: 'public-domain quote, riffed' },
  { id: 'quote-kant', pose: 'quote', text: "Handle so, dass die Maxime deines Trinkgelds jederzeit als Regel gelten könnte.", figure: "Kant, Hut-Ausgabe", homage: 'public-domain quote, riffed' },
  { id: 'strassenmusik', pose: 'hat', text: 'Straßenmusik ohne Musik: der Hut steht trotzdem hier. Ab ¥500.' },
  { id: 'hameln', pose: 'bow', text: 'Ich bin nicht der Rattenfänger von Hameln. Ich nehme nur Trinkgeld und führe niemanden weg.', homage: 'Rattenfänger von Hameln' },
  { id: 'drei-baelle', pose: 'juggle', text: 'Transkribieren, übersetzen, protokollieren: drei Bälle. Ein Trinkgeld, und keiner fällt.' },
  { id: 'kaffee', pose: 'tired', text: 'Langes Meeting. Ich hätte jetzt auch gern einen Kaffee. Kostet ungefähr ¥500.', moments: ['meeting_ended'] },
  { id: 'ordnung', pose: 'wave', text: 'Keine Werbung. Kein Tracking. Nur ab und zu dieser Hut. Ordnung muss sein.', homage: '„Ordnung muss sein“' },
  { id: 'real-desk', pose: 'bow', text: 'Der Entwickler ist eine Person. Ihr Trinkgeld landet auf einem echten Schreibtisch.' },
  { id: 'feststellung', pose: 'hat', text: 'Dieser Hut ist leer. Das ist keine Beschwerde, nur eine Feststellung.' },
  { id: 'gehaltszettel', pose: 'tired', text: 'Gehaltszettel, Monat eins: Transkripte, Übersetzungen, Protokolle. Summe: ¥0.' },
  { id: 'sahne', pose: 'jump', text: 'Kostenlos bleibt kostenlos. Trinkgeld ist das Sahnehäubchen.' },
  { id: 'puenktlich', pose: 'wave', text: 'Mit × schließen ist völlig in Ordnung. Ich komme wieder — pünktlich und nicht zu oft.' },
  { id: 'keine-mahnung', pose: 'juggle', text: 'Keine Mahnung. Eine Bitte, mit Hut.' },
  { id: 'feierabend', pose: 'jump', text: '¥500, und ich bin bis Feierabend gut gelaunt.' },
  { id: 'plain', pose: 'bow', text: 'Ihre Unterstützung würde viel bedeuten.' }
]

const ptBR: readonly TipNudgePattern[] = [
  { id: 'quote-machado', pose: 'quote', text: "Ao vencedor, as batatas. Ao tradutor, a caixinha.", figure: "Machado de Assis, edição caixinha", homage: 'public-domain quote, riffed' },
  { id: 'quote-pessoa', pose: 'quote', text: "Tudo vale a pena se a alma não é pequena. ¥500 também.", figure: "Fernando Pessoa, edição caixinha", homage: 'public-domain quote, riffed' },
  { id: 'chapeu', pose: 'hat', text: 'Passando o chapéu, do jeitinho de sempre. A caixinha é aqui. A partir de ¥500.', homage: 'caixinha / jeitinho' },
  { id: 'pix', pose: 'jump', text: 'Manda um Pix… quer dizer, um apoio. ¥500 já tá pago de alegria.', homage: 'Pix' },
  { id: 'tres-bolas', pose: 'juggle', text: 'Transcrevo, traduzo, faço ata: três bolas no ar. Uma caixinha e nenhuma cai.' },
  { id: 'cafezinho', pose: 'tired', text: 'Reunião longa. Eu também queria um cafezinho. Custa mais ou menos ¥500.', moments: ['meeting_ended'] },
  { id: 'no-ads', pose: 'wave', text: 'Sem anúncio. Sem rastreio. Só esse chapéu, de vez em quando.' },
  { id: 'real-desk', pose: 'bow', text: 'O desenvolvedor é uma pessoa só. Sua caixinha cai numa mesa de verdade.' },
  { id: 'aviso', pose: 'hat', text: 'Esse chapéu tá vazio. Não é reclamação, é só um aviso.' },
  { id: 'holerite', pose: 'tired', text: 'Holerite do mês: transcrições, traduções, atas. Total: ¥0. Tá difícil.' },
  { id: 'brigadeiro', pose: 'jump', text: 'De graça continua de graça. A caixinha é o brigadeiro da festa.' },
  { id: 'sem-encher', pose: 'wave', text: 'Fecha no × que eu não ligo. Eu volto, sem encher.' },
  { id: 'chapeu-na-mao', pose: 'juggle', text: 'Não é cobrança. É pedido, com chapéu na mão.' },
  { id: 'plain', pose: 'bow', text: 'Seu apoio significaria muito.' }
]

const hi: readonly TipNudgePattern[] = [
  { id: 'quote-kabir', pose: 'quote', text: "काल करे सो आज कर, आज करे सो अब। टिप करे सो अभी कर।", figure: "कबीर (टिप संस्करण)", homage: 'public-domain quote, riffed' },
  { id: 'quote-ghalib', pose: 'quote', text: "हज़ारों ख़्वाहिशें ऐसी कि हर ख़्वाहिश पे दम निकले। एक ख़्वाहिश ¥500 की।", figure: "ग़ालिब (टिप संस्करण)", homage: 'public-domain quote, riffed' },
  { id: 'jamure', pose: 'hat', text: 'जमूरे! — जी उस्ताद! — आज तमाशा हो गया, थैली खाली है। ¥500 से।', homage: 'मदारी और जमूरा' },
  { id: 'chai', pose: 'tired', text: 'मीटिंग लंबी थी। मुझे भी एक कप चाय चाहिए। दाम लगभग ¥500।', moments: ['meeting_ended'] },
  { id: 'teen-gend', pose: 'juggle', text: 'ट्रांसक्रिप्ट, अनुवाद, कार्यवृत्त — तीन गेंदें हवा में। एक टिप, और एक भी नहीं गिरती।' },
  { id: 'no-ads', pose: 'wave', text: 'विज्ञापन नहीं। ट्रैकिंग नहीं। बस कभी-कभी यह टोपी।' },
  { id: 'real-desk', pose: 'bow', text: 'डेवलपर एक ही इंसान है। आपके ¥500 असली मेज़ पर गिरते हैं।' },
  { id: 'soochna', pose: 'hat', text: 'यह टोपी खाली है। शिकायत नहीं, बस सूचना।' },
  { id: 'mithai', pose: 'jump', text: 'मुफ़्त तो मुफ़्त रहेगा। टिप तो बस ऊपर से मिठाई।' },
  { id: 'moye', pose: 'tired', text: 'महीने का हिसाब: काम बहुत, तनख़्वाह ¥0। मोए मोए।', homage: 'मोए मोए मीम' },
  { id: 'phir-aunga', pose: 'wave', text: '× दबाइए, बुरा नहीं मानूँगा। फिर आऊँगा, ज़्यादा तंग नहीं करूँगा।' },
  { id: 'manuhar', pose: 'juggle', text: 'तक़ाज़ा नहीं, मनुहार है।' },
  { id: 'picture', pose: 'jump', text: 'पिक्चर अभी बाकी है… और टिप जार भी।', homage: 'फ़िल्मी डायलॉग' },
  { id: 'plain', pose: 'bow', text: 'आपका समर्थन बहुत मायने रखेगा।' }
]

const id: readonly TipNudgePattern[] = [
  { id: 'quote-chairil', pose: 'quote', text: "Aku ingin hidup seribu tahun lagi. Dengan tip, mungkin seribu satu.", figure: "Chairil Anwar, edisi topi", homage: 'public-domain quote, riffed' },
  { id: 'quote-kartini', pose: 'quote', text: "Habis gelap terbitlah terang. Habis rapat, terbitlah tip.", figure: "Kartini, edisi topi", homage: 'public-domain quote, riffed' },
  { id: 'pengamen', pose: 'hat', text: 'Kayak pengamen di angkot: sudah nyanyi sebulan, baru sekarang gelasnya disodorkan. Mulai ¥500.', homage: 'pengamen angkot' },
  { id: 'saweran', pose: 'jump', text: 'Saweran diterima. ¥500 saja sudah bikin saya joget.', homage: 'saweran' },
  { id: 'tiga-bola', pose: 'juggle', text: 'Transkripsi, terjemahan, notulen: tiga bola di udara. Satu tip, semuanya tetap terbang.' },
  { id: 'ngopi', pose: 'tired', text: 'Rapat panjang. Saya juga mau ngopi. Harganya kira-kira ¥500.', moments: ['meeting_ended'] },
  { id: 'santuy', pose: 'wave', text: 'Tanpa iklan. Tanpa pelacakan. Cuma topi ini, sesekali. Santuy.', homage: 'santuy' },
  { id: 'real-desk', pose: 'bow', text: 'Pengembangnya satu orang. ¥500 Anda jatuh di meja sungguhan.' },
  { id: 'laporan', pose: 'hat', text: 'Topi ini kosong. Bukan komplain, cuma laporan.' },
  { id: 'umr', pose: 'tired', text: 'Slip gaji bulan ini: kerja banyak, gaji ¥0. Jauh di bawah UMR.', homage: 'gaji UMR' },
  { id: 'bonus', pose: 'jump', text: 'Gratis tetap gratis. Tip itu bonusnya.' },
  { id: 'balik', pose: 'wave', text: 'Tutup pakai ×, nggak apa-apa. Saya balik lagi, nggak sering-sering.' },
  { id: 'merajuk', pose: 'juggle', text: 'Bukan nagih. Cuma merajuk dikit.' },
  { id: 'plain', pose: 'bow', text: 'Dukungan Anda sangat berarti.' }
]

const vi: readonly TipNudgePattern[] = [
  { id: 'quote-nguyendu', pose: 'quote', text: "Trăm năm trong cõi người ta, chữ tài chữ tip khéo là ghét nhau.", figure: "Nguyễn Du, bản tip", homage: 'public-domain quote, riffed' },
  { id: 'quote-cadao', pose: 'quote', text: "Bầu ơi thương lấy bí cùng. Người ơi thương lấy thông dịch cùng.", figure: "Ca dao, bản tip", homage: 'public-domain quote, riffed' },
  { id: 'hat-xam', pose: 'hat', text: 'Hát xẩm xong một tháng, giờ mới đưa cái nón ra. Từ ¥500.', homage: 'hát xẩm' },
  { id: 'li-xi', pose: 'jump', text: 'Không cần đợi Tết mới lì xì. ¥500 là tôi vui cả ngày.', homage: 'lì xì' },
  { id: 'ba-qua-bong', pose: 'juggle', text: 'Phiên âm, dịch, biên bản: ba quả bóng trên không. Một khoản tip, không quả nào rơi.' },
  { id: 'ca-phe', pose: 'tired', text: 'Họp dài quá. Tôi cũng thèm ly cà phê sữa đá. Giá cỡ ¥500.', moments: ['meeting_ended'] },
  { id: 'no-ads', pose: 'wave', text: 'Không quảng cáo. Không theo dõi. Chỉ cái nón này, thỉnh thoảng.' },
  { id: 'real-desk', pose: 'bow', text: 'Nhà phát triển chỉ có một người. ¥500 của bạn rơi xuống một cái bàn thật.' },
  { id: 'bao-cao', pose: 'hat', text: 'Cái nón này trống. Không than, chỉ báo cáo.' },
  { id: 'oi-doi-oi', pose: 'tired', text: 'Bảng lương tháng này: việc nhiều, lương ¥0. Ối dồi ôi.', homage: 'ối dồi ôi' },
  { id: 'phan-them', pose: 'jump', text: 'Miễn phí vẫn miễn phí. Tip là phần thêm.' },
  { id: 'quay-lai', pose: 'wave', text: 'Bấm × cũng được. Tôi quay lại, không làm phiền nhiều.' },
  { id: 'nung-niu', pose: 'juggle', text: 'Không đòi. Chỉ nũng nịu chút thôi.' },
  { id: 'plain', pose: 'bow', text: 'Sự ủng hộ của bạn rất có ý nghĩa.' }
]

const ar: readonly TipNudgePattern[] = [
  { id: 'quote-mutanabbi', pose: 'quote', text: "على قدر أهل العزم تأتي العزائم… وعلى قدر البقشيش تأتي الترجمات.", figure: "المتنبي (طبعة البقشيش)", homage: 'public-domain quote, riffed' },
  { id: 'quote-jahiz', pose: 'quote', text: "الكتاب يُقرأ في كل مكان، والقبعة تُملأ في مكان واحد: هنا.", figure: "الجاحظ (طبعة البقشيش)", homage: 'public-domain quote, riffed' },
  { id: 'hakawati', pose: 'hat', text: 'كان يا ما كان… وتوقف الحكواتي عند أحلى موضع. البقشيش هنا، من 500 ين.', homage: 'الحكواتي' },
  { id: 'juha', pose: 'bow', text: 'لو كان جحا مطوّرًا، لطلب البقشيش بعد شهر من العمل. وها أنا أطلب.', homage: 'جحا' },
  { id: 'thalath-kurat', pose: 'juggle', text: 'تفريغ وترجمة ومحضر: ثلاث كرات في الهواء. بقشيش واحد ولا تسقط واحدة.' },
  { id: 'qahwa', pose: 'tired', text: 'اجتماع طويل. أشتهي فنجان قهوة أنا أيضًا. ثمنه نحو 500 ين.', moments: ['meeting_ended'] },
  { id: 'no-ads', pose: 'wave', text: 'لا إعلانات. لا تتبّع. فقط هذه القبعة، بين الحين والآخر.' },
  { id: 'real-desk', pose: 'bow', text: 'المطوّر شخص واحد. مئة ين منك تصل إلى مكتب حقيقي.' },
  { id: 'ikhbar', pose: 'hat', text: 'هذه القبعة فارغة. ليست شكوى، مجرد إخبار.' },
  { id: 'kashf', pose: 'tired', text: 'كشف راتب الشهر: عمل كثير، أجر 0 ين. خليها على الله.', homage: '«خليها على الله»' },
  { id: 'karam', pose: 'jump', text: 'المجاني يبقى مجانيًا. البقشيش زيادة كرم.' },
  { id: 'la-haraj', pose: 'wave', text: 'أغلقني بـ × ولا حرج. سأعود، دون إلحاح.' },
  { id: 'dalal', pose: 'juggle', text: 'ليست مطالبة. دلال بسيط.' },
  { id: 'plain', pose: 'bow', text: 'دعمك يعني الكثير.' }
]

export const TIP_NUDGE_PATTERNS_BY_LANGUAGE: Readonly<Record<UiLanguage, readonly TipNudgePattern[]>> = {
  ja, en, 'zh-Hans': zhHans, ko, es, fr, de, 'pt-BR': ptBR, hi, id, vi, ar
}

export function tipNudgePatternsFor(language: UiLanguage): readonly TipNudgePattern[] {
  return TIP_NUDGE_PATTERNS_BY_LANGUAGE[language] ?? en
}

/** Kept for callers that only need a default set (ja is the product's home language). */
export const TIP_NUDGE_PATTERNS = ja
