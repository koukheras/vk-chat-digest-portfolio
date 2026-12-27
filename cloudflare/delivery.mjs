import { settings } from './dialogue.mjs';

const stmt=(db,q,...v)=>db.prepare(q).bind(...v);
const get=(db,q,...v)=>stmt(db,q,...v).first();
const now=()=>Math.floor(Date.now()/1000);
const ensure=(v,message,status=409)=>{if(!v){const e=new Error(message);e.status=status;throw e;}};
const integer=(v,min=0)=>Number.isSafeInteger(v)&&v>=min;
export const receiptMap=e=>JSON.parse(e?.response_json||'{}').send_receipts||{};
export const uncertain=e=>Object.values(receiptMap(e)).some(r=>['in_flight','unknown'].includes(r.outcome));

async function delivery(db,b,env) {
  ensure(integer(b.outbox_id,1),'Invalid outbox id',400);
  const row=await get(db,'SELECT * FROM vk_manual_outbox WHERE id=?',b.outbox_id),s=settings(env);
  ensure(row && row.destination_peer_id===s.peer,'Outbox destination mismatch');
  const job=await get(db,row.job_id?'SELECT * FROM vk_manual_jobs WHERE job_id=?':'SELECT * FROM vk_manual_jobs WHERE event_key=?',row.job_id||row.event_key);
  const event=await get(db,'SELECT * FROM vk_manual_events WHERE event_key=?',row.event_key||job?.event_key);
  ensure(event && event.peer_id===s.peer && event.execution_id===b.execution_id,'Event ownership mismatch');
  if(b.destination_peer_id!==undefined)ensure(b.destination_peer_id===row.destination_peer_id,'Destination mismatch');
  if(b.random_id!==undefined)ensure(b.random_id===-row.id,'Random ID mismatch');
  if(b.job_id)ensure(b.job_id===job?.job_id,'Job mismatch');
  if(row.job_id) {
    ensure(s.generationEnabled,'Generation is disabled',403);
    ensure(job?.execution_id===b.execution_id && job.destination_peer_id===s.peer,'Job ownership mismatch');
    ensure(integer(row.part_no,1),'Invalid part number');
    const preceding=await get(db,'SELECT COUNT(*) AS n FROM vk_manual_outbox WHERE job_id=? AND part_no<? AND sent_at IS NULL',row.job_id,row.part_no);
    ensure(preceding.n===0,'Previous part is not acknowledged');
  }
  return {row,event,job,s};
}
function wire(row,job,s) {
  return {outbox_id:row.id,random_id:-row.id,destination_peer_id:row.destination_peer_id,vk_message:row.text,part_number:row.part_no,job_id:s.generationEnabled?job?.job_id||null:null};
}
export async function prepareDelivery(db,b,env) {
  for(let retry=0;retry<3;retry++) {
    const {row,event,job,s}=await delivery(db,b,env),doc=JSON.parse(event.response_json||'{}'),prior=receiptMap(event)[row.id];
    if(row.sent_at!==null)return {ok:true,send:false,reason:'already_acknowledged',outbox_id:row.id};
    if(prior)return {ok:true,send:false,reason:prior.outcome==='rejected'?'rejected':'outcome_unknown',outbox_id:row.id,random_id:-row.id};
    // Legacy 4710–4712 may already have been delivered. Never resend them.
    ensure(doc.delivery_protocol===2,'Legacy outbox requires explicit reconciliation');
    ensure(s.users.includes(event.user_id),'User revoked',403);
    if(row.job_id)ensure(job.status==='sending','Job is not sending');
    else ensure(row.dedupe_key.startsWith('error:')?event.state==='failed':event.state==='prepared','Event is not ready');
    const attempt={outcome:'in_flight',attempt_id:crypto.randomUUID(),prepared_at:now()};
    doc.send_receipts={...doc.send_receipts,[row.id]:attempt};
    const r=await stmt(db,"UPDATE vk_manual_events SET response_json=? WHERE event_key=? AND response_json IS ? AND state=? AND (? IS NULL OR EXISTS(SELECT 1 FROM vk_manual_jobs WHERE job_id=? AND status='sending'))",JSON.stringify(doc),event.event_key,event.response_json,event.state,row.job_id,row.job_id).run();
    if(r.meta?.changes===1)return {ok:true,send:true,delivery_protocol:2,attempt_id:attempt.attempt_id,...wire(row,job,s)};
  }
  ensure(false,'Concurrent delivery preparation');
}
function normalize(receipt,peer) {
  ensure(receipt && typeof receipt==='object' && !Array.isArray(receipt),'Delivery receipt required',400);
  const {outcome,reason,http_status,vk_message_id}=receipt;
  if(outcome==='accepted') {
    ensure(integer(http_status,200)&&http_status<300 && integer(vk_message_id) && (vk_message_id>0||peer>=__RUNTIME_CHAT_002__),'Invalid accepted VK result',400);
    return {outcome,http_status,vk_message_id,reason:'vk_accepted',id_known:vk_message_id>0,independently_confirmed:false};
  }
  ensure(['unknown','rejected'].includes(outcome),'Invalid delivery outcome',400);
  ensure(typeof reason==='string' && /^[a-z_]{1,40}$/.test(reason),'Invalid receipt reason',400);
  ensure(http_status===null || (integer(http_status,100)&&http_status<=599),'Invalid HTTP status',400);
  if(outcome==='rejected')ensure(reason==='vk_error' && integer(receipt.vk_error_code,1),'Explicit VK error required',400);
  return {outcome,reason,http_status,vk_message_id:null,id_known:false,independently_confirmed:false,...(outcome==='rejected'?{vk_error_code:receipt.vk_error_code}:{})};
}
function historyProof(p,row,env) {
  ensure(p && p.method==='messages.getHistory' && p.peer_id===row.destination_peer_id && p.random_id===-row.id && p.from_id===-settings(env).community && p.text===row.text && integer(p.conversation_message_id,1),'History must match peer/random_id/author/text/CMID');
  ensure(p.message_id===undefined || integer(p.message_id),'Invalid history message id',400);
  return {method:p.method,peer_id:p.peer_id,random_id:p.random_id,from_id:p.from_id,conversation_message_id:p.conversation_message_id,message_id:p.message_id??null,text_matched:true};
}
export async function acknowledgeDelivery(db,b,env) {
  for(let retry=0;retry<3;retry++) {
    const {row,event,job,s}=await delivery(db,b,env),doc=JSON.parse(event.response_json||'{}'),prior=receiptMap(event)[row.id];
    const proof=b.confirmation?historyProof(b.confirmation,row,env):null;
    let receipt;
    if(b.reconcile===true) {
      ensure(proof,'Reconciliation requires independent history evidence');
      ensure(!b.receipt,'Reconciliation does not invent an API response',400);
      receipt=prior?.receipt && ['accepted','confirmed'].includes(prior.receipt.outcome)?prior.receipt:{outcome:'confirmed',http_status:null,vk_message_id:row.vk_message_id??(integer(proof.message_id,1)?proof.message_id:null),id_known:integer(row.vk_message_id,1)||integer(proof.message_id,1),independently_confirmed:true};
      ensure(!prior || prior.outcome!=='rejected','Rejected result requires operator review');
    } else {
      ensure(prior && b.attempt_id===prior.attempt_id,'Prepared send ownership required');
      receipt=normalize(b.receipt,row.destination_peer_id);
      if(b.vk_message_id!==undefined)ensure(b.vk_message_id===receipt.vk_message_id,'Contradictory message id');
    }
    if(proof && integer(receipt.vk_message_id,1) && integer(proof.message_id,1))ensure(receipt.vk_message_id===proof.message_id,'History contradicts accepted message id');
    if(prior?.receipt && ['accepted','confirmed','rejected'].includes(prior.outcome))ensure(JSON.stringify(receipt)===JSON.stringify(prior.receipt),'Contradictory ACK');
    if(row.sent_at!==null)ensure(receipt.vk_message_id===row.vk_message_id,'Contradictory stored message id');
    if(prior?.confirmation && proof)ensure(JSON.stringify(prior.confirmation)===JSON.stringify(proof),'Contradictory history evidence');
    const confirmation=prior?.confirmation||proof;
    const accepted=['accepted','confirmed'].includes(receipt.outcome);
    const known_message_id=integer(receipt.vk_message_id,1)?receipt.vk_message_id:integer(confirmation?.message_id,1)?confirmation.message_id:null;
    const value={...prior,outcome:confirmation?'confirmed':receipt.outcome,receipt,known_message_id,...(confirmation?{confirmation}:{}),accepted_at:accepted?(prior?.accepted_at||row.sent_at||now()):null};
    if(prior?.outcome==='unknown' && accepted)value.previous_uncertainty=prior.receipt;
    if(confirmation)value.confirmed_at=prior?.confirmed_at||now();
    if(JSON.stringify(value)===JSON.stringify(prior))return {ok:true,accepted,outcome:value.outcome,independently_confirmed:!!confirmation,id_known:known_message_id!==null,known_message_id,outbox_id:row.id,vk_message_id:row.vk_message_id,job_id:s.generationEnabled?job?.job_id||null:null};
    doc.send_receipts={...doc.send_receipts,[row.id]:value};
    const ops=[];
    if(accepted)ops.push(stmt(db,'UPDATE vk_manual_outbox SET sent_at=COALESCE(sent_at,?),vk_message_id=? WHERE id=? AND EXISTS(SELECT 1 FROM vk_manual_events WHERE event_key=? AND response_json IS ?)',value.accepted_at,receipt.vk_message_id,row.id,event.event_key,event.response_json));
    const state=accepted?(event.state==='prepared'&&row.dedupe_key.startsWith('reply:')?'done':event.state):'failed';
    ops.push(stmt(db,'UPDATE vk_manual_events SET response_json=?,state=? WHERE event_key=? AND response_json IS ?',JSON.stringify(doc),state,event.event_key,event.response_json));
    if(!accepted && job && s.generationEnabled)ops.push(stmt(db,"UPDATE vk_manual_jobs SET status='failed',error=?,updated_at=? WHERE job_id=? AND status IN ('queued','running','sending') AND EXISTS(SELECT 1 FROM vk_manual_events WHERE event_key=? AND response_json=?)",'VK send '+receipt.outcome,now(),job.job_id,event.event_key,JSON.stringify(doc)));
    const results=await db.batch(ops),eventIndex=accepted?1:0;
    if(results[eventIndex].meta?.changes===1)return {ok:true,accepted,outcome:value.outcome,independently_confirmed:!!confirmation,id_known:known_message_id!==null,known_message_id,outbox_id:row.id,vk_message_id:accepted?receipt.vk_message_id:null,job_id:s.generationEnabled?job?.job_id||null:null};
  }
  ensure(false,'Concurrent delivery acknowledgment');
}
