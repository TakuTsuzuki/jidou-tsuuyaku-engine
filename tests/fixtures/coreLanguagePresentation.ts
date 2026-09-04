/**
 * Human-reviewed display contract. Keep this independent from generated and
 * runtime metadata so a wrong label, endonym, order or direction cannot update
 * both implementation and oracle in the same change.
 */
export const REVIEWED_CORE_LANGUAGE_PRESENTATION = [
  { id: 'en', labelJa: '英語', endonym: 'English', direction: 'ltr' },
  { id: 'ja', labelJa: '日本語', endonym: '日本語', direction: 'ltr' },
  { id: 'zh-Hans', labelJa: '中国語（簡体字）', endonym: '简体中文', direction: 'ltr' },
  { id: 'ko', labelJa: '韓国語', endonym: '한국어', direction: 'ltr' },
  { id: 'es', labelJa: 'スペイン語', endonym: 'español', direction: 'ltr' },
  { id: 'fr', labelJa: 'フランス語', endonym: 'français', direction: 'ltr' },
  { id: 'de', labelJa: 'ドイツ語', endonym: 'Deutsch', direction: 'ltr' },
  { id: 'pt-BR', labelJa: 'ポルトガル語（ブラジル）', endonym: 'português do Brasil', direction: 'ltr' },
  { id: 'hi', labelJa: 'ヒンディー語', endonym: 'हिन्दी', direction: 'ltr' },
  { id: 'id', labelJa: 'インドネシア語', endonym: 'Bahasa Indonesia', direction: 'ltr' },
  { id: 'vi', labelJa: 'ベトナム語', endonym: 'Tiếng Việt', direction: 'ltr' },
  { id: 'ar', labelJa: 'アラビア語', endonym: 'العربية', direction: 'rtl' }
] as const
