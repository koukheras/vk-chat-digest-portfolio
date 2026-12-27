// Optional leaderboard heading; the existing illustration title stays independent.
export function digestTitles(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); }
    catch {
      // Keep the old plain-text contract usable during rollback or fixture replay.
      return {image_title: /^[\s]*[\[{]/u.test(value) ? '' : value, top_talkers_title: ''};
    }
  }
  if (typeof parsed === 'string') return {image_title: parsed, top_talkers_title: ''};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {image_title: '', top_talkers_title: ''};
  return {image_title: typeof parsed.image_title === 'string' ? parsed.image_title : '',
    top_talkers_title: typeof parsed.top_talkers_title === 'string' ? parsed.top_talkers_title : ''};
}

export function topTalkersTitle(value) {
  const fallback = 'Главные балаболы дня';
  if (typeof value !== 'string' || !value.isWellFormed()) return fallback;
  const title = value.trim().replace(/^🗣\uFE0F?\s*/u, '').trim();
  if (!title || Array.from(title).length > 80 || !/\p{L}/u.test(title) ||
      /[\p{Cc}\p{Cf}\[\]<>|`@]/u.test(title) || /https?:\/\/|www\.|vk\.(?:ru|com)\//iu.test(title)) return fallback;
  return title.replace(/\s+/gu, ' ');
}

export const titleResponseInstructions = `ВТОРОЙ НЕЗАВИСИМЫЙ ЗАГОЛОВОК

Правила выше относятся к image_title — заголовку иллюстрации. Придумай его по прежним правилам, независимо от второго результата.

В top_talkers_title верни один готовый короткий шуточный заголовок рейтинга разговорчивости для дружеского чата. Обычно 2–8 слов, не более 80 символов, одной строкой. Не перечисляй варианты и не добавляй пояснения.

Одна из смысловых основ юмора — слово «пиздоболы»: можешь обыгрывать его через эвфемизмы, каламбуры, иносказания, преувеличения и шуточные титулы. Это дружеский стёб о количестве сообщений, а не обвинение участников во лжи. Не обязательно использовать это слово или строить вокруг него каждый заголовок: разрешены другие шутки о болтовне, многословии и красноречии.

Не используй персональные оскорбления, имена участников, придуманные сведения о них или обвинения конкретных людей во лжи. Придумай название для всего рейтинга, а не характеристику отдельного человека. Без ссылок, упоминаний, разметки, списка и ведущего эмодзи — он добавляется при публикации.

Верни ТОЛЬКО JSON-объект с двумя строковыми полями:
{"image_title":"заголовок иллюстрации по прежним правилам","top_talkers_title":"один готовый заголовок рейтинга"}

Не объединяй два заголовка. Не добавляй другие поля, пояснения или Markdown.`;
