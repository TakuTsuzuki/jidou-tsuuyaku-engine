/**
 * S70-2 tip-nudge copy — written natively per language, not translated (owner 2026-09-12: each culture
 * has its own storytellers, clowns and memes; the line should make a native speaker smile and think
 * "ah, that one"). Every line: one breath, the only number is ¥300, no provider names, no legally
 * loaded words (donation / gift / prize), never scolding. Poses come from the mascot つうやくくん.
 * Homages are to folk traditions, public-domain stories and widely shared meme phrases — never quotes
 * of protected works.
 */
import type { UiLanguage } from './types'

export type TipMascotPose = 'bow' | 'hat' | 'juggle' | 'tired' | 'jump' | 'wave' | 'quote'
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
}

const ja: readonly TipNudgePattern[] = [
  { id: 'quote-fukuzawa', pose: 'quote', text: "天は人の上に人を造らず。帽子の中には、300円を造る。", figure: "福沢諭吉（投げ銭版）", homage: 'public-domain quote, riffed' },
  { id: 'quote-soseki', pose: 'quote', text: "吾輩は通訳である。名前はまだ無い。給料も、まだ無い。", figure: "夏目漱石（投げ銭版）", homage: 'public-domain quote, riffed' },
  { id: 'rakugo-sage', pose: 'bow', text: 'お後がよろしいようで。……お代は、300円から。', homage: '落語の下げ' },
  { id: 'misemono', pose: 'hat', text: 'お代は見てのお帰り。今日はもう、見ましたよね。', homage: '見世物小屋の口上' },
  { id: 'otedama', pose: 'juggle', text: '文字起こし、翻訳、議事録。三つ同時にお手玉中。投げ銭は一つで十分です。' },
  { id: 'kakesoba', pose: 'tired', text: '会議、おつかれさまでした。私も一杯……のかけそばが食べたい気分です。300円で足ります。', moments: ['meeting_ended'], homage: '一杯のかけそば' },
  { id: 'no-ads', pose: 'wave', text: '広告は出しません。かわりに、ときどきこうして帽子を出します。' },
  { id: 'tada', pose: 'jump', text: 'ただより高いものはない、と言いますが。300円なら、安いままです。', homage: 'ことわざ' },
  { id: 'hitori', pose: 'bow', text: '開発者はひとりです。応援は、ちゃんと届きます。' },
  { id: 'empty-hat', pose: 'hat', text: 'この帽子、空です。' },
  { id: 'mata-kimasu', pose: 'wave', text: '×で閉じても、怒りません。また来ます。しつこくない程度に。' },
  { id: 'sechigarai', pose: 'tired', text: '今月の私：働きました。お給料：まだ0円。世知辛い。', homage: 'ネットの「世知辛い」' },
  { id: 'one-month', pose: 'jump', text: '1か月、黙って働きました。そろそろ、ひとこと。' },
  { id: 'haneru', pose: 'juggle', text: '投げ銭は、投げなくても大丈夫。投げてくれたら、跳ねて喜びます。' },
  { id: 'kabe', pose: 'wave', text: '今日も言葉の壁を少し低くしました。壁の向こうからも、応援お待ちしています。' },
  { id: 'onedari', pose: 'hat', text: '催促ではありません。おねだりです。' },
  { id: 'plain', pose: 'bow', text: 'ご支援いただけると、本当に嬉しいです。' }
]

