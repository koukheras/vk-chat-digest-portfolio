import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { settings, SESSION_TTL_SECONDS } from '../cloudflare/dialogue.mjs';
import { dispatchCallback, manualRoute } from '../cloudflare/manual.mjs';
import { graph } from '../n8n/build.mjs';
import { fixture, now, source, control, user, chats } from './helpers/manual-fixture.mjs';

test('generation is independent and closed unless the string true is explicitly configured',()=>{
  for(const value of [undefined,'false','TRUE','1',true])assert.equal(settings({MANUAL_GENERATION_ENABLED:value}).generationEnabled,false);
  assert.equal(settings({MANUAL_GENERATION_ENABLED:'true'}).generationEnabled,true);
});

test('preview persists exact parameters, count, owner and absolute expiry, without a job',async t=>{
  const f=fixture(t);f.insert(1);
  const response=await f.preview();const pending=f.session();
  assert.equal(response.job_id,null);assert.equal(response.preview,true);assert.equal(response.confirmed,false);
  assert.match(response.vk_message,/Дайджест:\nЧат: Fixture source\nПериод: .*\nСообщений: 1/);
  assert.match(response.vk_message,/confirm — запустить генерацию\ncancel — отменить запрос/);
  assert.equal(pending.chat.peer_id,source);assert.equal(pending.user_id,user);assert.equal(pending.destination_peer_id,control);
  assert.equal(pending.expires_at,now+SESSION_TTL_SECONDS);assert.equal(pending.expected_count,1);assert.equal(pending.snapshot_cmid,1);
  assert.equal(pending.from_ts,1792432800);assert.equal(pending.to_ts,1792519200);
  assert.equal(f.jobs().length,0);
});

test('explicit confirm creates one job; callback redelivery, cached processing and another confirm do not duplicate it',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();
  const confirmed=await f.prepare('/confirm','confirm-execution');assert.equal(confirmed.confirmed,true);assert.equal(f.jobs().length,1);assert.equal(f.session(),null);
  const event=f.sql.prepare('SELECT * FROM vk_manual_events WHERE event_key=?').get(confirmed.event_key);
  assert.equal(await dispatchCallback({type:'message_new',group_id:__RUNTIME_PRIVATEID_002__,secret:f.env.VK_CALLBACK_SECRET,object:{message:{peer_id:control,from_id:user,conversation_message_id:event.cmid,text:'/confirm'}}},f.env,f.ctx),false);
  const replay=await f.call('/manual/commands',{event_key:confirmed.event_key,execution_id:'confirm-execution',chats});
  assert.equal(replay.job_id,confirmed.job_id);assert.equal(f.jobs().length,1);
  assert.equal((await f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'confirm-execution'})).http,409);
  await f.ack(confirmed);
  const starts=await Promise.all([f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'confirm-execution'}),f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'confirm-execution'})]);
  assert.equal(starts.filter(r=>r.run===true).length,1);
  assert.equal((await f.command('confirm')).job_id,null);assert.equal(f.jobs().length,1);
  f.sql.prepare("UPDATE vk_manual_jobs SET status='completed'").run();
  assert.equal((await f.command('confirm')).job_id,null);assert.equal(f.jobs().length,1);
});

test('job commit followed by a lost response is recovered without consuming another preview',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();
  const confirmed=await f.prepare('confirm','crashed');
  f.sql.prepare("UPDATE vk_manual_events SET state='processing',response_json=json_object('command_protocol',3,'dispatch_token',json_extract(response_json,'$.dispatch_token')) WHERE event_key=?").run(confirmed.event_key);
  const replay=await f.call('/manual/commands',{event_key:confirmed.event_key,execution_id:'crashed',chats});
  assert.equal(replay.http,200);assert.equal(replay.job_id,confirmed.job_id);assert.equal(f.jobs().length,1);assert.equal(f.session(),null);
});

test('generation-off sanitizes a cached confirmed response and cannot start an already queued job',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();const confirmed=await f.prepare('confirm','queued-owner');
  f.env.MANUAL_GENERATION_ENABLED='false';
  const replay=await f.call('/manual/commands',{event_key:confirmed.event_key,execution_id:'queued-owner',chats});
  assert.equal(replay.http,200);assert.equal(replay.job_id,null);assert.equal(replay.confirmed,false);assert.equal(replay.generation_enabled,false);
  assert.equal((await f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'queued-owner'})).run,false);
  assert.equal(f.jobs()[0].status,'queued');assert.equal(f.jobs().length,1);
});

