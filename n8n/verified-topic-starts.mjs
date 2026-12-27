// Embedded in existing Code nodes. Starts are proposed by the existing analyzer.
export function verifiedTopicStarts() {
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const timestamp = value => positive(value) && value <= 253402300799;
  const sourceId = value => typeof value === 'string' && /^c\d+_t\d+$/.test(value);
  const exactQuote = (quote, message, explicit) => typeof quote === 'string' &&
    quote.isWellFormed() && /[\p{L}\p{N}]/u.test(quote) &&
    Array.from(quote).length >= (explicit ? 1 : 20) && Array.from(quote).length <= 120 &&
    typeof message?.text === 'string' && message.text.includes(quote);

  const whitespace = text => text.replace(/\s+/gu, ' ').trim();
  function originalQuote(quote, message, explicit) {
    if (exactQuote(quote, message, explicit)) return {quote, recovered: false};
    if (typeof quote !== 'string' || !quote.isWellFormed() || typeof message?.text !== 'string' ||
        !/[\p{L}\p{N}]/u.test(quote) || Array.from(quote).length < (explicit ? 1 : 20) ||
        Array.from(quote).length > 120) return null;
    const needle = whitespace(quote);
    let normalized = '';
    const offsets = [];
    for (const token of message.text.matchAll(/\s+|[^\s]/gu)) {
      const character = /^\s/u.test(token[0]) ? ' ' : token[0];
      normalized += character;
      for (let index = 0; index < character.length; index++) offsets.push({start: token.index, end: token.index + token[0].length});
    }
    const at = normalized.indexOf(needle);
    if (at < 0 || normalized.indexOf(needle, at + 1) >= 0) return null;
    const original = message.text.slice(offsets[at].start, offsets[at + needle.length - 1].end);
    return whitespace(original) === needle ? {quote: original, recovered: true} : null;
  }

  function context(provenance, messages) {
    if (!provenance) return provenance;
    if (provenance.records.length !== messages.length || provenance.records.some((record, index) => messages[index]?.conversation_message_id !== record.cmid)) return null;
    const allowed = new Set(['wall', 'link', 'doc', 'photo', 'video', 'audio', 'audio_message', 'poll', 'sticker', 'graffiti', 'market', 'wall_reply', 'story']);
    return {...provenance, records: provenance.records.map((record, index) => {
      const message = messages[index];
      const sources = (Array.isArray(message.attachments) ? message.attachments : []).flatMap(attachment => {
        const value = attachment?.[attachment.type];
        if (!allowed.has(attachment?.type) || !value || typeof value !== 'object') return [];
        return [{type: attachment.type, texts: [value.text, value.title, value.description, value.caption].filter(text => typeof text === 'string' && text.trim())}];
      });
      return {...record, attachment_sources: sources};
    })};
  }

  function segment(provenance, chunk, rawTopics, topics) {
    if (!provenance || !Array.isArray(rawTopics) || rawTopics.length !== topics.length) return provenance;
    const records = new Map(provenance.records.map(message => [message.cmid, message]));
    for (const [index, topic] of topics.entries()) {
      const raw = rawTopics[index];
      const entry = provenance.by_source_topic[topic.source_topic_id];
      const explicit = Object.hasOwn(raw, 'start_cmid');
      const evidence = Array.isArray(raw.source_message_evidence) ? raw.source_message_evidence : [];
      entry.start = null;
      entry.start_reason = 'no_start_evidence';
      if (typeof raw.continuation !== 'boolean') {
        entry.start_reason = 'invalid_continuation';
        continue;
      }
      const explicitMessage = explicit && positive(raw.start_cmid);
      if (explicit && !explicitMessage && !(raw.continuation && raw.start_cmid === null)) {
        entry.start_reason = raw.start_cmid === null ? 'start_not_established' : 'invalid_start_cmid';
        continue;
      }
      // Legacy responses already requested the earliest substantive current message.
      // A damaged earliest proposal must never be replaced with a later reaction.
      const proposals = explicitMessage ? evidence.filter(item => item?.cmid === raw.start_cmid) : evidence;
      if (!proposals.length || proposals.some(item => !positive(item?.cmid) || !records.has(item.cmid))) continue;
      const earliest = [...proposals].sort((a, b) => records.get(a.cmid).date - records.get(b.cmid).date || a.cmid - b.cmid)[0];
      const message = records.get(earliest.cmid);
      let matched = originalQuote(earliest.quote, message, explicitMessage);
      let kind = 'message';
      if (!matched) {
        for (const source of message.attachment_sources ?? []) {
          for (const text of source.texts) {
            matched = originalQuote(earliest.quote, {text}, explicitMessage);
            if (matched) break;
          }
          if (matched) break;
        }
        if (!matched && explicitMessage && message.attachment_sources?.length && earliest.quote === '') matched = {quote: '', recovered: false};
        if (matched) kind = 'attachment';
      }
      if ((message.forwarded && kind !== 'attachment') || !matched) {
        entry.start_reason = message.forwarded ? 'forwarded_start' : 'start_quote_mismatch';
        continue;
      }
      entry.start = {cmid: earliest.cmid, quote: matched.quote, whitespace_recovered: matched.recovered, explicit: explicitMessage, kind, chunk_number: chunk.chunk_number};
      entry.start_reason = 'candidate';
    }
    return provenance;
  }

  function collect(provenance, segments) {
    if (!provenance) return provenance;
    const messages = segments.flatMap(segment => segment.provenance?.records ?? []);
    const originals = new Map(messages.map(message => [message.cmid, message]));
    for (const entry of Object.values(provenance.by_source_topic)) {
      const start = entry.start;
      if (!start) continue;
      const message = originals.get(start.cmid);
      const attachment = start.kind === 'attachment';
      const texts = attachment ? message?.attachment_sources?.flatMap(source => source.texts) ?? [] : [message?.text ?? ''];
      const valid = attachment && start.explicit && start.quote === '' ? message?.attachment_sources?.length > 0 : texts.some(text => text.includes(start.quote));
      const unique = attachment || messages.filter(record => start.whitespace_recovered ? whitespace(record.text).includes(whitespace(start.quote)) : record.text.includes(start.quote)).length === 1;
      if (!valid || !unique) {
        entry.start = null;
        entry.start_reason = 'ambiguous_start_quote';
        continue;
      }
      // A new explicit start cites the current message's own text, including a
      // substantive resumption. A legacy reply needs a verifiable current parent.
      const reply = message.reply;
      if (!start.explicit && !entry.continuation && !attachment && reply) {
        const parent = originals.get(reply.cmid);
        if (!parent || parent.cmid >= message.cmid || parent.date > message.date ||
            (reply.date !== null && reply.date !== parent.date) ||
            (reply.text !== null && reply.text !== parent.text)) {
          entry.start = null;
          entry.start_reason = 'legacy_reply_start_unverified';
          continue;
        }
      }
      entry.start = {cmid: start.cmid, explicit: start.explicit, kind: start.kind, chunk_number: start.chunk_number};
      entry.start_reason = start.whitespace_recovered ? 'verified_from_whitespace' : 'verified';
    }
    const records = provenance.records.map(({attachment_sources, ...record}) => ({...record, has_attachment: !!attachment_sources?.length}));
    return {...provenance, records, start_evidence_version: 1};
  }

  function resolveStart(topic, digest, releaseTs) {
    const evidence = digest?.topic_time_evidence;
    const scope = evidence?.scope;
    const ids = topic?.source_topic_ids;
    const none = reason => ({reason, message: null});
    if (String(topic?.topic).trim().normalize('NFC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е') === 'еще обсуждали') return none('other_discussed');
    const signature = scope && JSON.stringify([scope.peer_id, scope.after_cmid, scope.max_cmid, scope.message_count, scope.timezone, scope.from_ts, scope.to_ts]);
    if (evidence?.start_evidence_version !== 1 || evidence.kind !== 'vcd43-evidence' ||
        !positive(scope?.peer_id) || !Number.isSafeInteger(scope.after_cmid) || scope.after_cmid < 0 ||
        !positive(scope.max_cmid) || !positive(scope.message_count) || typeof scope.timezone !== 'string' ||
        digest.peer_id !== scope.peer_id || digest.max_cmid !== scope.max_cmid ||
        (digest.total_message_count ?? digest.message_count) !== scope.message_count || digest.timezone !== scope.timezone ||
        typeof evidence.batch_key !== 'string' || evidence.batch_key.length >= 512 ||
        !evidence.batch_key.endsWith('|' + signature) || digest.time_batch_key !== evidence.batch_key ||
        !timestamp(releaseTs) || !timestamp(evidence.release_ts) || evidence.release_ts > releaseTs ||
        !Array.isArray(evidence.records) || evidence.records.length !== scope.message_count ||
        evidence.records.some(message => !positive(message.cmid) || message.peer_id !== scope.peer_id ||
          message.cmid <= scope.after_cmid || message.cmid > scope.max_cmid || !timestamp(message.date) ||
          (scope.from_ts !== null && (!timestamp(scope.from_ts) || message.date < scope.from_ts)) ||
          (scope.to_ts !== null && (!timestamp(scope.to_ts) || message.date >= scope.to_ts))) ||
        new Set(evidence.records.map(message => message.cmid)).size !== evidence.records.length ||
        !Array.isArray(ids) || !ids.length || ids.some(id => !sourceId(id)) || new Set(ids).size !== ids.length) return none('invalid_scope');
    const records = new Map(evidence.records.map(message => [message.cmid, message]));
    const entries = ids.map(id => evidence.by_source_topic?.[id]);
    if (entries.some(entry => !entry || typeof entry.continuation !== 'boolean')) return none('missing_source_topic');
    const starts = entries.filter(entry => entry.start).map(entry => ({...entry.start, continuation: entry.continuation}));
    if (!starts.length) return none(entries.every(entry => entry.continuation) ? 'continuations_only' : 'no_verified_start');
    if (starts.some(start => !positive(start.cmid) || !positive(start.chunk_number) ||
        typeof start.explicit !== 'boolean' || !records.has(start.cmid) ||
        (start.kind === 'attachment' ? records.get(start.cmid).has_attachment !== true : records.get(start.cmid).forwarded))) return none('invalid_start');
    starts.sort((a, b) => records.get(a.cmid).date - records.get(b.cmid).date || a.cmid - b.cmid);
    let earliest = starts[0];
    const chunkNumber = id => Number(/^c(\d+)_/.exec(id)[1]);
    if (!earliest.continuation && entries.some((entry, index) => !entry.start && entry.continuation === false &&
        chunkNumber(ids[index]) <= earliest.chunk_number)) {
      earliest = starts.find(start => start.continuation);
      if (!earliest) return none('earlier_start_unverified');
    }
    const message = records.get(earliest.cmid);
    if (message.date > evidence.release_ts) return none('future_start');
    // Final/Repair associates these sources with the final topic. A reply edge
    // between them is not required to use its earliest verified beginning.
    return {reason: earliest.continuation ? 'first_verified_continuation' : earliest.kind === 'attachment' ? 'verified_attachment' : 'verified', message};
  }

  function first(topic, digest, releaseTs) {
    try { return resolveStart(topic, digest, releaseTs); }
    catch { return {reason: 'invalid_scope', message: null}; }
  }

  function label(topic, digest, releaseTs, legacy) {
    if (digest?.topic_time_evidence?.start_evidence_version !== 1) return legacy.label(topic, digest, releaseTs);
    const message = first(topic, digest, releaseTs).message;
    if (!message) return '';
    try {
      const parts = date => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: digest.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(date * 1000)).map(part => [part.type, part.value]));
      const start = parts(message.date), release = parts(releaseTs);
      return (['year', 'month', 'day'].every(key => start[key] === release[key]) ? '' : start.day + '.' + start.month + ' ') + start.hour + ':' + start.minute;
    } catch { return ''; }
  }
  return {context, segment, collect, first, label};
}