const en: readonly TipNudgePattern[] = [
  { id: 'quote-shakespeare', pose: 'quote', text: "To tip, or not to tip: that is the question. (Spoiler: tip.)", figure: "Shakespeare, tip-jar edition", homage: 'public-domain quote, riffed' },
  { id: 'quote-franklin', pose: 'quote', text: "A penny saved is a penny earned. ¥300 tipped is a developer fed.", figure: "Benjamin Franklin, tip-jar edition", homage: 'public-domain quote, riffed' },
  { id: 'oliver', pose: 'hat', text: 'Please, sir. I want some more. (Of your support. ¥300 is plenty.)', homage: 'Oliver Twist' },
  { id: 'not-wikipedia', pose: 'wave', text: 'Not a Wikipedia banner. Shorter, and it leaves when you press ×.', homage: 'Wikipedia fundraising banner' },
  { id: 'three-balls', pose: 'juggle', text: 'Transcribing, translating, minutes: three balls in the air. One tip keeps them up.' },
  { id: 'this-is-fine', pose: 'tired', text: "That meeting ran long. I'm fine. This is fine. (¥300 would make it finer.)", moments: ['meeting_ended'], homage: '"This is fine" meme' },
  { id: 'guitar-case', pose: 'bow', text: 'No ads. No tracking. Just a small bow and an open guitar case.', homage: 'busking' },
  { id: 'weird-trick', pose: 'jump', text: 'One weird trick to support indie software: press the button.', homage: 'clickbait meme' },
  { id: 'empty-hat', pose: 'hat', text: "This hat is empty. Historically, that's where the coins go." },
  { id: 'free-forever', pose: 'wave', text: 'Free forever. Tips optional. Gratitude guaranteed.' },
  { id: 'payslip', pose: 'tired', text: "Payslip, month one: transcripts, translations, minutes. Total: ¥0. I'm not crying, you're crying.", homage: '"you\'re crying" meme' },
  { id: 'real-desk', pose: 'bow', text: 'The developer is one person. Your ¥300 lands on an actual desk.' },
  { id: 'manners', pose: 'juggle', text: 'A month of shows before passing the hat. That is just good manners.' },
  { id: 'pay-what-you-want', pose: 'jump', text: 'Pay what you want. ¥300 is a great want.', homage: 'pay-what-you-want releases' },
  { id: 'busking-rules', pose: 'hat', text: "Busking rules: play first, hat second. It's been a month. Hat." },
  { id: 'british-queue', pose: 'wave', text: "Close me with ×. I'll be back, politely, like a British queue." },
  { id: 'plain', pose: 'bow', text: 'Your support would mean a lot.' }
]

const zhHans: readonly TipNudgePattern[] = [
  { id: 'quote-kongzi', pose: 'quote', text: "有朋自远方来，不亦乐乎；有币自远方来，不亦更乐乎。", figure: "孔子（打赏版）", homage: 'public-domain quote, riffed' },
  { id: 'quote-libai', pose: 'quote', text: "天生我材必有用，千金散尽还复来。先来三百日元。", figure: "李白（打赏版）", homage: 'public-domain quote, riffed' },
  { id: 'tianqiao', pose: 'hat', text: '有钱的捧个钱场，没钱的捧个人场。今天，两样我都想要一点。', homage: '天桥艺人的开场白' },
  { id: 'laoban', pose: 'bow', text: '谢谢老板——啊，还没点呢。300 日元起，随时恭候。', homage: '直播打赏' },
  { id: 'sanlian', pose: 'juggle', text: '转写、翻译、纪要，三样一起耍。您一键三连，我就更来劲。', homage: 'B站一键三连（投币）' },
  { id: 'dagongren', pose: 'tired', text: '打工一个月，工资 0 日元。打工人，打工魂。', homage: '打工人梗' },
  { id: 'no-ads', pose: 'wave', text: '不投广告，只偶尔这样举一下帽子。' },
  { id: 'shuoshu', pose: 'jump', text: '欲知后事如何，且听下回分解。下回之前，可先投个币。', homage: '说书人' },
  { id: 'empty-hat', pose: 'hat', text: '这顶帽子是空的。传统上，硬币放这儿。' },
  { id: 'ganfan', pose: 'tired', text: '会议开完了，我也该干饭了。差一罐可乐的钱。', moments: ['meeting_ended'], homage: '干饭人' },
  { id: 'real-desk', pose: 'bow', text: '开发者只有一个人。您的三百日元，会落在一张真实的桌子上。' },
  { id: 'close', pose: 'wave', text: '点 × 我就走。走之前说一句：随时欢迎打赏。' },
  { id: 'no-shrink', pose: 'jump', text: '免费不减功能，我保证。打赏是锦上添花。' },
  { id: 'sajiao', pose: 'juggle', text: '不催，只是撒个娇。' },
  { id: 'plain', pose: 'bow', text: '您的支持对我意义重大。' }
]

