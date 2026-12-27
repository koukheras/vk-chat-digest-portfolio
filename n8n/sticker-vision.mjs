// Shared native Vision pipeline helpers. No network, storage client or timers.
export function stickerVision() {
  const version = 'sticker_visual_v1';
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const clean = value => typeof value === 'string'
    ? Array.from(value.toWellFormed().replace(/[\p{Cc}\p{Cf}\[\]<>]/gu, ' ').replace(/\s+/gu, ' ').trim()).slice(0, 160).join('') : '';
  function preview(sticker) {
    const images = [...(Array.isArray(sticker?.images_with_background) ? sticker.images_with_background : []),
      ...(Array.isArray(sticker?.images) ? sticker.images : [])];
    return images.filter(i => positive(i?.width) && positive(i?.height) && typeof i.url === 'string'
      && /^https:\/\/(?:[a-z0-9-]+\.)*(?:vk\.ru|vk\.com)\/[^\s]*$/i.test(i.url))
      .map((image, index) => ({image, index})).sort((a, b) => Math.abs(a.image.width - 256) - Math.abs(b.image.width - 256) || a.index - b.index)[0]?.image ?? null;
  }
  const attachments = message => Array.isArray(message?.attachments) ? message.attachments : [];
  const isSticker = a => a?.type === 'sticker' && positive(a.sticker?.sticker_id);
  const hasStickers = batch => (batch.messages ?? []).some(m => attachments(m).some(isSticker));
  function extract(batches) {
    const items = [];
    for (const batch of batches) for (const message of batch.messages ?? []) attachments(message).forEach((a, index) => {
      if (!isSticker(a)) return;
      const image = preview(a.sticker), id = a.sticker.sticker_id;
      items.push({json: {
        peer_id: batch.peer_id, chat_name: batch.chat_name, timezone: batch.timezone,
        conversation_message_id: message.conversation_message_id, from_id: message.from_id,
        message_text: message.text || '', source_type: 'message_sticker', attachment_index: index,
        sticker_id: id, sticker_animated: !!a.sticker.animation_url || !!a.sticker.animations?.length,
        photo_owner_id: 0, photo_id: id, cache_key: 'vk_sticker:' + id, analysis_version: version,
        image_url: image?.url || '', width: image?.width || 0, height: image?.height || 0
      }});
    });
    return items;
  }
  function resolve(rows, sources) {
    const cache = new Map();
    for (const row of rows) {
      if (!['vision_v1', version].includes(row.analysis_version) || !Number.isFinite(Number(row.photo_owner_id)) || !Number.isFinite(Number(row.photo_id))) continue;
      cache.set([row.analysis_version, Number(row.photo_owner_id), Number(row.photo_id)].join(':'), row);
    }
    const results = sources.map(source => {
      const sticker = source.source_type === 'message_sticker', v = sticker ? version : 'vision_v1';
      const row = cache.get([v, Number(source.photo_owner_id), Number(source.photo_id)].join(':'));
      const description = sticker ? clean(row?.description) : String(row?.description || '').trim();
      const hit = !!row && typeof row.description === 'string' && description !== '';
      const result = {...source, analysis_version: v, cache_hit: hit};
      if (hit) Object.assign(result, {vision_status: 'success', vision_description: description,
        content_type: sticker ? 'sticker' : String(row.content_type || 'other').trim(),
        visible_text: String(row.visible_text || '').trim(), vision_error: '', cached_model: row.model || '', cached_analyzed_at: row.analyzed_at || null});
      else if (sticker && !source.image_url) Object.assign(result, {vision_skip: true, vision_status: 'failed',
        vision_description: '', content_type: 'sticker', visible_text: '', vision_error: 'STICKER_PREVIEW_UNAVAILABLE'});
      return result;
    });
    const ready = results.filter(r => r.cache_hit || r.vision_skip).length;
    const mode = ready === 0 ? 'all_miss' : ready === results.length ? 'all_hit' : 'mixed';
    return results.map(json => ({json: {...json, vision_cache_mode: mode}}));
  }
  function normalize(item, source) {
    if (source?.source_type !== 'message_sticker') return item;
    const json = {...item.json, sticker_id: source.sticker_id, sticker_animated: source.sticker_animated, content_type: 'sticker'};
    json.vision_description = json.vision_status === 'success' ? clean(json.vision_description) : '';
    if (!json.vision_description) {json.vision_status = 'failed'; json.vision_error ||= 'STICKER_DESCRIPTION_UNAVAILABLE';}
    return {...item, json};
  }
  function group(photoGroups, inputs) {
    const groups = new Map(photoGroups.map(item => [[item.json.peer_id, item.json.conversation_message_id].join(':'), item]));
    for (const source of inputs) {
      if (source.source_type !== 'message_sticker' || !positive(Number(source.peer_id)) || !positive(Number(source.conversation_message_id))) continue;
      const key = [source.peer_id, source.conversation_message_id].join(':');
      if (!groups.has(key)) groups.set(key, {json: {peer_id: source.peer_id, conversation_message_id: source.conversation_message_id,
        chat_name: source.chat_name, timezone: source.timezone, from_id: source.from_id, message_text: source.message_text,
        vision_attachments: [], vision_failures: [], vision_context: '', vision_status: 'success', photo_count: 0, successful_photo_count: 0, failed_photo_count: 0}});
      const target = groups.get(key).json;
      (target.sticker_visuals ??= []).push({attachment_index: source.attachment_index, sticker_id: source.sticker_id,
        description: source.vision_status === 'success' ? clean(source.vision_description) : '', animated: !!source.sticker_animated});
    }
    return [...groups.values()];
  }
  function enrich(items, groups) {
    const byMessage = new Map(groups.map(g => [[g.peer_id, g.conversation_message_id].join(':'), g.sticker_visuals ?? []]));
    return items.map(item => ({...item, json: {...item.json, messages: (item.json.messages ?? []).map(message => {
      const visuals = byMessage.get([item.json.peer_id, message.conversation_message_id].join(':')) ?? [];
      return {...message, attachments: attachments(message).map((attachment, index) => {
        if (!isSticker(attachment)) return attachment;
        const visual = visuals.find(v => v.attachment_index === index && v.sticker_id === attachment.sticker.sticker_id);
        return visual?.description ? {...attachment, sticker_visual: {description: visual.description, animated: visual.animated}} : attachment;
      })};
    })}}));
  }
  function label(attachment) {
    const description = clean(attachment?.sticker_visual?.description);
    return description ? '[стикер: ' + description + (attachment.sticker_visual.animated ? '; статичное превью анимации' : '') + ']' : '[стикер]';
  }
  return {version, clean, preview, hasStickers, extract, resolve, normalize, group, enrich, label};
}

export const STICKER_VISION_PROMPT = `Опиши только визуально наблюдаемое содержимое VK-стикера на статичном превью.
Не определяй отношение, намерение или эмоции автора сообщения. Переписка не передаётся.
Статичное превью не доказывает движения в анимации. Не угадывай смысл по ID.
Если изображение недоступно, непонятно или неоднозначно, верни uncertain=true и пустое description.
Верни только JSON: {"description":"краткое видимое содержание, до 160 символов","content_type":"sticker","visible_text":"краткий различимый текст или пустая строка","uncertain":false}.`;
