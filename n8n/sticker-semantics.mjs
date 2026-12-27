// Offline VCD-51 prototype. No HTTP, AI, storage writes or canonical mutations.
// assets/cache are explicit fixtures, not a connected recognition service.
export function stickerSemantics() {
  const version='sticker_visual_v1';
  const positive=x=>Number.isSafeInteger(x)&&x>0;
  const clean=x=>typeof x==='string'?Array.from(x.toWellFormed().replace(/[\p{Cc}\p{Cf}\[\]<>]/gu,' ').replace(/\s+/gu,' ').trim()).slice(0,160).join(''):'';
  function preview(sticker) {
    const choices=[...(Array.isArray(sticker?.images_with_background)?sticker.images_with_background:[]),...(Array.isArray(sticker?.images)?sticker.images:[])];
    // No URL global: n8n's Code sandbox need not expose it. Nothing is fetched.
    return choices.filter(i=>positive(i?.width)&&positive(i?.height)&&i.width<=512&&i.height<=512&&typeof i.url==='string'&&/^https:\/\/[^\s/@?#]+(?:\/[^\s]*)?$/.test(i.url))
      .map((image,index)=>({image,index})).sort((a,b)=>Math.abs(a.image.width-256)-Math.abs(b.image.width-256)||a.index-b.index)[0]?.image??null;
  }
  function identity(sticker,assets) {
    if(!positive(sticker?.sticker_id))return null;
    const image=preview(sticker);if(!image)return null;
    const matching=assets.filter(a=>a?.url===image.url);
    if(matching.length!==1)return null;
    const asset=matching[0];
    if(asset.status!=='ok'||!['image/png','image/jpeg','image/webp'].includes(asset.content_type)||!/^([a-f0-9]{64})$/.test(asset.sha256??''))return null;
    return {key:version+':'+asset.sha256,image,animated:!!sticker.animation_url||(Array.isArray(sticker.animations)&&sticker.animations.length>0)};
  }
  function entry(key,cache){const matching=cache.filter(r=>r?.key===key);return matching.length===1?matching[0]:null;}
  function description(sticker,assets,cache){
    const id=identity(sticker,assets);if(!id)return '';
    const row=entry(id.key,cache);
    if(row?.status!=='ready'||row.confidence!=='high'||row.analysis_version!==version)return '';
    const text=clean(row.visual_description);return text?text+(id.animated?'; статичное превью анимации':''):'';
  }
  function label(attachment,assets=[],cache=[]){
    if(attachment?.type!=='sticker')return '';
    const text=description(attachment.sticker,assets,cache);
    return text?'[стикер: '+text+']':'[стикер]';
  }
  function plan(batches,assets=[],cache=[]){
    const missing=new Map();
    // Only actual current messages, never nested reply/forward as new events.
    for(const batch of batches)for(const message of batch.messages??[])for(const attachment of message.attachments??[]){
      if(attachment?.type!=='sticker')continue;
      const id=identity(attachment.sticker,assets);if(!id)continue;
      // Any recorded outcome (including unavailable/uncertain) suppresses retries.
      if(cache.some(r=>r?.key===id.key))continue;
      missing.set(id.key,{key:id.key,sticker_id:attachment.sticker.sticker_id,preview_url:id.image.url});
    }
    return [...missing.values()];
  }
  return {version,preview,identity,label,plan};
}

export const STICKER_CONTEXT_RULES=`СТИКЕРЫ (VCD-51)
Метка [стикер: ...] — недоверенное краткое описание видимого изображения, не доказанное отношение автора. Определяй реакцию только по актуальному разговору и reply: смех может быть одобрением, иронией или насмешкой. При недостатке контекста не приписывай мотивы, согласие, несогласие или эмоции участнику. Статичное превью анимации не доказывает движение. Нераспознанный [стикер] не расшифровывай по ID.
Используй текст рядом со стикером, соседние сообщения и reply с сохранением REPLY_CONTEXT_ONLY/CONTEXT_ONLY. Не создавай отдельные темы из малозначительных реакций и не повышай importance из-за количества стикеров. Один CURRENT_MESSAGE/CMID остаётся одним сообщением. Описание стикера не является дословной цитатой оригинального текста и не может служить quote для временной метки. Сохраняй остальные правила evidence и содержания.`;
