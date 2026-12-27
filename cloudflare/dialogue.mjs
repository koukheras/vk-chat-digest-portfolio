const HELP = 'digest — выбрать чат и период; confirm — запустить только показанный preview; cancel — отменить настройку; status — состояние запроса; help — эта справка. До confirm генерация не начинается. Для смены чата: digest; для смены периода: period или новая дата/диапазон. Время — в часовом поясе чата; конец диапазона не включён.';
export const SESSION_TTL_SECONDS = 1800;
export function settings(env) {
  const peer = Number(env.MANUAL_CONTROL_PEER_ID);
  const ids = value => String(value || '').split(',').map(x => Number(x.trim())).filter(x => Number.isSafeInteger(x) && x > 0);
  const users = ids(env.MANUAL_ALLOWED_USER_IDS);
  const members = ids(env.MANUAL_ALLOWED_MEMBER_IDS || env.MANUAL_ALLOWED_USER_IDS);
  const community = Number(env.MANUAL_COMMUNITY_ID);
  return { enabled: env.MANUAL_ENABLED === 'true' && Number.isSafeInteger(peer) && peer >= __RUNTIME_CHAT_002__ && users.length > 0 && Number.isSafeInteger(community) && community > 0,
    generationEnabled: env.MANUAL_GENERATION_ENABLED === 'true',
    peer, users, members, community };
}
export function authorized(data, env) {
  const s = settings(env); const m = data?.object?.message;
  return s.enabled && data?.type === 'message_new' && env.VK_CALLBACK_SECRET && data.secret === env.VK_CALLBACK_SECRET && Number(data.group_id) === s.community &&
    Number(m?.peer_id) === s.peer && s.users.includes(Number(m?.from_id)) && Number(m?.from_id) > 0 &&
    Number.isSafeInteger(Number(m?.conversation_message_id)) && Number(m.conversation_message_id) > 0 && !m.out;
}
export function localParts(ts, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23' }).formatToParts(new Date(ts*1000)).map(x=>[x.type,x.value]));
  return [p.year,p.month,p.day,p.hour,p.minute,p.second].map(Number);
}
export function localTimestamp(y, m, d, h, min, zone) {
  const wall = Date.UTC(y,m-1,d,h,min)/1000;
  const dt = new Date(wall*1000);
  if (dt.getUTCFullYear()!==y || dt.getUTCMonth()!==m-1 || dt.getUTCDate()!==d || h>23 || min>59) throw new Error('Некорректная дата или время.');
  // Discover real offsets around the date. Reject nonexistent/ambiguous DST wall time.
  const offsets = new Set();
  for (const delta of [-172800,-86400,0,86400,172800]) {
    const t=wall+delta, p=localParts(t,zone);
    offsets.add(Date.UTC(p[0],p[1]-1,p[2],p[3],p[4],p[5])/1000-t);
  }
  const candidates=[...offsets].map(o=>wall-o).filter(t=>localParts(t,zone).slice(0,5).every((v,i)=>v===[y,m,d,h,min][i]));
  if(candidates.length!==1) throw new Error('Это локальное время неоднозначно или отсутствует из-за перевода часов. Укажите другое время.');
  return candidates[0];
}
function parseWall(text, zone) {
  const m=text.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}):?(\d{2}))?$/);
  if(!m) throw new Error('Формат: ДД.ММ.ГГГГ ЧЧ:ММ (или ЧЧММ).');
  return localTimestamp(+m[3],+m[2],+m[1],+(m[4]||0),+(m[5]||0),zone);
}
function nextDay(ts,zone,shift=1) {
  const p=localParts(ts,zone), d=new Date(Date.UTC(p[0],p[1]-1,p[2]+shift));
  return localTimestamp(d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate(),0,0,zone);
}
export function parsePeriod(text, zone, now) {
  const t=text.trim().toLowerCase(); const p=localParts(now,zone);
  const midnight=localTimestamp(p[0],p[1],p[2],0,0,zone);
  let from,to;
  if(t==='1'||t==='сегодня') [from,to]=[midnight,now];
  else if(t==='2'||t==='вчера') [from,to]=[nextDay(midnight,zone,-1),midnight];
  else if(t==='3'||t==='последние 24 часа') [from,to]=[now-86400,now];
  else {
    const range=t.split(/\s*[—–]\s*|\s+-\s+|\s+\.\.\s+/);
    if(range.length===2) [from,to]=range.map(x=>parseWall(x,zone));
    else {from=parseWall(t,zone); to=nextDay(from,zone);}
  }
  if(from>=to) throw new Error('Начало должно быть раньше конца.');
  if(to>now) throw new Error('Конец периода находится в будущем. Для текущего дня выберите «Сегодня» или укажите прошедшее время.');
  return {from_ts:from,to_ts:to};
}
export function periodLabel(from,to,zone) {
  const f=t=>new Intl.DateTimeFormat('ru-RU',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(t*1000));
  return `${f(from)} — ${f(to)} (${zone}; конец не включён)`;
}
export function previewReply(preview) {
  return `Дайджест:\nЧат: ${preview.chat.chat_name}\nПериод: ${periodLabel(preview.from_ts,preview.to_ts,preview.chat.timezone)}\nСообщений: ${preview.expected_count}\n\nКоманды:\nconfirm — запустить генерацию\ncancel — отменить запрос\n\nПодтверждение действует 30 минут. Новая дата/диапазон изменит preview; digest — сменить чат.`;
}
export function transition({text,session,chats,busy,last,now,controlPeer}) {
  const command=String(text||'').trim().replace(/^\//,'').toLowerCase();
  const valid=chats.filter(c=>Number.isSafeInteger(Number(c.peer_id)) && Number(c.peer_id)>=__RUNTIME_CHAT_002__ && Number(c.peer_id)!==controlPeer && c.listen_enabled===true && c.chat_name && c.timezone);
  if(command==='help') return {reply:HELP,session};
  const labels={queued:'принят',running:'анализируется',sending:'отправляется',completed:'отправка принята VK (не отметка о прочтении)',no_messages:'сообщений нет',rejected_volume:'превышен лимит объёма',failed:'ошибка'};
  if(command==='status') return {reply:busy ? `Запрос ${busy.job_id}: ${labels[busy.status]||busy.status}.` : last ? `Последний запрос ${last.job_id}: ${labels[last.status]||last.status}${last.error ? '. '+last.error : ''}.` : 'Запросов пока нет. Напишите digest.',session};
  if(command==='cancel') return {reply:'Настройка отменена.'+(busy?' Уже запущенный дайджест продолжает обрабатываться.':''),session:null};
  if(command==='digest') {
    if(busy) return {reply:`Уже выполняется запрос ${busy.job_id}. Состояние: status.`,session};
    if(!valid.length) return {reply:'Нет доступных исходных чатов. Проверьте vk_chat_config.',session:null};
    return {reply:'Для какого чата сформировать дайджест?\n'+valid.map((c,i)=>`${i+1}. ${c.chat_name}`).join('\n')+'\nОтветьте номером или точным названием. cancel — отменить.', session:{step:'chat',chats:valid.map(c=>({peer_id:Number(c.peer_id),chat_name:c.chat_name,timezone:c.timezone}))}};
  }
  if(command==='confirm') {
    if(!session || session.step!=='preview' || !Number.isSafeInteger(session.expires_at) || session.expires_at<=now) return {reply:'Нет действующего preview: запрос отменён или срок подтверждения истёк. Начните с digest.',session:null};
    if(!valid.some(c=>Number(c.peer_id)===session.chat.peer_id && c.chat_name===session.chat.chat_name && c.timezone===session.chat.timezone)) return {reply:'Настройки исходного чата изменились. Выберите чат и период заново: digest.',session:null};
    if(busy) return {reply:`Уже выполняется запрос ${busy.job_id}.`,session};
    return {confirm:session,session};
  }
  if(!session) return {reply:'Напишите digest, чтобы начать. '+HELP,session:null};
  if(session.step==='chat') {
    const candidates=session.chats.filter(c=>valid.some(v=>Number(v.peer_id)===c.peer_id));
    const idx=/^\d+$/.test(command)?Number(command)-1:-1;
    const chat=idx>=0 ? session.chats[idx] : candidates.find(c=>c.chat_name.toLowerCase()===command);
    if(!chat || !candidates.some(c=>c.peer_id===chat.peer_id)) return {reply:'Выберите доступный чат по номеру или точному названию.',session};
    return {reply:`За какой период? Часовой пояс: ${chat.timezone}\n1. Сегодня\n2. Вчера\n3. Последние 24 часа\n4. Конкретная дата\n5. Произвольный диапазон\nОтветьте номером или сразу введите дату / диапазон.`,session:{step:'period',chat}};
  }
  if(!['period','preview'].includes(session.step)) return {reply:'Начните настройку заново: digest.',session:null};
  if(!valid.some(c=>Number(c.peer_id)===session.chat.peer_id)) return {reply:'Этот чат больше недоступен. Начните с digest.',session:null};
  const periodSession={step:'period',chat:session.chat};
  if(command==='period') return {reply:'Выберите период: 1 Сегодня / 2 Вчера / 3 Последние 24 часа / 4 Дата / 5 Диапазон. Прежнее подтверждение отменено.',session:periodSession};
  if(command==='4'||command==='конкретная дата') return {reply:'Введите дату: 20.10.2026. Будут взяты все сутки по часовому поясу чата.',session:periodSession};
  if(command==='5'||command==='произвольный диапазон') return {reply:'Введите диапазон: 20.10.2026 0900 — 21.10.2026 1800. Начало включено, конец исключён.',session:periodSession};
  try {
    const period=parsePeriod(command,session.chat.timezone,now);
    if(busy) return {reply:`Уже выполняется запрос ${busy.job_id}.`,session};
    return {preview:{...session.chat,...period},session:periodSession};
  } catch(e) {return {reply:e.message,session:periodSession};}
}