test('legacy unconfirmed jobs cannot start even when generation is enabled',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();const confirmed=await f.prepare('confirm','legacy-owner');await f.ack(confirmed);
  f.sql.prepare('UPDATE vk_manual_events SET text=? WHERE event_key=?').run('20.10.2026',confirmed.event_key);
  assert.equal((await f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'legacy-owner'})).http,403);
  assert.equal(f.jobs()[0].status,'queued');
});

test('cancel consumes preview; confirm without a preview never creates a job',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();
  assert.match((await f.command('/cancel')).vk_message,/отменена/);assert.equal(f.session(),null);
  assert.match((await f.command('confirm')).vk_message,/Нет действующего preview/);assert.equal(f.jobs().length,0);
});

test('confirmation expires absolutely even when help refreshes session updated_at',async t=>{
  const f=fixture(t);await f.preview();const expires=f.session().expires_at;
  t.mock.timers.tick((SESSION_TTL_SECONDS-1)*1000);await f.command('/help');
  assert.equal(f.session().expires_at,expires);t.mock.timers.tick(1000);
  assert.match((await f.command('confirm')).vk_message,/срок подтверждения истёк/);assert.equal(f.session(),null);assert.equal(f.jobs().length,0);
});

test('source and period changes invalidate the old preview; only the new preview can be confirmed',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();const previous=f.session().preview_id;
  await f.command('21.10.2026');assert.notEqual(f.session().preview_id,previous);assert.equal(f.jobs().length,0);
  assert.equal(f.session().from_ts,1792519200);
  await f.command('period');assert.equal(f.session().step,'period');assert.equal((await f.command('confirm')).job_id,null);
  await f.preview();await f.command('/digest');assert.equal(f.session().step,'chat');assert.equal((await f.command('confirm')).job_id,null);
  assert.equal(f.jobs().length,0);
});

test('invalid replacement period also invalidates pending confirmation',async t=>{
  const f=fixture(t);await f.preview();await f.command('31.02.2026');
  assert.equal(f.session().step,'period');assert.equal((await f.command('confirm')).job_id,null);assert.equal(f.jobs().length,0);
});

test('history changes require a refreshed preview and a new confirm',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();const previous=f.session().preview_id;
  f.insert(2);const changed=await f.command('confirm');
  assert.equal(changed.job_id,null);assert.match(changed.vk_message,/История изменилась/);assert.equal(f.session().expected_count,2);
  assert.notEqual(f.session().preview_id,previous);assert.equal(f.jobs().length,0);
  assert.ok((await f.command('confirm')).job_id);assert.equal(f.jobs().length,1);
});

test('today preview keeps fixed end time rather than silently extending the confirmed period',async t=>{
  const f=fixture(t);f.insert(1,{date:now-60});await f.preview('1');const to=f.session().to_ts;
  t.mock.timers.tick(60000);await f.command('confirm');assert.equal(f.jobs()[0].to_ts,to);assert.equal(to,now);
});

test('a late confirm preceding a replacement preview is rejected without consuming the new preview',async t=>{
  const f=fixture(t);await f.preview();const pending=f.session();
  pending.preview_cmid+=100;f.sql.prepare('UPDATE vk_manual_sessions SET state_json=?').run(JSON.stringify(pending));
  assert.match((await f.command('confirm')).vk_message,/предшествует/);assert.equal(f.session().preview_id,pending.preview_id);assert.equal(f.jobs().length,0);
});