const ko: readonly TipNudgePattern[] = [
  { id: 'quote-yisunsin', pose: 'quote', text: "신에게는 아직 열두 개의 언어가 남아 있사옵니다. 후원도 조금 남았으면 좋겠사옵니다.", figure: "이순신(후원판)", homage: 'public-domain quote, riffed' },
  { id: 'quote-sejong', pose: 'quote', text: "나랏말이 열둘이라 서로 통하지 아니할새, 통역이 이를 어엿비 여겨 300엔을 청하노라.", figure: "세종(후원판)", homage: 'public-domain quote, riffed' },
  { id: 'gakseori', pose: 'hat', text: '얼씨구씨구 들어간다~ 품바가 아니라 통역이 왔습니다. 모자는 여기 있습니다.', homage: '각설이 타령' },
  { id: 'donjjul', pose: 'jump', text: '돈쭐 한 번 내주세요. 300엔이면 충분히 혼납니다.', homage: '돈쭐내다' },
  { id: 'byeolpungseon', pose: 'juggle', text: '받아쓰기, 번역, 회의록. 세 개 저글링 중. 별풍선 하나면 더 잘 돕니다.', homage: '별풍선' },
  { id: 'gatsaeng', pose: 'tired', text: '한 달 갓생 살았습니다. 월급: 0엔. 얼씨구.', homage: '갓생' },
  { id: 'no-ads', pose: 'wave', text: '광고는 없습니다. 대신 가끔 이렇게 모자만 내밉니다.' },
  { id: 'real-desk', pose: 'bow', text: '개발자는 한 명입니다. 300엔은 진짜 책상 위에 떨어집니다.' },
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
  { id: 'quote-cervantes', pose: 'quote', text: "Cambiar el mundo no es locura ni utopía. Dar ¥300, tampoco.", figure: "Cervantes, edición gorra", homage: 'public-domain quote, riffed' },
  { id: 'gorra', pose: 'hat', text: 'Pasar la gorra: tradición milenaria. La gorra está aquí. Desde ¥300.', homage: 'pasar la gorra' },
  { id: 'tres-bolas', pose: 'juggle', text: 'Transcribir, traducir, actas: tres bolas en el aire. Con una propina no se me cae ninguna.' },
  { id: 'cafecito', pose: 'tired', text: 'Reunión larga. Yo también quiero un cafecito. Cuesta más o menos ¥300.', moments: ['meeting_ended'] },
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
  { id: 'quote-moliere', pose: 'quote', text: "Il faut manger pour vivre, et non pas vivre pour manger. Traduire pour ¥300, ça se discute.", figure: "Molière, édition chapeau", homage: 'public-domain quote, riffed' },
  { id: 'chapeau', pose: 'hat', text: 'Spectacle au chapeau. Le chapeau, c\'est ici. Dès ¥300.', homage: 'faire la manche' },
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
  { id: 'dessert', pose: 'jump', text: '¥300, et je suis de bonne humeur jusqu\'au dessert.' },
  { id: 'plain', pose: 'bow', text: 'Votre soutien compterait beaucoup.' }
]

