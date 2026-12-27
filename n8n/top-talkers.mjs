// Pure deterministic logic embedded in the optional Scheduled Code nodes.
export function topTalkers() {
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const cleanName = value => Array.from(String(value ?? '').toWellFormed()
    .replace(/[\p{Cc}\p{Cf}\[\]|<>]/gu, ' ').replace(/\s+/gu, ' ').trim()).slice(0, 100).join('');
  const parseArray = value => {
    if (typeof value === 'string') value = JSON.parse(value);
    if (!Array.isArray(value)) throw new Error('INVALID_MESSAGE_CONTENT');
    return value;
  };
  function prepare(context, batch, source, config, users) {
    const base = {peer_id: context?.peer_id, max_cmid: context?.max_cmid,
      top_talkers_stage: 'prepare', top_talkers_status: 'skipped', top_talkers_code: 'INVALID_RELEASE_CONTEXT',
      top_talkers_proceed: false, top_talkers_total: 0, top_talkers_entries: [],
      top_talkers_message: '', top_talkers_random_id: 0, automatic_retry: false};
    const skip = code => ({...base, top_talkers_code: code});
    try {
      const peer = context?.peer_id, max = context?.max_cmid;
      if (!positive(peer) || peer <= __RUNTIME_CHAT_002__ || !positive(max)) return skip('INVALID_RELEASE_CONTEXT');
      if (config?.peer_id !== peer) return skip('CHAT_CONFIG_UNAVAILABLE');
      const flag = config.top_talkers_enabled;
      if (flag === false) return skip('FEATURE_DISABLED');
      if (flag !== undefined && flag !== null && flag !== true) return skip('INVALID_FEATURE_FLAG');
      if (batch?.peer_id !== peer || batch.max_cmid !== max || !Array.isArray(batch.messages)) return skip('BATCH_CONTEXT_UNAVAILABLE');
      if (!positive(batch.message_count) || batch.messages.length !== batch.message_count) return skip('INCOMPLETE_BATCH');
      if (batch.message_count < 200) return skip('BELOW_THRESHOLD');
      const after = batch.source_after_cmid;
      if (!Number.isSafeInteger(after) || after < 0 || after >= max || batch.source_has_more !== false ||
          source?.peer_id !== peer || source.after_cmid !== after || source.next_after_cmid !== max ||
          source.has_more !== false || !Array.isArray(source.messages) ||
          source.message_count !== source.messages.length || source.total_loaded !== source.messages.length ||
          source.messages.length !== batch.messages.length || !positive(source.pages_loaded)) return skip('INCOMPLETE_BATCH');
      const originals = new Map(), counts = new Map();
      for (const row of source.messages) {
        const cmid = row?.conversation_message_id;
        if (row?.peer_id !== peer || !positive(cmid) || cmid <= after || cmid > max) return skip('INVALID_BATCH_SCOPE');
        const attachments = parseArray(row.attachments_json ?? row.attachments ?? []);
        const forwards = parseArray(row.fwd_json ?? row.fwd_messages ?? []);
        const signature = JSON.stringify([row.from_id, row.date, row.text, attachments, forwards, row.action ?? null, row.out ?? null]);
        if (originals.has(cmid)) {
          if (originals.get(cmid) !== signature) return skip('CONFLICTING_DUPLICATE_CMID');
          continue;
        }
        originals.set(cmid, signature);
        if (!positive(row.from_id) || row.out === true || row.out === 1 || row.action || row.is_service === true) continue;
        if (attachments.some(item => ['call', 'group_call_in_progress'].includes(item?.type))) continue;
        if (!(typeof row.text === 'string' && row.text.trim()) && !attachments.length && !forwards.length) continue;
        counts.set(row.from_id, (counts.get(row.from_id) ?? 0) + 1);
      }
      base.top_talkers_total = [...counts.values()].reduce((a, b) => a + b, 0);
      if (base.top_talkers_total < 200) return skip('BELOW_THRESHOLD');
      if (!Array.isArray(users)) return skip('AUTHOR_NAMES_UNAVAILABLE');
      const names = new Map();
      for (const user of users) {
        if (!positive(user?.id)) continue;
        const name = cleanName([user.first_name, user.last_name].filter(value => typeof value === 'string').join(' '));
        if (names.has(user.id) && names.get(user.id) !== name) return skip('AMBIGUOUS_AUTHOR_NAME');
        names.set(user.id, name);
      }
      const entries = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 5)
        .map(([from_id, count]) => ({from_id, count, name: names.get(from_id)}));
      if (entries.some(entry => !entry.name)) return skip('AUTHOR_NAMES_UNAVAILABLE');
      const noun = n => n % 100 >= 11 && n % 100 <= 14 ? 'сообщений' : n % 10 === 1 ? 'сообщение' : n % 10 >= 2 && n % 10 <= 4 ? 'сообщения' : 'сообщений';
      const text = '🗣 Главные балаболы дня\n\n' + entries.map((entry, index) => `${index + 1}. ${entry.name} — ${entry.count} ${noun(entry.count)}`).join('\n');
      if (!text.isWellFormed() || text.length > 4096) return skip('INVALID_OUTPUT');
      let hash = 2166136261;
      for (const char of peer + ':' + after + ':' + max + ':top-talkers-v1') {hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619);}
      return {...base, top_talkers_status: 'prepared', top_talkers_code: 'READY', top_talkers_proceed: true,
        top_talkers_entries: entries, top_talkers_message: text, top_talkers_random_id: ((hash >>> 0) & 0x7fffffff) || 1,
        top_talkers_period: {after_cmid: after, max_cmid: max, timezone: batch.timezone}, top_talkers_pages: source.pages_loaded};
    } catch { return skip('PREPARATION_ERROR'); }
  }
  function diagnostic(input, context) {
    const base = {peer_id: context?.peer_id ?? null, max_cmid: context?.max_cmid ?? null,
      top_talkers_stage: 'prepare', top_talkers_status: context?.top_talkers_status ?? 'skipped',
      top_talkers_code: context?.top_talkers_code ?? 'CONTEXT_UNAVAILABLE', top_talkers_total: context?.top_talkers_total ?? 0,
      top_talkers_random_id: context?.top_talkers_random_id ?? 0, top_talkers_request_count: 0,
      top_talkers_accepted: false, top_talkers_message_id: null, top_talkers_response_zero: false, automatic_retry: false};
    if (input?.top_talkers_stage === 'prepare') return base;
    const fail = code => ({...base, top_talkers_stage: 'vk_send', top_talkers_status: 'unknown', top_talkers_code: code, top_talkers_request_count: 1});
    try {
      if (context?.top_talkers_proceed !== true || !positive(context.peer_id) || !positive(context.max_cmid)) return fail('CONTEXT_UNAVAILABLE');
      const hasError = value => value && typeof value === 'object' && value.error !== undefined && value.error !== null;
      if (hasError(input)) return fail('HTTP_OR_TRANSPORT_ERROR');
      const envelope = ['statusCode', 'headers', 'data', 'body'].some(key => Object.hasOwn(input, key));
      if (envelope && Number(input.statusCode) !== 200) return fail('HTTP_OR_TRANSPORT_ERROR');
      let body = Object.hasOwn(input, 'data') ? input.data : Object.hasOwn(input, 'body') ? input.body : envelope ? null : input;
      if (typeof body === 'string') body = JSON.parse(body);
      if (hasError(body) || hasError(body?.response)) return {...fail('VK_API_ERROR'), top_talkers_status: 'failed'};
      if (!body || !Number.isSafeInteger(body.response) || body.response < 0) return fail('SEND_UNKNOWN');
      return {...base, top_talkers_stage: 'vk_send', top_talkers_status: 'sent', top_talkers_code: 'API_ACCEPTED', top_talkers_request_count: 1,
        top_talkers_accepted: true, top_talkers_message_id: body.response > 0 ? body.response : null, top_talkers_response_zero: body.response === 0};
    } catch {return fail('SEND_UNKNOWN');}
  }
  return {prepare, diagnostic};
}

export const prepareTopTalkersCode = topTalkers.toString() + String.raw`
const tools = topTalkers(), context = $json || {};
function unique(name, matches) {
  try { const rows = $(name).all().map(item => item?.json).filter(matches); return rows.length === 1 ? rows[0] : null; }
  catch { return null; }
}
const same = value => value?.peer_id === context.peer_id && value?.max_cmid === context.max_cmid;
const batch = unique('Prepare Digest Batch', same);
const source = unique('Accumulate Cloudflare Page', value => value?.peer_id === context.peer_id && value?.next_after_cmid === context.max_cmid);
const config = unique('Process Chats', value => value?.peer_id === context.peer_id);
let users = null;
try { users = $('VK — Resolve Authors').all().flatMap(item => Array.isArray(item.json?.response) ? item.json.response : []); } catch {}
return [{json: tools.prepare(context, batch, source, config, users)}];
`;

export const topTalkersDiagnosticCode = topTalkers.toString() + String.raw`
const input = $json || {};
let context = input;
if (input.top_talkers_stage !== 'prepare') {
  try { context = $('Prepare Top Talkers').item.json; } catch { context = null; }
}
return [{json: topTalkers().diagnostic(input, context)}];
`;