test('confirm must originate from an authorized user; sessions cannot be borrowed and revocation blocks cached commands',async t=>{
  const f=fixture(t);await f.preview();const ownerPreview=f.session().preview_id;
  assert.equal((await f.enqueue('confirm',{from_id:99})).accepted,false);assert.equal(f.jobs().length,0);
  f.env.MANUAL_ALLOWED_USER_IDS+=',99';assert.equal((await f.command('confirm','other-user',{from_id:99})).job_id,null);
  assert.equal(f.session().preview_id,ownerPreview);
  const prepared=await f.prepare('confirm','owner-confirm');Object.assign(prepared,await f.call('/manual/outbox/prepare',prepared));f.env.MANUAL_ALLOWED_USER_IDS='99';
  assert.equal((await f.call('/manual/commands',{event_key:prepared.event_key,execution_id:'owner-confirm',chats})).http,403);
  await f.ack(prepared);
  assert.equal((await f.call('/manual/jobs/start',{job_id:prepared.job_id,execution_id:'owner-confirm'})).http,403);
});

test('preview must have a delivered control response before confirmation can commit a job',async t=>{
  const f=fixture(t);f.insert(1);await f.command('digest');await f.command('1');await f.prepare('20.10.2026');
  const confirm=await f.enqueue('confirm');
  assert.equal((await f.call('/manual/commands',{event_key:confirm.event_key,execution_id:'undelivered',chats})).http,409);assert.equal(f.jobs().length,0);
});

test('generation-off permits UI and confirmation but creates zero jobs, including empty/over-limit previews and forged API fields',async t=>{
  const f=fixture(t,{MANUAL_GENERATION_ENABLED:'false',MANUAL_MAX_MESSAGES:'1'});
  for(const count of [0,2]) {
    if(count) {f.insert(1);f.insert(2);}
    await f.preview();const id=f.session().preview_id;
    const r=await f.command('confirm');assert.match(r.vk_message,/Генерация временно отключена/);assert.equal(r.job_id,null);assert.equal(r.generation_enabled,false);assert.equal(f.session().preview_id,id);
    const retry=await f.command('confirm');assert.equal(retry.job_id,null);assert.equal(f.jobs().length,0);await f.command('cancel');
  }
  const queued=await f.enqueue('confirm');
  const forged=await f.call('/manual/commands',{event_key:queued.event_key,execution_id:'forged',chats,job_id:'forged',confirmed:true,generation_enabled:true,job:{source_peer_id:source},preview:{}});
  assert.equal(forged.job_id,null);assert.equal(f.jobs().length,0);
});

test('generation-off blocks direct start/parts/complete/part ACK and recovery of an existing job',async t=>{
  const f=fixture(t);f.insert(1);await f.preview();const confirmed=await f.prepare('confirm','owner');
  await f.ack(confirmed);await f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'owner'});
  const parts=await f.call('/manual/jobs/parts',{job_id:confirmed.job_id,execution_id:'owner',parts:['fixture']});
  f.env.MANUAL_GENERATION_ENABLED='false';const before=JSON.stringify(f.jobs());
  assert.deepEqual(await f.call('/manual/jobs/start',{job_id:confirmed.job_id,execution_id:'owner',generation_enabled:true}),{http:200,ok:true,enabled:true,generation_enabled:false,run:false});
  for(const path of ['/manual/jobs/parts','/manual/jobs/complete'])assert.equal((await f.call(path,{job_id:confirmed.job_id,execution_id:'owner',parts:['forged']})).http,403);
  assert.equal((await f.call('/manual/ack',{outbox_id:parts.parts[0].outbox_id,vk_message_id:1,execution_id:'owner'})).http,403);
  t.mock.timers.tick(361000);assert.equal((await f.call('/manual/events/claim',{execution_id:'recovery'})).http,410);
  assert.equal((await f.call('/manual/fail',{execution_id:'owner'})).job_id,null);
  assert.equal(JSON.stringify(f.jobs()),before);assert.equal(f.sql.prepare('SELECT sent_at FROM vk_manual_outbox WHERE job_id=?').get(confirmed.job_id).sent_at,null);
});

test('generation-off direct confirm processes only the disabled control reply',async t=>{
  const f=fixture(t,{MANUAL_GENERATION_ENABLED:'false'});f.insert(1);await f.preview();const command=await f.enqueue('confirm');
  const response=await f.call('/manual/commands',{...command,execution_id:'direct',chats});
  assert.equal(response.job_id,null);assert.match(response.vk_message,/Генерация временно отключена/);assert.equal(f.jobs().length,0);
});

