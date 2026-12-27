// Scheduled text delivery only. Pure helpers embedded in existing Code nodes;
// reuse the proven Manual VK receipt contract without changing Manual or D1.
import {verifyVk} from './runtime.mjs';

export function textDelivery(){
 const integer=(v,min=0)=>Number.isSafeInteger(v)&&v>=min;
 function meta(value){
  if(!value||!integer(value.peer_id,__RUNTIME_CHAT_001__)||!integer(value.max_cmid,1)||!integer(value.message_count,1)||!integer(value.part_number,1)||!integer(value.total_parts,1)||value.part_number>value.total_parts||!integer(value.random_id,1))return null;
  return {peer_id:value.peer_id,batch:{max_cmid:value.max_cmid,message_count:value.message_count},part_number:value.part_number,total_parts:value.total_parts,random_id:value.random_id};
 }
 function diagnostic(part,context={},extra={}){
  const m=meta(part);
  return {version:1,workflow_id:String(context.workflowId??'__RUNTIME_ID_001__'),execution_id:String(context.executionId??'unknown'),timestamp:new Date(context.now??Date.now()).toISOString(),peer_id:m?.peer_id??null,batch:m?.batch??null,part_number:m?.part_number??null,total_parts:m?.total_parts??null,random_id:m?.random_id??null,stage:'vk_send',outcome:'unknown',cursor_status:'not_attempted',automatic_retry:false,...extra};
 }
 function stop(code,details){const error=new Error(code+': '+JSON.stringify(details));error.name='DigestTextDeliveryError';throw error;}
 function accept(part,receipt,context){
  if(!meta(part))stop('VCD12_PART_CONTEXT_UNAVAILABLE',diagnostic(null,context));
  const ack=diagnostic(part,context,{outcome:receipt.outcome,reason:receipt.reason,http_status:receipt.http_status??null,vk_error_code:receipt.vk_error_code??null,message_id:receipt.id_known===true?receipt.vk_message_id:null,response_zero:receipt.outcome==='accepted'&&receipt.vk_message_id===0,api_accepted:receipt.outcome==='accepted',independently_confirmed:false});
  if(receipt.outcome!=='accepted')stop('VCD12_TEXT_SEND_'+(receipt.outcome==='rejected'?'REJECTED':'UNKNOWN'),ack);
  return {...part,text_ack:ack};
 }
 function complete(parts,context){
  const first=parts[0],m=meta(first),seen=new Set(),randoms=new Set();
  const bad=()=>stop('VCD12_TEXT_INCOMPLETE',diagnostic(first,context,{stage:'text_complete',reason:'missing_mixed_or_unacknowledged_parts'}));
  if(!m||parts.length!==m.total_parts)bad();
  for(const part of parts){
   const p=meta(part),ack=part.text_ack;
   if(!p||p.peer_id!==m.peer_id||p.batch.max_cmid!==m.batch.max_cmid||p.batch.message_count!==m.batch.message_count||p.total_parts!==m.total_parts||seen.has(p.part_number)||randoms.has(p.random_id)||ack?.outcome!=='accepted'||ack.api_accepted!==true||ack.execution_id!==String(context.executionId)||ack.peer_id!==p.peer_id||ack.batch?.max_cmid!==p.batch.max_cmid||ack.part_number!==p.part_number||ack.random_id!==p.random_id)bad();
   seen.add(p.part_number);randoms.add(p.random_id);
  }
  for(let i=1;i<=m.total_parts;i++)if(!seen.has(i))bad();
  const acknowledgements=[...parts].sort((a,b)=>a.part_number-b.part_number).map(p=>p.text_ack);
  return {peer_id:m.peer_id,chat_name:first.chat_name||'',timezone:first.timezone||'Asia/Omsk',max_cmid:m.batch.max_cmid,message_count:m.batch.message_count,text_delivery:{outcome:'api_accepted',total_parts:m.total_parts,acknowledgements,cursor_status:'not_attempted'}};
 }
 function commit(rows,source,context){
  const delivery=source?.text_delivery;
  const valid=delivery?.outcome==='api_accepted'&&Array.isArray(delivery.acknowledgements)&&delivery.acknowledgements.length===delivery.total_parts&&delivery.acknowledgements.every(a=>a.api_accepted===true&&a.execution_id===String(context.executionId)&&a.peer_id===source.peer_id&&a.batch?.max_cmid===source.max_cmid);
  const row=rows[0];
  if(!valid||rows.length!==1||row?.error||row.peer_id!==source.peer_id||row.last_digest_cmid!==source.max_cmid){
   stop('VCD12_STATE_COMMIT_UNCONFIRMED',{version:1,workflow_id:String(context.workflowId??'__RUNTIME_ID_001__'),execution_id:String(context.executionId??'unknown'),timestamp:new Date(context.now??Date.now()).toISOString(),peer_id:source?.peer_id??null,batch:{max_cmid:source?.max_cmid??null,message_count:source?.message_count??null},stage:'state_commit',outcome:valid?'api_accepted':'unknown',total_parts:delivery?.total_parts??null,acknowledged_parts:valid?delivery.acknowledgements.map(a=>a.part_number):[],cursor_status:'unknown',reason:'state_write_or_returned_row_not_confirmed',automatic_retry:false});
  }
  return {...row,text_delivery:{...delivery,cursor_status:'confirmed'}};
 }
 return {meta,diagnostic,accept,complete,commit};
}

const context=`{workflowId:$workflow.id,executionId:String($execution.id)}`;
export const validateTextAckCode=verifyVk.toString()+'\n'+textDelivery.toString()+`\nconst delivery=textDelivery();
let part;try{part=$('Send Digest Parts').item.json;}catch{throw new Error('VCD12_PART_CONTEXT_UNAVAILABLE');}
return [{json:delivery.accept(part,verifyVk($json,{destination_peer_id:part.peer_id}),${context})}];`;
export const completeTextCode=textDelivery.toString()+`\nreturn [{json:textDelivery().complete($input.all().map(i=>i.json),${context})}];`;
export const validateStateCode=textDelivery.toString()+`\nlet source;try{source=$('Digest Send Complete').item.json;}catch{throw new Error('VCD12_STATE_CONTEXT_UNAVAILABLE');}
return [{json:textDelivery().commit($input.all().map(i=>i.json),source,${context})}];`;
