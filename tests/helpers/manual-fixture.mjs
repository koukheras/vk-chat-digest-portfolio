import assert from 'node:assert/strict';
import { sqliteD1 } from './sqlite-d1.mjs';
import { dispatchCallback, manualRoute } from '../../cloudflare/manual.mjs';
import { ackDelivery } from './delivery.mjs';
import {authorized} from '../../cloudflare/dialogue.mjs';

export const now = Date.UTC(2026,9,22,12)/1000;
export const source = __RUNTIME_CHAT_001__, control = __RUNTIME_ID_004__, user = __RUNTIME_PRIVATEID_001__;
export const chats = [{peer_id:source,chat_name:'Fixture source',timezone:'Asia/Omsk',listen_enabled:true}];
export function fixture(t, overrides={}) {
  t.mock.timers.enable({apis:['Date'],now:now*1000});
  const local=sqliteD1();
  // This unrelated automatic-state sentinel must survive every manual operation.
  local.sql.exec("CREATE TABLE vk_chat_digest_state(peer_id INTEGER PRIMARY KEY,last_digest_cmid INTEGER,last_digest_at TEXT); INSERT INTO vk_chat_digest_state VALUES(__RUNTIME_CHAT_001__,42,'unchanged');");
  const automatic=()=>JSON.stringify(local.sql.prepare('SELECT * FROM vk_chat_digest_state').all());
  const before=automatic();
  t.after(()=>{try{assert.equal(automatic(),before);assert.ok(local.queries.every(q=>!(/vk_chat_digest_state|last_digest_cmid|last_digest_at/i.test(q))));}finally{local.sql.close();}});
  const env={DB:local.db,DIGEST_API_TOKEN:'fixture-api',VK_CALLBACK_SECRET:'fixture-callback',MANUAL_ENABLED:'true',MANUAL_GENERATION_ENABLED:'true',MANUAL_CONTROL_PEER_ID:String(control),MANUAL_ALLOWED_USER_IDS:String(user),MANUAL_ALLOWED_MEMBER_IDS:String(user),MANUAL_COMMUNITY_ID:'__RUNTIME_PRIVATEID_002__',...overrides};
  const signals=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{signals.push(JSON.parse(options.body));return new Response('{"accepted":true}',{status:200});});
  env.N8N_MANUAL_WEBHOOK_URL='https://__RUNTIME_HOST_003__/webhook/__RUNTIME_ROUTE_001__';
  const pending=[];const ctx={waitUntil(p){pending.push(p);}};
  let cmid=0;
  const call=async(path,body={},options={})=>{
    if(path==='/manual/commands'&&body.event_key&&!body.dispatch_token&&!options.raw)body={...body,dispatch_token:JSON.parse(local.sql.prepare('SELECT response_json FROM vk_manual_events WHERE event_key=?').get(body.event_key)?.response_json||'{}').dispatch_token};
    const response=await manualRoute(new Request('https://fixture.invalid'+path,{method:'POST',headers:{Authorization:'Bearer fixture-api','Content-Type':'application/json',...options.headers},body:JSON.stringify(body)}),options.env||env);
    return {http:response.status,...await response.json()};
  };
  const enqueue=async(text,overrides={})=>{
    const message={peer_id:control,conversation_message_id:++cmid,from_id:user,text,...overrides};
    const callback={type:'message_new',group_id:__RUNTIME_PRIVATEID_002__,secret:env.VK_CALLBACK_SECRET,event_id:'fixture:'+cmid,object:{message}};
    const event_key=`vk:__RUNTIME_PRIVATEID_002__:${control}:${message.conversation_message_id}`;
    // Low-level protocol-3 compatibility fixtures exercise the unchanged API/
    // delivery primitives. Real callbacks/Worker UI are tested in confirm-only.
    const dispatch_token=crypto.randomUUID();let accepted=false;
    if(authorized(callback,env))accepted=local.sql.prepare("INSERT OR IGNORE INTO vk_manual_events(event_key,peer_id,user_id,cmid,text,received_at,state,response_json) VALUES(?,?,?,?,?,?,'dispatched',?)").run(event_key,control,message.from_id,message.conversation_message_id,text,now,JSON.stringify({command_protocol:3,dispatch_token})).changes===1;
    return {accepted,callback,event_key,dispatch_token};
  };
  const prepare=async(text,execution_id='exec:'+cmid,overrides={})=>{
    const queued=await enqueue(text,overrides);
    assert.equal(queued.accepted,true);
    const result=await call('/manual/commands',{event_key:queued.event_key,dispatch_token:queued.dispatch_token,execution_id,chats});assert.equal(result.http,200,JSON.stringify(result));
    return {...result,execution_id};
  };
  const ack=async(result)=>{
    const response=await ackDelivery(call,result,100+cmid);
    assert.equal(response.http,200);return response;
  };
  const command=async(...args)=>{const result=await prepare(...args);await ack(result);return result;};
  const preview=async(period='20.10.2026')=>{
    await command('/digest');await command('1');return command(period);
  };
  const session=()=>{const row=local.sql.prepare('SELECT state_json FROM vk_manual_sessions WHERE peer_id=? AND user_id=?').get(control,user);return row?JSON.parse(row.state_json):null;};
  const jobs=()=>local.sql.prepare('SELECT * FROM vk_manual_jobs ORDER BY rowid').all();
  return {...local,env,ctx,call,enqueue,prepare,ack,command,preview,session,jobs,signals,pending};
}