test('generation-off start and disabled claim require authorization but never touch D1 or parse a body',async()=>{
  const unavailable=new Proxy({},{get(){throw new Error('D1 must not be touched');}});
  const base={DB:unavailable,DIGEST_API_TOKEN:'fixture',MANUAL_ENABLED:'true',MANUAL_GENERATION_ENABLED:'false',MANUAL_CONTROL_PEER_ID:String(control),MANUAL_ALLOWED_USER_IDS:String(user),MANUAL_COMMUNITY_ID:'__RUNTIME_PRIVATEID_002__'};
  for(const [path,env,expected] of [['/manual/events/claim',{...base,MANUAL_ENABLED:'false'},{error:'Command queue removed'}],['/manual/jobs/start',base,{ok:true,enabled:true,generation_enabled:false,run:false}]]) {
    for(const authorization of [undefined,'Bearer wrong','Bearer fixture']) {
      const headers=authorization?{Authorization:authorization}:{};
      const r=await manualRoute(new Request('https://fixture.invalid'+path,{method:'POST',headers,body:'not-json'}),env);
      assert.equal(r.status,authorization==='Bearer fixture'?(path==='/manual/events/claim'?410:200):401);if(authorization==='Bearer fixture')assert.deepEqual(await r.json(),expected);
    }
    assert.equal((await manualRoute(new Request('https://fixture.invalid'+path,{headers:{Authorization:'Bearer fixture'}}),env)).status,405);
  }
});

test('disabled interface neither claims queued events nor accepts commands, even if the generation flag is true',async t=>{
  const f=fixture(t);await f.enqueue('digest');f.env.MANUAL_ENABLED='false';
  const before=JSON.stringify(f.sql.prepare('SELECT * FROM vk_manual_events').all());
  assert.equal((await f.call('/manual/events/claim',{execution_id:'recovery'})).http,410);
  for(const path of ['/manual/commands','/manual/jobs/start','/manual/jobs/parts','/manual/jobs/complete','/manual/ack','/manual/fail'])assert.equal((await f.call(path,{})).http,503);
  assert.equal((await f.enqueue('digest')).accepted,false);assert.equal(JSON.stringify(f.sql.prepare('SELECT * FROM vk_manual_events').all()),before);assert.equal(f.jobs().length,0);
});

test('all internal APIs reject missing/wrong authorization regardless of flags',async t=>{
  const f=fixture(t);
  for(const enabled of ['false','true'])for(const generation of ['false','true'])for(const path of ['/manual/events/claim','/manual/commands','/manual/jobs/start','/manual/jobs/parts','/manual/jobs/complete','/manual/ack','/manual/fail','/messages/range']) {
    f.env.MANUAL_ENABLED=enabled;f.env.MANUAL_GENERATION_ENABLED=generation;
    assert.equal((await f.call(path,{}, {headers:{Authorization:'Bearer wrong'}})).http,401);
  }
});

function runCode(name,input) {
  const node=graph.nodes.find(n=>n.name===name);
  return vm.runInNewContext('(function(){'+node.parameters.jsCode+'})()',{$json:input,$input:{first:()=>({json:input})},$:()=>({first:()=>({json:{destination_peer_id:control}})})},{timeout:1000});
}
test('actual n8n gate stops disabled starts and requires a confirmed-job envelope',()=>{
  assert.equal(graph.nodes.some(n=>n.name==='Only Claimed Event'),false);
  assert.equal(graph.nodes.some(n=>n.name==='Guard Control Reply'),false);
  for(const value of [{run:false},{run:true},{run:true,generation_enabled:false}])assert.equal(runCode('Only Started Job',value).length,0);
  const valid={run:true,generation_enabled:true,destination_peer_id:control,source_peer_id:source};assert.equal(runCode('Only Started Job',valid).length,1);
  assert.throws(()=>runCode('Manual Command Context',{body:{command_protocol:3}}));
  const exported=JSON.parse(fs.readFileSync(new URL('../n8n/versioned/manual.json',import.meta.url),'utf8'));
  assert.equal('active' in exported,false);
  for(const name of ['Manual Command Context','Only Started Job'])assert.deepEqual(exported.nodes.find(n=>n.name===name).parameters,graph.nodes.find(n=>n.name===name).parameters);
});
