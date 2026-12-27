import {settings} from './dialogue.mjs';
import {verifyMembers,verifyVk} from '../n8n/runtime.mjs';
import {prepareDelivery,acknowledgeDelivery} from './delivery.mjs';
// UI transport only, not an execution/generation timeout. Keep even the failure
// path (up to five sequential HTTP calls) inside waitUntil's 30-second budget.
export const UI_HTTP_TIMEOUT_MS=5000;

async function vk(env,method,fields={}) {
  if(!env.VK_MANUAL_ACCESS_TOKEN)throw new Error('Manual VK credential is not configured');
  return fetch('https://api.vk.com/method/'+method,{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({v:'5.199',access_token:env.VK_MANUAL_ACCESS_TOKEN,...fields}),signal:AbortSignal.timeout(UI_HTTP_TIMEOUT_MS)});
}
export async function checkControlAudience(env) {
  const s=settings(env),response=await vk(env,'messages.getConversationMembers',{peer_id:String(s.peer)});
  if(!response.ok)throw new Error('Cannot verify control audience');
  let body;try{body=await response.json();}catch{throw new Error('Invalid control audience response');}
  verifyMembers(body,{community_id:s.community,allowed_member_ids:s.members});
}
export async function sendWorkerReply(db,body,env) {
  const prepared=await prepareDelivery(db,body,env);
  if(prepared.send!==true)return {accepted:false,reason:prepared.reason};
  let result;
  try {
    const response=await vk(env,'messages.send',{peer_id:String(prepared.destination_peer_id),message:prepared.vk_message,random_id:String(prepared.random_id)});
    result={statusCode:response.status,body:await response.text()};
  }catch{result={error:'response_lost'};}
  return acknowledgeDelivery(db,{...prepared,execution_id:body.execution_id,receipt:verifyVk(result,prepared)},env);
}