export const TOPIC_START_RULES = `НАЧАЛО ТЕМЫ (VCD-43)
В том же JSON для каждой темы верни start_cmid — точный целочисленный CMID содержательного CURRENT_MESSAGE, которым эта тема началась в текущем SEGMENT. Если исходное начало неизвестно, укажи первое содержательное CURRENT_MESSAGE с подтверждённым продолжением этой темы. Если такого источника нет, верни null.
Определяй конкретную реплику, а не первое сообщение автора или границу сегмента. continuation=false при неопределённости не доказывает начало.
При start_cmid != null source_message_evidence должна содержать цитату собственного текста именно этого CURRENT_MESSAGE. Выбирай один точный непрерывный фрагмент до 120 символов. При коротком исходном сообщении допускается весь его содержательный текст короче 20 символов. Для многострочного сообщения выбирай фрагмент одной строки, не заменяй переводы строк пробелами.
Если тема открыта вложением, start_cmid указывает на содержащее его актуальное сообщение. Цитируй реальный текст или заголовок вложения, если они есть. Для изображения или другого вложения без исходного текста допускается quote=""; не выдумывай цитату из Vision. Дата самого вложения не является временем его публикации в беседе.
Для continuation=true сохраняй прежний смысл продолжения и указывай первое подтверждённое актуальное сообщение этого продолжения. Содержательное возобновление старого разговора может быть новым началом по собственному тексту актуальной реплики. Не выбирай исторический reply/forward или overlap вместо актуального CURRENT_MESSAGE. Короткие общие реакции и неоднозначные источники оставляй с start_cmid=null.
Сохраняй все прежние правила содержания, группировки, topic_starter и continuation. Время и timezone не возвращай. Метаданные начала не меняют содержание темы.`;
