import fs from 'node:fs';
import { validatePages, verifyMembers, verifyVk } from './runtime.mjs';
import { patchOtherDiscussed } from './vcd19-patch.mjs';
import { patchManualReliability } from './vcd26-patch.mjs';
import { directCommandContextCode } from './direct-command-patch.mjs';
import { patchConfirmOnly } from './confirm-only-patch.mjs';

const template=JSON.parse(fs.readFileSync(new URL('../tests/fixtures/production-template.json',import.meta.url),'utf8'));
let nodes=structuredClone(template.nodes), connections={};
for(const n of nodes)if(n.type.includes('lmChatOpenAi'))n.parameters.responsesApiEnabled=true;
const byName=name=>nodes.find(n=>n.name===name);
const api='https://__RUNTIME_HOST_002__';
const apiCred={httpHeaderAuth:{id:'ZfrM6DPqdkv4eKRF',name:'Cloudflare D1 Digest API'}};
const vkCred={httpQueryAuth:{id:'orUgTiiICS5SV0yw',name:'Query Auth account 2'}};
function add(name,type,version,parameters,extra={}) {nodes.push({name,type,typeVersion:version,parameters,...extra});return byName(name);}
function code(name,jsCode,extra={}) {return add(name,'n8n-nodes-base.code',2,{jsCode},extra);}
function connect(from,to,sourceIndex=0,targetIndex=0,type='main') {
  connections[from]??={}; connections[from][type]??=[];
  while(connections[from][type].length<=sourceIndex) connections[from][type].push([]);
  connections[from][type][sourceIndex].push({node:to,type,index:targetIndex});
}
function chain(...names) {for(let i=0;i<names.length-1;i++)connect(names[i],names[i+1]);}
function post(name,path,body) {return add(name,'n8n-nodes-base.httpRequest',4.5,{method:'POST',url:api+path,authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',sendBody:true,specifyBody:'json',jsonBody:body,options:{timeout:30000}}, {credentials:apiCred});}
function memberCheck(name) {return add(name,'n8n-nodes-base.httpRequest',4.5,{url:'https://api.vk.com/method/messages.getConversationMembers',authentication:'genericCredentialType',genericAuthType:'httpQueryAuth',sendQuery:true,queryParameters:{parameters:[{name:'v',value:'5.199'},{name:'peer_id',value:"={{ $('Manual Command Context').first().json.destination_peer_id }}"}]},options:{timeout:15000}}, {credentials:vkCred});}
function send(name) {return add(name,'n8n-nodes-base.httpRequest',4.5,{method:'POST',url:'https://api.vk.com/method/messages.send',authentication:'genericCredentialType',genericAuthType:'httpQueryAuth',sendBody:true,contentType:'form-urlencoded',bodyParameters:{parameters:[{name:'v',value:'5.199'},{name:'peer_id',value:'={{ $json.destination_peer_id }}'},{name:'message',value:'={{ $json.vk_message }}'},{name:'random_id',value:'={{ $json.random_id }}'}]},options:{timeout:15000,redirect:{redirect:{followRedirects:false}},response:{response:{fullResponse:true,neverError:true,responseFormat:'text',outputPropertyName:'body'}}}}, {credentials:vkCred,retryOnFail:false,onError:'continueRegularOutput'});}
function prepareSend(label) {
  post('Prepare '+label+' Delivery','/manual/outbox/prepare','={{ {outbox_id:$json.outbox_id,job_id:$json.job_id,destination_peer_id:$json.destination_peer_id,random_id:$json.random_id,execution_id:String($execution.id)} }}');
  code('Only Prepared '+label,"if($json.send!==true)return [];if($json.delivery_protocol!==2||typeof $json.attempt_id!=='string'||!Number.isSafeInteger($json.random_id)||$json.random_id>=0||$json.destination_peer_id!==$('Manual Command Context').first().json.destination_peer_id)throw new Error('Invalid send reservation');return [{json:$json}];");
  code('Only Accepted '+label,label==='Failure'?"return $json.accepted===true?[{json:{status:'failed',error_notice_api_accepted:true,independently_confirmed:$json.independently_confirmed===true}}]:[];":"if($json.accepted===true)return [{json:$json}];if($json.outcome==='rejected')throw new Error('VK rejected send');return [];");
}
add('VK Manual Webhook','n8n-nodes-base.webhook',2.2,{httpMethod:'POST',path:'__RUNTIME_ROUTE_001__',authentication:'headerAuth',responseMode:'onReceived',options:{responseCode:{values:{responseCode:200}},responseData:'{"accepted":true}'}},{credentials:apiCred});
code('Manual Command Context',directCommandContextCode,{onError:'stopWorkflow',retryOnFail:false});
memberCheck('VK — Check Control Members');
code('Verify Control Members',verifyMembers.toString()+"\nverifyMembers($json,$('Manual Command Context').first().json); return [{json:$('Manual Command Context').first().json}];");
add('Load Manual Chat Config','n8n-nodes-base.dataTable',1.1,{resource:'row',operation:'get',dataTableId:{__rl:true,mode:'list',value:'96piTil0uJZU5TCw',cachedResultName:'vk_chat_config'},returnAll:true},{alwaysOutputData:true});
post('Process Manual Command','/manual/commands',"={{ { event_key: $('Manual Command Context').first().json.event_key, execution_id: String($execution.id), chats: $input.all().map(i=>i.json) } }}").executeOnce=true;
code('Guard Control Reply',"const s=$('Manual Command Context').first().json; if($json.destination_peer_id!==s.destination_peer_id || !$json.vk_message || !Number.isSafeInteger($json.random_id)||$json.random_id>=0 || ($json.job_id && ($json.generation_enabled!==true || $json.confirmed!==true))) throw new Error('Invalid or unconfirmed control reply'); return [{json:$json}];");
send('VK — Send Control Reply');
prepareSend('Control');
code('Verify Control Reply',verifyVk.toString()+"\nconst p=$('Only Prepared Control').first().json;return [{json:{...p,receipt:verifyVk($json,p)}}];");
post('Ack Control Reply','/manual/ack','={{ { ...$json, execution_id:String($execution.id) } }}');
post('Start Manual Job','/manual/jobs/start',"={{ {job_id:$('Guard Control Reply').first().json.job_id,execution_id:String($execution.id)} }}");
code('Only Started Job',"if($json.run!==true || $json.generation_enabled!==true)return []; const s=$('Manual Command Context').first().json;if($json.destination_peer_id!==s.destination_peer_id||$json.source_peer_id===s.destination_peer_id)throw new Error('Source/destination guard');return [{json:$json}];");
add('Read Manual Range','n8n-nodes-base.httpRequest',4.5,{url:api+'/messages/range',authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',sendQuery:true,queryParameters:{parameters:[{name:'peer_id',value:'={{ $json.source_peer_id }}'},{name:'from',value:'={{ $json.from_ts }}'},{name:'to',value:'={{ $json.to_ts }}'},{name:'snapshot_cmid',value:'={{ $json.snapshot_cmid }}'},{name:'limit',value:'500'}]},options:{timeout:30000,pagination:{pagination:{parameters:{parameters:[{name:'after_date',value:'={{ $pageCount===0 ? 0 : $response.body.next_date }}'},{name:'after_cmid',value:'={{ $pageCount===0 ? 0 : $response.body.next_cmid }}'}]},paginationCompleteWhen:'other',completeExpression:'={{ $response.body.has_more === false }}',limitPagesFetched:true,maxRequests:25,requestInterval:100}}}},{credentials:apiCred});
code('Validate Complete Range',validatePages.toString()+"\nreturn [{json:validatePages($input.all().map(i=>i.json),$('Only Started Job').first().json)}];");
const prep=byName('Prepare Digest Batch');
prep.parameters.jsCode=prep.parameters.jsCode.replace("$('Process Chats').item.json","$('Only Started Job').first().json");
// peer_id inside the analysis pipeline always refers to the source. Delivery uses destination_peer_id only.
prep.parameters.jsCode=prep.parameters.jsCode.replace('peer_id: Number(config.peer_id),','peer_id: Number(config.source_peer_id),\n    source_peer_id: Number(config.source_peer_id),\n    destination_peer_id: Number(config.destination_peer_id),\n    job_id: config.job_id,\n    from_ts: config.from_ts, to_ts: config.to_ts,');
byName('Extract Photos for Vision').parameters.jsCode=byName('Extract Photos for Vision').parameters.jsCode.replace('return result;',"if(!result.length) throw new Error('Фото есть, но получить адреса для анализа не удалось');\nreturn result;");
for(const n of nodes.filter(n=>n.type==='n8n-nodes-base.dataTable'))n.parameters.resource='row';
byName('Lookup Vision Cache').alwaysOutputData=true;
byName('Save Vision Cache').onError='continueRegularOutput';
// Carry the requested interval into the normal formatter, including the year.
const fmt=byName('Format VK Digest');
fmt.parameters.jsCode=fmt.parameters.jsCode.replace("day: '2-digit',","year: 'numeric',\n      day: '2-digit',");
fmt.parameters.jsCode=fmt.parameters.jsCode.replace(/const firstDate =[\s\S]*?const lines = \[\];/,"const firstDate = formatDate(batch.from_ts);\nconst lastDate = formatDate(batch.to_ts);\nconst lines = [];\n");
fmt.parameters.jsCode=fmt.parameters.jsCode.replace('${lastDate} · ${batch.message_count} сообщений','${lastDate} (${batch.timezone}; конец не включён) · ${batch.message_count} сообщений');
fmt.parameters.jsCode=fmt.parameters.jsCode.replace('peer_id:\n      Number(\n        batch.peer_id\n      ),','source_peer_id: Number(batch.source_peer_id),\n    destination_peer_id: Number(batch.destination_peer_id),\n    job_id: batch.job_id,');
code('Split Manual Digest',"const s=$json;const chars=Array.from(String(s.vk_message||''));if(!chars.length)throw new Error('Empty digest');const chunks=[];while(chars.length){let n=0,units=0;while(n<chars.length&&units+chars[n].length<=3400){units+=chars[n].length;n++;}if(n<chars.length){let split=chars.slice(0,n).lastIndexOf('\\n');if(split<Math.floor(n*0.6))split=chars.slice(0,n).lastIndexOf(' ');if(split>Math.floor(n*0.6))n=split;}const text=chars.splice(0,n).join('').trim();if(text)chunks.push(text);}return [{json:{job_id:s.job_id,parts:chunks.map((t,i)=>chunks.length>1?`📨 Часть ${i+1}/${chunks.length}\\n\\n${t}`:t)}}];");
memberCheck('VK — Recheck Control Members');
code('Verify Final Audience',verifyMembers.toString()+"\nverifyMembers($json,$('Manual Command Context').first().json);return [{json:$('Split Manual Digest').first().json}];");
post('Persist Manual Parts','/manual/jobs/parts','={{ {...$json,execution_id:String($execution.id)} }}');
code('Expand Manual Parts',"const s=$('Only Started Job').first().json;return $json.parts.map(p=>{if(p.destination_peer_id!==s.destination_peer_id||p.destination_peer_id===s.source_peer_id||p.random_id>=0)throw new Error('Delivery guard');return {json:p};});");
add('Send Manual Parts','n8n-nodes-base.splitInBatches',3,{batchSize:1,options:{}});
send('VK — Send Manual Part');
prepareSend('Part');
code('Verify Manual Part',verifyVk.toString()+"\nconst p=$('Only Prepared Part').item.json;return [{json:{...p,receipt:verifyVk($json,p)}}];");
post('Ack Manual Part','/manual/ack','={{ {...$json,execution_id:String($execution.id)} }}');
post('Complete Manual Job','/manual/jobs/complete',"={{ {job_id:$('Only Started Job').first().json.job_id,execution_id:String($execution.id)} }}");
post('Mark Manual Failure','/manual/fail','={{ {execution_id:String($execution.id)} }}');
code('Only Failure Notice',"return $json.notify===true?[{json:$json}]:[];");
// A membership check failure must not disclose a digest or error details to an unapproved audience.
memberCheck('VK — Check Failure Audience');
code('Verify Failure Audience',verifyMembers.toString()+"\nverifyMembers($json,$('Manual Command Context').first().json);return [{json:$('Only Failure Notice').first().json}];");
send('VK — Send Failure Notice');
prepareSend('Failure');
code('Verify Failure Notice',verifyVk.toString()+"\nconst p=$('Only Prepared Failure').first().json;return [{json:{...p,receipt:verifyVk($json,p)}}];");
post('Ack Failure Notice','/manual/ack','={{ {...$json,execution_id:String($execution.id)} }}');

const keep=new Set(nodes.map(n=>n.name));
for(const [name,types]of Object.entries(template.connections))if(keep.has(name))for(const [type,outputs]of Object.entries(types))outputs.forEach((targets,i)=>targets.forEach(t=>{if(keep.has(t.node))connect(name,t.node,i,t.index,type);}));
connections['Prepare Digest Batch'].main[0]=[{node:'Has Photos?',type:'main',index:0}];
connect('Coverage OK?','Format VK Digest',0);
connect('Check Repaired Digest Coverage','Format VK Digest');
chain('VK Manual Webhook','Manual Command Context','VK — Check Control Members','Verify Control Members','Load Manual Chat Config','Process Manual Command','Guard Control Reply','Prepare Control Delivery','Only Prepared Control','VK — Send Control Reply','Verify Control Reply','Ack Control Reply','Only Accepted Control','Start Manual Job','Only Started Job','Read Manual Range','Validate Complete Range','Prepare Digest Batch');
chain('Format VK Digest','Split Manual Digest','VK — Recheck Control Members','Verify Final Audience','Persist Manual Parts','Expand Manual Parts','Send Manual Parts');
connect('Send Manual Parts','Prepare Part Delivery',1);
chain('Prepare Part Delivery','Only Prepared Part','VK — Send Manual Part','Verify Manual Part','Ack Manual Part','Only Accepted Part','Send Manual Parts');
connect('Send Manual Parts','Complete Manual Job',0);
chain('Mark Manual Failure','Only Failure Notice','VK — Check Failure Audience','Verify Failure Audience','Prepare Failure Delivery','Only Prepared Failure','VK — Send Failure Notice','Verify Failure Notice','Ack Failure Notice','Only Accepted Failure');
const excludeErrors=new Set(['VK Manual Webhook','Manual Command Context','Mark Manual Failure','Only Failure Notice','VK — Check Failure Audience','Verify Failure Audience','VK — Send Failure Notice','Verify Failure Notice','Save Vision Cache']);
for(const name of ['VK — Send Control Reply','VK — Send Manual Part','Ack Control Reply','Ack Manual Part','Prepare Failure Delivery','Only Prepared Failure','Ack Failure Notice','Only Accepted Failure'])excludeErrors.add(name);
const subnodeNames=nodes.filter(n=>n.type.includes('lmChat')).map(n=>n.name);
for(const n of nodes)if(!excludeErrors.has(n.name)&&!subnodeNames.includes(n.name)) {n.onError='continueErrorOutput';connect(n.name,'Mark Manual Failure',n.type==='n8n-nodes-base.if'||n.type==='n8n-nodes-base.splitInBatches'?2:1);}
for(const name of ['Ack Control Reply','Ack Manual Part','Ack Failure Notice']){byName(name).onError='stopWorkflow';byName(name).retryOnFail=false;}

({nodes,connections}=patchOtherDiscussed({nodes,connections}));
export const graph=patchConfirmOnly(patchManualReliability({name:'VK Chat Summary — Manual Digest',nodes,connections,sourceVersionId:template.sourceVersionId}));
({nodes,connections}=graph);
const handles=Object.fromEntries(nodes.map((n,i)=>[n.name,'n'+i]));
const sample={peer_id:__RUNTIME_CHAT_001__,source_peer_id:__RUNTIME_CHAT_001__,destination_peer_id:__RUNTIME_CHAT_005__,chat_name:'Демо-сообщество',timezone:'Asia/Omsk',job_id:'sample-job',outbox_id:1,from_ts:1792458000,to_ts:1792544400,snapshot_cmid:100,expected_count:1,author_ids:[1],messages:[],coverage_ok:true,summary:'Пример',message_text:'Пример',image_url:'https://example.invalid/photo.jpg',cache_hit:true,vision_status:'success',vision_cache_mode:'all_cached',photo_owner_id:1,photo_id:1,vision_description:'Пример',content_type:'photo',visible_text:'',vk_message:'Пример',random_id:-1};
function serialize(value,key='') {
  if(typeof value==='string')return value.startsWith('=')&&value.includes('{{')&&key!=='jsCode'?'expr('+JSON.stringify(value.slice(1))+')':JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(v=>serialize(v)).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).map(([k,v])=>JSON.stringify(k)+':'+serialize(v,k)).join(',')+'}';
  return JSON.stringify(value);
}
const declarations=[];
for(const n of [...nodes.filter(n=>subnodeNames.includes(n.name)),...nodes.filter(n=>!subnodeNames.includes(n.name))]) {
  const factory=subnodeNames.includes(n.name)?'languageModel':n.type.endsWith('webhook')?'trigger':'node';
  const conf={name:n.name,parameters:n.parameters};
  for(const k of ['alwaysOutputData','executeOnce','onError','retryOnFail','maxTries','waitBetweenTries'])if(n[k]!==undefined)conf[k]=n[k];
  let confString=serialize(conf).slice(0,-1);
  if(n.credentials)confString+=',credentials:{'+Object.entries(n.credentials).map(([k,v])=>JSON.stringify(k)+':newCredential('+JSON.stringify(v.name)+','+JSON.stringify(v.id)+')').join(',')+'}';
  const sub=Object.entries(connections).find(([_,ts])=>ts.ai_languageModel?.some(arr=>arr.some(t=>t.node===n.name)));
  if(sub)confString+=',subnodes:{model:'+handles[sub[0]]+'}';
  confString+='}';
  declarations.push(`const ${handles[n.name]} = ${factory}({type:${JSON.stringify(n.type)},version:${n.typeVersion},config:${confString},output:[${serialize(sample)}]});`);
}
let sdk="import {workflow,node,trigger,languageModel,newCredential,expr} from '@n8n/workflow-sdk';\n"+declarations.join('\n')+"\nexport default workflow('vcd-manual-digest','VK Chat Summary — Manual Digest')";
for(const n of nodes.filter(n=>!subnodeNames.includes(n.name)))sdk+=`\n.add(${handles[n.name]})`;
for(const [from,types]of Object.entries(connections))for(const [type,outputs]of Object.entries(types))if(type==='main')outputs.forEach((targets,i)=>targets.forEach(t=>{sdk+=`\n.add(${handles[from]}.output(${i}).to(${handles[t.node]}.input(${t.index})))`;}));
const members=nodes.filter(n=>n.name!=='VK Manual Webhook').map(n=>handles[n.name]);
sdk+=`\n.group('Сформировать ручной дайджест',[${members.join(',')}],{description:'Обрабатывает команды управляющей беседы, проверяет период и публикует текст с анализом исходных фотографий.'});\n`;
export {sdk};
if(process.argv.includes('--print-sdk'))process.stdout.write(sdk);
if(process.argv.includes('--print-graph'))process.stdout.write(JSON.stringify(graph,null,2));
// Generated artifacts; this command never calls n8n or any external service.
if(process.argv.includes('--write')) {
  fs.writeFileSync(new URL('./manual-digest.sdk.ts',import.meta.url),sdk);
  fs.writeFileSync(new URL('./manual-digest.candidate.workflow.json',import.meta.url),JSON.stringify(graph,null,2)+'\n');
}
