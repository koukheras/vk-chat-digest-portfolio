import { authorized, settings, transition, previewReply, SESSION_TTL_SECONDS, periodLabel } from './dialogue.mjs';
import { prepareDelivery, acknowledgeDelivery, receiptMap, uncertain } from './delivery.mjs';
import { normalizeManualFailure } from '../n8n/manual-failure.mjs';
import {manualChats} from './manual-chat-config.mjs';
import {checkControlAudience,sendWorkerReply} from './manual-ui.mjs';

const nowSeconds=()=>Math.floor(Date.now()/1000);
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const get=(db,sql,...args)=>stmt(db,sql,...args).first();
const all=async(db,sql,...args)=>(await stmt(db,sql,...args).all()).results;
const run=(db,sql,...args)=>stmt(db,sql,...args).run();
const ensure=(value,message,status=400)=>{if(!value){const e=new Error(message);e.status=status;throw e;}};
const safeInt=(v,min=0)=>Number.isSafeInteger(Number(v))&&Number(v)>=min;
function owned(job,b,env) {
  ensure(job && job.execution_id===String(b.execution_id) && job.destination_peer_id===settings(env).peer,'Job ownership mismatch',409);
  return job;
}
function wireOutbox(row) {
  return {outbox_id:row.id,random_id:-row.id,destination_peer_id:row.destination_peer_id,vk_message:row.text,part_number:row.part_no,job_id:row.job_id};
}
async function outbox(db,key,text,env,{eventKey=null,jobId=null,part=null}={}) {
  await run(db,'INSERT OR IGNORE INTO vk_manual_outbox(dedupe_key,event_key,job_id,part_no,destination_peer_id,text) VALUES(?,?,?,?,?,?)',key,eventKey,jobId,part,settings(env).peer,text);
  return wireOutbox(await get(db,'SELECT * FROM vk_manual_outbox WHERE dedupe_key=?',key));
}
export async function dispatchCallback(data,env,ctx) {
  if(!authorized(data,env)) return false;
  const m=data.object.message, key=`vk:${data.group_id}:${m.peer_id}:${m.conversation_message_id}`;
  const token=crypto.randomUUID();
  const r=await run(env.DB,"INSERT OR IGNORE INTO vk_manual_events(event_key,callback_id,peer_id,user_id,cmid,text,received_at,state,response_json) VALUES(?,?,?,?,?,?,?,'dispatched',?)",key,String(data.event_id||''),Number(m.peer_id),Number(m.from_id),Number(m.conversation_message_id),String(m.text||'').slice(0,2000),nowSeconds(),JSON.stringify({dispatch_token:token,command_protocol:4}));
  // Dedupe/delivery receipt, not a queue. Handle UI locally; only a confirmed
  // nonempty job can invoke the webhook. Duplicate callbacks do neither.
  if(r.meta?.changes===1) {
    const s=settings(env);
    ctx.waitUntil(handleWorkerCommand(env,{command_protocol:4,event_key:key,dispatch_token:token,text:String(m.text||'').slice(0,2000),cmid:Number(m.conversation_message_id),user_id:Number(m.from_id),destination_peer_id:s.peer,allowed_member_ids:s.members,community_id:s.community}));
  }
  return r.meta?.changes===1;
}
async function handleWorkerCommand(env,command) {
  const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB;
  const local={...command,execution_id:'worker:'+command.event_key,chats:manualChats};
  try {
    await checkControlAudience(env);
    const response=await processCommand(db,local,env);
    const ack=await sendWorkerReply(db,{...response,execution_id:local.execution_id},env);
    if(ack.accepted===true && response.confirmed===true && response.job_id) {
      const job=await get(db,'SELECT status FROM vk_manual_jobs WHERE job_id=?',response.job_id);
      if(job?.status==='queued')await signal(env,{...command,confirmed:true,job_id:response.job_id});
    }
  }catch {
    try {
      const failure=await fail(db,{...local,failure:{node:'Worker Manual UI',code:'MANUAL_UI_FAILED',message:'Manual interface failed; inspect configuration or delivery status'}},env);
      if(failure.notify){await checkControlAudience(env);await sendWorkerReply(db,{...failure,execution_id:local.execution_id},env);}
    }catch{/* Fail closed if audience, secret or storage cannot be verified. */}
  }
}
async function signal(env,command) {
  try {
    const url=new URL(env.N8N_MANUAL_WEBHOOK_URL);
    ensure(url.protocol==='https:' && url.hostname==='__RUNTIME_HOST_003__' && url.pathname==='/webhook/__RUNTIME_ROUTE_001__','Invalid webhook configuration');
    const response=await fetch(url,{method:'POST',redirect:'manual',headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.DIGEST_API_TOKEN}`},body:JSON.stringify(command),signal:AbortSignal.timeout(5000)});
    ensure(response.ok,'Webhook unavailable');
  } catch {
    const owner='worker:'+command.event_key;
    const r=await run(env.DB,"UPDATE vk_manual_jobs SET status='failed',updated_at=? WHERE job_id=? AND status='queued' AND execution_id=?",nowSeconds(),command.job_id,owner);
    if(r.meta?.changes===1){
      const notice=await fail(env.DB,{execution_id:owner,failure:{node:'Worker n8n Webhook',code:'MANUAL_WEBHOOK_UNAVAILABLE',message:'n8n webhook unavailable or ACK unknown; start a new request manually'}},env);
      if(notice.notify){await checkControlAudience(env);await sendWorkerReply(env.DB,{...notice,execution_id:owner},env);}
    }
  }
}
async function directEvent(db,b,env) {
  ensure(typeof b.execution_id==='string' && b.execution_id.length>0,'execution_id required');
  ensure(typeof b.event_key==='string' && typeof b.dispatch_token==='string','Direct command required',409);
  const event=await get(db,'SELECT * FROM vk_manual_events WHERE event_key=?',b.event_key),s=settings(env);
  const doc=JSON.parse(event?.response_json||'{}');
  ensure(event && [3,4].includes(doc.command_protocol) && doc.dispatch_token===b.dispatch_token,'Invalid direct command',409);
  if(doc.command_protocol===4)ensure(b.execution_id==='worker:'+event.event_key,'UI is handled only by Worker',409);
  ensure(event.peer_id===s.peer && s.users.includes(event.user_id),'User revoked or destination mismatch',403);
  if(event.execution_id) return event.execution_id===b.execution_id?event:null;
  ensure(event.state==='dispatched','Command is no longer available; repeat manually',409);
  const r=await run(db,"UPDATE vk_manual_events SET state='processing',execution_id=?,claimed_at=? WHERE event_key=? AND state='dispatched' AND execution_id IS NULL",b.execution_id,nowSeconds(),event.event_key);
  return r.meta?.changes===1?{...event,state:'processing',execution_id:b.execution_id}:null;
}
async function snapshot(db,peer,from,to,cmid=null) {
  const invalid=await get(db,"SELECT COUNT(*) AS n FROM vk_chat_messages WHERE peer_id=? AND (date IS NULL OR typeof(date)<>'integer' OR date<0)",peer);
  ensure(invalid.n===0,'История содержит сообщения без корректной даты; полный период не гарантирован.',409);
  return get(db,'SELECT COUNT(*) AS total_count, COALESCE(MAX(conversation_message_id),0) AS snapshot_cmid FROM vk_chat_messages WHERE peer_id=? AND date>=? AND date<? AND conversation_message_id<=?',peer,from,to,cmid ?? Number.MAX_SAFE_INTEGER);
}
export async function rangePage(db,query) {
  for(const key of ['peer_id','from','to']) ensure(/^\d+$/.test(query.get(key)||'')&&safeInt(query.get(key)),`Invalid ${key}`);
  const peer=Number(query.get('peer_id')), from=Number(query.get('from')),to=Number(query.get('to'));
  ensure(peer>=__RUNTIME_CHAT_002__ && from<to,'Invalid range');
  for(const key of ['snapshot_cmid','after_date','after_cmid','limit']) if(query.has(key)) ensure(/^\d+$/.test(query.get(key))&&safeInt(query.get(key)),`Invalid ${key}`);
  const limit=Math.min(1000,Number(query.get('limit')||500)); ensure(limit>=1,'Invalid limit');
  const meta=await snapshot(db,peer,from,to,query.has('snapshot_cmid')?Number(query.get('snapshot_cmid')):null);
  // Keep the originally supplied watermark, even on an empty snapshot.
  const watermark=query.has('snapshot_cmid')?Number(query.get('snapshot_cmid')):meta.snapshot_cmid;
  const afterDate=Number(query.get('after_date')||0),afterCmid=Number(query.get('after_cmid')||0);
  ensure(afterDate===0 || (afterDate>=from && afterDate<to),'Cursor outside range');
  const rows=await all(db,'SELECT * FROM vk_chat_messages WHERE peer_id=? AND date>=? AND date<? AND conversation_message_id<=? AND (date>? OR (date=? AND conversation_message_id>?)) ORDER BY date,conversation_message_id LIMIT ?',peer,from,to,watermark,afterDate,afterDate,afterCmid,limit+1);
  const messages=rows.slice(0,limit), last=messages.at(-1);
  return {ok:true,peer_id:peer,from,to,snapshot_cmid:watermark,total_count:meta.total_count,messages,count:messages.length,has_more:rows.length>limit,next_date:last?.date??afterDate,next_cmid:last?.conversation_message_id??afterCmid};
}
async function processCommand(db,b,env) {
  const event=await directEvent(db,b,env);
  if(!event) return {ok:true,accepted:false,duplicate:true};
  ensure(event?.execution_id===String(b.execution_id) && ['processing','prepared'].includes(event.state),'Event ownership mismatch',409);
  const s=settings(env), now=nowSeconds();
  ensure(event.peer_id===s.peer,'Destination mismatch',403);
  ensure(s.users.includes(event.user_id),'User revoked',403);
  const commandReceipt=JSON.parse(event.response_json||'{}');
  if(commandReceipt.outbox_id) {
    const cached=commandReceipt;
    return s.generationEnabled?cached:{...cached,job_id:null,generation_enabled:false,confirmed:false};
  }
  ensure(Array.isArray(b.chats),'chats required');
  if(/^\/?cancel$/i.test(event.text.trim()))await run(db,"UPDATE vk_manual_jobs SET status='failed',error='Cancelled by user before n8n start',updated_at=? WHERE destination_peer_id=? AND status='queued' AND execution_id LIKE 'worker:%'",now,s.peer);
  const sr=await get(db,'SELECT * FROM vk_manual_sessions WHERE peer_id=? AND user_id=?',s.peer,event.user_id);
  const session=sr && now-sr.updated_at<=SESSION_TTL_SECONDS?JSON.parse(sr.state_json):null;
  const busy=await get(db,"SELECT * FROM vk_manual_jobs WHERE destination_peer_id=? AND status IN ('queued','running','sending')",s.peer);
  const last=await get(db,'SELECT * FROM vk_manual_jobs WHERE destination_peer_id=? AND user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',s.peer,event.user_id);
  let result;
  result=transition({text:event.text,session,chats:b.chats,busy,last,now,controlPeer:s.peer});
  if(/^\/?status$/i.test(event.text.trim())) {
    const unavailable=await get(db,"SELECT event_key FROM vk_manual_events WHERE peer_id=? AND user_id=? AND error='Webhook unavailable or acknowledgement unknown; repeat command manually' AND received_at>=? AND cmid<? ORDER BY cmid DESC LIMIT 1",s.peer,event.user_id,now-SESSION_TTL_SECONDS,event.cmid);
    if(unavailable)result.reply+='\nПредыдущая команда могла не дойти до n8n. Повторите её вручную; автоматического повтора нет.';
  }
  let job=null;
  const showPreview=async(j,snap=null)=>{
    snap??=await snapshot(db,j.peer_id,j.from_ts,j.to_ts);
    const pending={step:'preview',chat:{peer_id:j.peer_id,chat_name:j.chat_name,timezone:j.timezone},from_ts:j.from_ts,to_ts:j.to_ts,snapshot_cmid:snap.snapshot_cmid,expected_count:snap.total_count,expires_at:now+SESSION_TTL_SECONDS,preview_id:crypto.randomUUID(),preview_event_key:event.event_key,preview_cmid:event.cmid,user_id:event.user_id,destination_peer_id:s.peer};
    result.session=pending;
    result.reply=previewReply(pending);
  };
  if(result.preview) await showPreview(result.preview);
  // A previous attempt may have committed the job before preparing its durable reply.
  const committed=await get(db,'SELECT * FROM vk_manual_jobs WHERE event_key=?',event.event_key);
  if(committed && s.generationEnabled) {
    ensure(/^\/?confirm$/i.test(event.text.trim()) && committed.execution_id===String(b.execution_id) && committed.user_id===event.user_id,'Unconfirmed job',409);
    job=committed;result.session=null;result.reply=`Запрос ${job.job_id} уже принят. Состояние: status.`;
  } else if(result.confirm) {
    const pending=result.confirm;
    ensure(pending.user_id===event.user_id && pending.destination_peer_id===s.peer && typeof pending.preview_id==='string','Preview owner mismatch',409);
    if(event.cmid<=pending.preview_cmid) result.reply='Это подтверждение предшествует текущему preview. Пришлите новую команду confirm.';
    else if(!s.generationEnabled) result.reply='Генерация временно отключена. Preview сохранён до истечения срока; cancel — отменить запрос.';
    else {
      const previewEvent=await get(db,'SELECT state FROM vk_manual_events WHERE event_key=?',pending.preview_event_key);
      ensure(previewEvent?.state==='done','Preview not delivered',409);
      const j={...pending.chat,from_ts:pending.from_ts,to_ts:pending.to_ts};
      const snap=await snapshot(db,j.peer_id,j.from_ts,j.to_ts);
      if(snap.total_count!==pending.expected_count || snap.snapshot_cmid!==pending.snapshot_cmid) {
        await showPreview(j,snap);result.reply='История изменилась. Проверьте обновлённый preview и подтвердите заново.\n\n'+result.reply;
      } else {
        job={job_id:crypto.randomUUID(),event_key:event.event_key,user_id:event.user_id,source_peer_id:j.peer_id,destination_peer_id:s.peer,chat_name:j.chat_name,timezone:j.timezone,from_ts:j.from_ts,to_ts:j.to_ts,snapshot_cmid:snap.snapshot_cmid,expected_count:snap.total_count,status:snap.total_count===0?'no_messages':'queued',execution_id:String(b.execution_id),created_at:now,updated_at:now};
        // Atomically consume exactly this preview. No lease or command queue.
        const values=Object.values(job),inserted=await db.batch([
          stmt(db,`INSERT INTO vk_manual_jobs(${Object.keys(job).join(',')}) SELECT ${values.map(()=>'?').join(',')} WHERE EXISTS(SELECT 1 FROM vk_manual_sessions WHERE peer_id=? AND user_id=? AND state_json=? AND json_extract(state_json,'$.expires_at')>?)`,...values,s.peer,event.user_id,sr?.state_json,nowSeconds()),
          stmt(db,'DELETE FROM vk_manual_sessions WHERE peer_id=? AND user_id=? AND state_json=? AND EXISTS(SELECT 1 FROM vk_manual_jobs WHERE job_id=?)',s.peer,event.user_id,sr?.state_json,job.job_id)
        ]);
        ensure(inserted[0].meta?.changes===1,'Preview expired or consumed',409);
        result.session=null;
        result.reply=job.status==='no_messages'?'В указанном периоде сообщений нет.':`Запускаю дайджест чата «${j.chat_name}» за ${periodLabel(j.from_ts,j.to_ts,j.timezone)}. Сообщений: ${snap.total_count}.`;
      }
    }
  }
  const reply=await outbox(db,`reply:${event.event_key}`,result.reply,env,{eventKey:event.event_key});
  const response={...commandReceipt,...reply,delivery_protocol:2,event_key:event.event_key,job_id:job?.job_id||null,accepted:true,generation_enabled:s.generationEnabled,confirmed:!!job,preview:result.session?.step==='preview'};
  const ops=[];
  if(result.session) ops.push(stmt(db,'INSERT INTO vk_manual_sessions(peer_id,user_id,state_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(peer_id,user_id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at',s.peer,event.user_id,JSON.stringify(result.session),now));
  else ops.push(stmt(db,'DELETE FROM vk_manual_sessions WHERE peer_id=? AND user_id=?',s.peer,event.user_id));
  ops.push(stmt(db,"UPDATE vk_manual_events SET state='prepared',response_json=? WHERE event_key=? AND execution_id=?",JSON.stringify(response),event.event_key,String(b.execution_id)));
  await db.batch(ops); return response;
}
async function startJob(db,b,env) {
  ensure(settings(env).generationEnabled,'Generation is disabled',403);
  if(!b.job_id) return {run:false};
  let job=await get(db,'SELECT * FROM vk_manual_jobs WHERE job_id=?',String(b.job_id));
  if(job?.execution_id.startsWith('worker:')) {
    const adopted=await adoptConfirmedJob(db,b,env,true);
    return adopted?{run:true,generation_enabled:true,...adopted,peer_id:adopted.source_peer_id}:{run:false};
  }
  job=owned(job,b,env);
  const event=await get(db,'SELECT * FROM vk_manual_events WHERE event_key=?',job.event_key);
  ensure(event?.state==='done','Confirmation not delivered',409);
  ensure(settings(env).users.includes(job.user_id) && event.user_id===job.user_id && /^\/?confirm$/i.test(event.text.trim()),'Explicit authorized confirmation required',403);
  const r=await run(db,"UPDATE vk_manual_jobs SET status='running',updated_at=? WHERE job_id=? AND status='queued' RETURNING *",nowSeconds(),job.job_id);
  const updated=r.results?.[0]; return updated?{run:true,generation_enabled:true,...updated,peer_id:updated.source_peer_id}:{run:false};
}
async function adoptConfirmedJob(db,b,env,start=false) {
  ensure(typeof b.execution_id==='string' && !b.execution_id.startsWith('worker:') && b.execution_id.length>0,'Invalid execution',409);
  const job=await get(db,'SELECT * FROM vk_manual_jobs WHERE job_id=?',String(b.job_id));
  const event=await get(db,'SELECT * FROM vk_manual_events WHERE event_key=?',String(b.event_key));
  const doc=JSON.parse(event?.response_json||'{}'),s=settings(env);
  ensure(job && event && job.event_key===event.event_key && event.peer_id===s.peer && s.users.includes(event.user_id) && event.user_id===job.user_id && /^\/?confirm$/i.test(event.text.trim()) && doc.command_protocol===4 && doc.dispatch_token===b.dispatch_token && doc.confirmed===true && event.state==='done','Confirmed job token required',409);
  const owner='worker:'+event.event_key;
  if(job.execution_id!==owner)return null;
  const next=start?'running':'queued';
  const r=await db.batch([
    stmt(db,"UPDATE vk_manual_jobs SET execution_id=?,status=?,updated_at=? WHERE job_id=? AND execution_id=? AND status='queued' AND EXISTS(SELECT 1 FROM vk_manual_events WHERE event_key=? AND execution_id=? AND state='done')",b.execution_id,next,nowSeconds(),job.job_id,owner,event.event_key,owner),
    stmt(db,"UPDATE vk_manual_events SET execution_id=? WHERE event_key=? AND execution_id=? AND EXISTS(SELECT 1 FROM vk_manual_jobs WHERE job_id=? AND execution_id=?)",b.execution_id,event.event_key,owner,job.job_id,b.execution_id)
  ]);
  return r[0].meta?.changes===1?{...job,execution_id:b.execution_id,status:next}:null;
}
async function saveParts(db,b,env) {
  const job=owned(await get(db,'SELECT * FROM vk_manual_jobs WHERE job_id=?',String(b.job_id)),b,env);
  ensure(job.status==='running','Job is not running',409);
  ensure(Array.isArray(b.parts)&&b.parts.length>0&&b.parts.length<=100&&b.parts.every(t=>typeof t==='string'&&t.length>0&&t.length<=3800),'Invalid parts');
  const now=nowSeconds(); const ops=b.parts.map((t,i)=>stmt(db,'INSERT INTO vk_manual_outbox(dedupe_key,job_id,part_no,destination_peer_id,text) VALUES(?,?,?,?,?)',`part:${job.job_id}:${i+1}`,job.job_id,i+1,job.destination_peer_id,t));
  ops.push(stmt(db,"UPDATE vk_manual_jobs SET status='sending',updated_at=? WHERE job_id=? AND status='running'",now,job.job_id));
  await db.batch(ops);
  return {job_id:job.job_id,parts:(await all(db,'SELECT * FROM vk_manual_outbox WHERE job_id=? ORDER BY part_no',job.job_id)).map(wireOutbox)};
}
async function complete(db,b,env) {
  const job=owned(await get(db,'SELECT * FROM vk_manual_jobs WHERE job_id=?',String(b.job_id)),b,env);
  const count=await get(db,'SELECT COUNT(*) AS n,SUM(CASE WHEN sent_at IS NULL THEN 1 ELSE 0 END) AS pending FROM vk_manual_outbox WHERE job_id=?',job.job_id);
  ensure(job.status==='sending'&&count.n>0&&count.pending===0,'Delivery is incomplete',409);
  await run(db,"UPDATE vk_manual_jobs SET status='completed',updated_at=? WHERE job_id=? AND status='sending'",nowSeconds(),job.job_id);
  return {ok:true,status:'completed',job_id:job.job_id,parts:count.n,delivery_semantics:'vk_api_accepted'};
}
async function fail(db,b,env,retry=0) {
  const execution=String(b.execution_id||'');
  if(b.job_id && b.event_key && !execution.startsWith('worker:')) {
    const pending=await get(db,'SELECT execution_id FROM vk_manual_jobs WHERE job_id=?',String(b.job_id));
    if(pending?.execution_id.startsWith('worker:'))await adoptConfirmedJob(db,b,env,false);
  }
  const event=await get(db,'SELECT * FROM vk_manual_events WHERE execution_id=? ORDER BY claimed_at DESC LIMIT 1',execution)|| (b.event_key?await directEvent(db,b,env):null);
  if(!event) return {notify:false};
  const job=await get(db,'SELECT * FROM vk_manual_jobs WHERE event_key=?',event.event_key);
  const doc=JSON.parse(event.response_json||'{}');
  // Persist the first technical cause BEFORE attempting any notification.
  // Repeated failure handling and ACKs must never replace it with a send error.
  const failure=doc.failure||normalizeManualFailure(b.failure||{}, {executionId:execution,jobId:job?.job_id||null,secrets:[env.DIGEST_API_TOKEN,env.VK_CALLBACK_SECRET,env.VK_CONFIRMATION_CODE,env.VK_MANUAL_ACCESS_TOKEN]});
  doc.failure=failure;
  const technicalError=JSON.stringify(failure);
  const receipts=receiptMap(event);
  const blocked=uncertain(event)||(doc.command_protocol!==4&&(!job||job.status==='queued')&&Object.values(receipts).some(r=>['accepted','confirmed'].includes(r.outcome)));
  const key=`error:${event.event_key}`;
  const existing=await get(db,'SELECT id FROM vk_manual_outbox WHERE dedupe_key=?',key);
  if(blocked) {
    // Never create an error notice with another random_id after a possible send.
    doc.send_receipts=Object.fromEntries(Object.entries(receipts).map(([id,r])=>[id,r.outcome==='in_flight'?{...r,outcome:'unknown',receipt:{outcome:'unknown',reason:'response_lost',http_status:null,vk_message_id:null,id_known:false,independently_confirmed:false}}:r]));
  }
  // Mark only a newly created error path as v2; legacy notices stay quarantined.
  if(!blocked&&!existing)doc.delivery_protocol=2;
  const fenced=await run(db,"UPDATE vk_manual_events SET state='failed',error=?,response_json=? WHERE event_key=? AND response_json IS ? AND state=?",technicalError,JSON.stringify(doc),event.event_key,event.response_json,event.state);
  if(fenced.meta?.changes!==1){ensure(retry<2,'Concurrent failure/delivery',409);return fail(db,b,env,retry+1);}
  const error='Не удалось завершить ручной дайджест. Отправка могла быть частичной. Состояние: status. Новый запрос: digest.';
  const ops=[];
  // Interface-only handling must not mutate or resume an existing generation job.
  if(settings(env).generationEnabled) ops.push(stmt(db,"UPDATE vk_manual_jobs SET status='failed',error=?,updated_at=? WHERE event_key=? AND status IN ('queued','running','sending','failed','no_messages','rejected_volume')",technicalError,nowSeconds(),event.event_key));
  if(ops.length)await db.batch(ops);
  if(blocked||existing)return {notify:false,failure,...(blocked?{reconciliation_required:true}:{})};
  const notice=await outbox(db,key,error,env,{eventKey:event.event_key});
  return {notify:true,...notice,failure,job_id:settings(env).generationEnabled?job?.job_id||null:null};
}
export async function manualRoute(request,env) {
  const url=new URL(request.url);
  if(url.pathname!=='/messages/range'&&!url.pathname.startsWith('/manual/')) return null;
  if(!env.DIGEST_API_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.DIGEST_API_TOKEN}`) return json({error:'Unauthorized'},401);
  try {
    if(url.pathname==='/messages/range') {ensure(request.method==='GET','Method not allowed',405);const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB;return json(await rangePage(db,url.searchParams));}
    ensure(request.method==='POST','Method not allowed',405);
    const s=settings(env);
    // Retired endpoint cannot drain historical events, even with valid credentials.
    if(url.pathname==='/manual/events/claim') return json({error:'Command queue removed'},410);
    ensure(s.enabled,'Manual digest is not configured',503);
    if(url.pathname==='/manual/jobs/start' && !s.generationEnabled) return json({ok:true,enabled:true,generation_enabled:false,run:false});
    if(['/manual/jobs/parts','/manual/jobs/complete'].includes(url.pathname)) ensure(s.generationEnabled,'Generation is disabled',403);
    ensure(Number(request.headers.get('Content-Length')||0)<=500000,'Request too large',413);
    const raw=await request.text();ensure(raw.length<=500000,'Request too large',413);
    const b=JSON.parse(raw); let result;
    // Disabled start above never touches D1. Other operations are primary-first.
    const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB;
    switch(url.pathname) {
      case '/manual/commands': result=await processCommand(db,b,env);break;
      case '/manual/outbox/prepare': result=await prepareDelivery(db,b,env);break;
      case '/manual/ack': result=await acknowledgeDelivery(db,b,env);break;
      case '/manual/jobs/start': result=await startJob(db,b,env);break;
      case '/manual/jobs/parts': result=await saveParts(db,b,env);break;
      case '/manual/jobs/complete': result=await complete(db,b,env);break;
      case '/manual/fail': result=await fail(db,b,env);break;
      default:return json({error:'Not found'},404);
    }
    return json(result);
  } catch(e) {return json({ok:false,error:e.status?e.message:'Manual storage or request error'},e.status||500);}
}