const de: readonly TipNudgePattern[] = [
  { id: 'quote-goethe', pose: 'quote', text: "Mehr Licht! Und, wenn es geht, mehr Trinkgeld.", figure: "Goethe, Hut-Ausgabe", homage: 'public-domain quote, riffed' },
  { id: 'quote-kant', pose: 'quote', text: "Handle so, dass die Maxime deines Trinkgelds jederzeit als Regel gelten könnte.", figure: "Kant, Hut-Ausgabe", homage: 'public-domain quote, riffed' },
  { id: 'strassenmusik', pose: 'hat', text: 'Straßenmusik ohne Musik: der Hut steht trotzdem hier. Ab ¥300.' },
  { id: 'hameln', pose: 'bow', text: 'Ich bin nicht der Rattenfänger von Hameln. Ich nehme nur Trinkgeld und führe niemanden weg.', homage: 'Rattenfänger von Hameln' },
  { id: 'drei-baelle', pose: 'juggle', text: 'Transkribieren, übersetzen, protokollieren: drei Bälle. Ein Trinkgeld, und keiner fällt.' },
  { id: 'kaffee', pose: 'tired', text: 'Langes Meeting. Ich hätte jetzt auch gern einen Kaffee. Kostet ungefähr ¥300.', moments: ['meeting_ended'] },
  { id: 'ordnung', pose: 'wave', text: 'Keine Werbung. Kein Tracking. Nur ab und zu dieser Hut. Ordnung muss sein.', homage: '„Ordnung muss sein“' },
  { id: 'real-desk', pose: 'bow', text: 'Der Entwickler ist eine Person. Ihr Trinkgeld landet auf einem echten Schreibtisch.' },
  { id: 'feststellung', pose: 'hat', text: 'Dieser Hut ist leer. Das ist keine Beschwerde, nur eine Feststellung.' },
  { id: 'gehaltszettel', pose: 'tired', text: 'Gehaltszettel, Monat eins: Transkripte, Übersetzungen, Protokolle. Summe: ¥0.' },
  { id: 'sahne', pose: 'jump', text: 'Kostenlos bleibt kostenlos. Trinkgeld ist das Sahnehäubchen.' },
  { id: 'puenktlich', pose: 'wave', text: 'Mit × schließen ist völlig in Ordnung. Ich komme wieder — pünktlich und nicht zu oft.' },
  { id: 'keine-mahnung', pose: 'juggle', text: 'Keine Mahnung. Eine Bitte, mit Hut.' },
  { id: 'feierabend', pose: 'jump', text: '¥300, und ich bin bis Feierabend gut gelaunt.' },
  { id: 'plain', pose: 'bow', text: 'Ihre Unterstützung würde viel bedeuten.' }
]

const ptBR: readonly TipNudgePattern[] = [
  { id: 'quote-machado', pose: 'quote', text: "Ao vencedor, as batatas. Ao tradutor, a caixinha.", figure: "Machado de Assis, edição caixinha", homage: 'public-domain quote, riffed' },
  { id: 'quote-pessoa', pose: 'quote', text: "Tudo vale a pena se a alma não é pequena. ¥300 também.", figure: "Fernando Pessoa, edição caixinha", homage: 'public-domain quote, riffed' },
  { id: 'chapeu', pose: 'hat', text: 'Passando o chapéu, do jeitinho de sempre. A caixinha é aqui. A partir de ¥300.', homage: 'caixinha / jeitinho' },
  { id: 'pix', pose: 'jump', text: 'Manda um Pix… quer dizer, um apoio. ¥300 já tá pago de alegria.', homage: 'Pix' },
  { id: 'tres-bolas', pose: 'juggle', text: 'Transcrevo, traduzo, faço ata: três bolas no ar. Uma caixinha e nenhuma cai.' },
  { id: 'cafezinho', pose: 'tired', text: 'Reunião longa. Eu também queria um cafezinho. Custa mais ou menos ¥300.', moments: ['meeting_ended'] },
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
  { id: 'quote-ghalib', pose: 'quote', text: "हज़ारों ख़्वाहिशें ऐसी कि हर ख़्वाहिश पे दम निकले। एक ख़्वाहिश ¥300 की।", figure: "ग़ालिब (टिप संस्करण)", homage: 'public-domain quote, riffed' },
  { id: 'jamure', pose: 'hat', text: 'जमूरे! — जी उस्ताद! — आज तमाशा हो गया, थैली खाली है। ¥300 से।', homage: 'मदारी और जमूरा' },
  { id: 'chai', pose: 'tired', text: 'मीटिंग लंबी थी। मुझे भी एक कप चाय चाहिए। दाम लगभग ¥300।', moments: ['meeting_ended'] },
  { id: 'teen-gend', pose: 'juggle', text: 'ट्रांसक्रिप्ट, अनुवाद, कार्यवृत्त — तीन गेंदें हवा में। एक टिप, और एक भी नहीं गिरती।' },
  { id: 'no-ads', pose: 'wave', text: 'विज्ञापन नहीं। ट्रैकिंग नहीं। बस कभी-कभी यह टोपी।' },
  { id: 'real-desk', pose: 'bow', text: 'डेवलपर एक ही इंसान है। आपके ¥300 असली मेज़ पर गिरते हैं।' },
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
  { id: 'pengamen', pose: 'hat', text: 'Kayak pengamen di angkot: sudah nyanyi sebulan, baru sekarang gelasnya disodorkan. Mulai ¥300.', homage: 'pengamen angkot' },
  { id: 'saweran', pose: 'jump', text: 'Saweran diterima. ¥300 saja sudah bikin saya joget.', homage: 'saweran' },
  { id: 'tiga-bola', pose: 'juggle', text: 'Transkripsi, terjemahan, notulen: tiga bola di udara. Satu tip, semuanya tetap terbang.' },
  { id: 'ngopi', pose: 'tired', text: 'Rapat panjang. Saya juga mau ngopi. Harganya kira-kira ¥300.', moments: ['meeting_ended'] },
  { id: 'santuy', pose: 'wave', text: 'Tanpa iklan. Tanpa pelacakan. Cuma topi ini, sesekali. Santuy.', homage: 'santuy' },
  { id: 'real-desk', pose: 'bow', text: 'Pengembangnya satu orang. ¥300 Anda jatuh di meja sungguhan.' },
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
  { id: 'hat-xam', pose: 'hat', text: 'Hát xẩm xong một tháng, giờ mới đưa cái nón ra. Từ ¥300.', homage: 'hát xẩm' },
  { id: 'li-xi', pose: 'jump', text: 'Không cần đợi Tết mới lì xì. ¥300 là tôi vui cả ngày.', homage: 'lì xì' },
  { id: 'ba-qua-bong', pose: 'juggle', text: 'Phiên âm, dịch, biên bản: ba quả bóng trên không. Một khoản tip, không quả nào rơi.' },
  { id: 'ca-phe', pose: 'tired', text: 'Họp dài quá. Tôi cũng thèm ly cà phê sữa đá. Giá cỡ ¥300.', moments: ['meeting_ended'] },
  { id: 'no-ads', pose: 'wave', text: 'Không quảng cáo. Không theo dõi. Chỉ cái nón này, thỉnh thoảng.' },
  { id: 'real-desk', pose: 'bow', text: 'Nhà phát triển chỉ có một người. ¥300 của bạn rơi xuống một cái bàn thật.' },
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
  { id: 'hakawati', pose: 'hat', text: 'كان يا ما كان… وتوقف الحكواتي عند أحلى موضع. البقشيش هنا، من 300 ين.', homage: 'الحكواتي' },
  { id: 'juha', pose: 'bow', text: 'لو كان جحا مطوّرًا، لطلب البقشيش بعد شهر من العمل. وها أنا أطلب.', homage: 'جحا' },
  { id: 'thalath-kurat', pose: 'juggle', text: 'تفريغ وترجمة ومحضر: ثلاث كرات في الهواء. بقشيش واحد ولا تسقط واحدة.' },
  { id: 'qahwa', pose: 'tired', text: 'اجتماع طويل. أشتهي فنجان قهوة أنا أيضًا. ثمنه نحو 300 ين.', moments: ['meeting_ended'] },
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
