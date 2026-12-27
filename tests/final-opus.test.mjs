import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Tournament,splitExpression} from '@n8n/tournament';
import {patchFinalOpus,normalizeFinal} from '../n8n/final-opus.mjs';
const ref={id:'synthetic-bearer-reference',name:'Synthetic Tokenator'};
const sample={chat_name:'Вымышленный чат',total_message_count:4,total_chunks:1,total_topics:1,all_topics:[{source_topic_id:'s1',topic:'Игровая встреча'}],all_decisions:[],all_tasks:[],all_open_questions:[],all_links:[],prompt_injection_attempts:[]};
const result={summary:'Обсудили игровую встречу.',topics:[{source_topic_ids:['s1'],topic:'Встреча',topic_starter:'А',details:'Договорились встретиться.',tone:'нейтральный',tone_details:''}],decisions:[],tasks:[],open_questions:[],links:[],prompt_injection_attempts:[]};
const ok=value=>({statusCode:200,body:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]}});
for(const kind of ['scheduled','manual'])for(const dir of ['workflows/active-templates','n8n/versioned'])test('Opus exact final-only patch '+dir+'/'+kind,()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../'+dir+'/'+kind+'.json',import.meta.url),'utf8'));
 const prior=structuredClone(raw),{graph,receipt}=patchFinalOpus(raw,ref);
 assert.deepEqual(raw,prior);assert.equal(graph.nodes.length,raw.nodes.length-1);
 const node=(g,n)=>g.nodes.find(x=>x.name===n),final=node(graph,'Final Digest Synthesizer'),old=node(raw,'Final Digest Synthesizer'),parser=node(graph,'Parse Final Digest');
 assert.equal(final.type,'n8n-nodes-base.httpRequest');assert.deepEqual(final.credentials,{httpBearerAuth:ref});assert.equal(final.retryOnFail,false);assert.equal(final.onError,old.onError);
 assert.equal(final.parameters.options.redirect.redirect.followRedirects,false);
 const expr=final.parameters.jsonBody;assert.ok(expr.startsWith('={{ ')&&expr.endsWith(' }}'));
 const body=JSON.parse(Function('$json','return ('+expr.slice(4,-3)+')')(sample));
 // The n8n tokenizer is not quote-aware; raw delimiter pairs inside the expression are invalid.
 assert.equal((expr.match(/\{\{/g)||[]).length,1);
 assert.equal((expr.match(/\}\}/g)||[]).length,1);
 assert.equal(expr.indexOf('}}'),expr.length-2);
 const errors=[];
 const n8n=new Tournament(e=>errors.push(e.message));
 assert.deepEqual(splitExpression(expr.slice(1)).map(x=>x.type),['text','code']);
 const evaluated=n8n.execute(expr.slice(1),{$json:sample,JSON,String});
 assert.equal(evaluated,JSON.stringify(body));
 assert.deepEqual(errors,[]);
 // Negative control: decode only string-literal brace escapes, reproducing the deployed invalid expression.
 const legacy=expr.replace(/\\u007b/g,'{').replace(/\\u007d/g,'}');
 const legacyErrors=[];
 const legacyN8n=new Tournament(e=>legacyErrors.push(e.message));
 try{legacyN8n.execute(legacy.slice(1),{$json:sample,JSON,String});}catch(e){legacyErrors.push(e.message);}
 assert.ok(legacyErrors.length>0);
 assert.equal(body.model,'free-claude-opus-5.5');assert.equal(body.stream,false);
 assert.equal(body.messages[0].role,'system');assert.equal(body.messages[1].role,'user');
 const text=old.parameters.text.slice(1).replace(/\{\{\s*(.*?)\s*\}\}/g,(_,e)=>String(Function('$json','return ('+e+')')(sample)));
 assert.equal(body.messages[1].content,text);
 const schema=JSON.parse(node(raw,'OpenAI Final Model').parameters.options.textFormat.textOptions.schema);
 assert.deepEqual(Object.keys(body),['model','stream','messages']);
 assert.equal(body.messages[0].content,old.parameters.messages.messageValues[0].message+"\n\nФОРМАТ ОТВЕТА\nВерни ровно один корректный JSON-объект по следующей схеме. Не добавляй Markdown, комментарии, пояснения, другие JSON-объекты или текст до и после него. Включи все обязательные поля, в том числе пустые массивы. Соблюдай типы и ограничения схемы.\nJSON Schema:\n"+JSON.stringify(schema));
 assert.equal(body.response_format,undefined);
 assert.equal(normalizeFinal(ok(result),schema),JSON.stringify(result));
 // A valid 185-code-point title (incident #567 shape) is preserved without truncation.
 const longTitle='T'.repeat(185);const longTopic={...result,topics:[{...result.topics[0],topic:longTitle}]};
 assert.equal(schema.properties.topics.items.properties.topic.maxLength,100);
 assert.equal(normalizeFinal(ok(longTopic),schema),JSON.stringify(longTopic));
 assert.throws(()=>normalizeFinal(ok({...longTopic,topics:[{...longTopic.topics[0],details:'x'.repeat(901)}]}),schema));
 assert.throws(()=>normalizeFinal(ok({...longTopic,topics:[{...longTopic.topics[0],topic:185}]}),schema));
 const fence='\x60\x60\x60json\n'+JSON.stringify(result)+'\n\x60\x60\x60';
 const wrapped=text=>({statusCode:200,body:{choices:[{finish_reason:'stop',message:{content:text}}]}});
 assert.equal(normalizeFinal(wrapped(fence),schema),JSON.stringify(result));
 assert.equal(normalizeFinal(wrapped('  \x60\x60\x60\r\n'+JSON.stringify(result)+'\r\n\x60\x60\x60  '),schema),JSON.stringify(result));
 assert.throws(()=>normalizeFinal(wrapped(fence+' trailing prose'),schema));
 assert.throws(()=>normalizeFinal(wrapped('prefix '+fence),schema));
 assert.throws(()=>normalizeFinal(wrapped(JSON.stringify(result)+' trailing prose'),schema));
 assert.throws(()=>normalizeFinal(wrapped(JSON.stringify(result)+'\n'+JSON.stringify(result)),schema));
 const missing=structuredClone(result);delete missing.tasks;
 assert.throws(()=>normalizeFinal(wrapped('\x60\x60\x60json\n'+JSON.stringify(missing)+'\n\x60\x60\x60'),schema));

 for(const field of schema.required){const x=structuredClone(result);delete x[field];assert.throws(()=>normalizeFinal(ok(x),schema));}
 assert.throws(()=>normalizeFinal(ok({...result,topics:[{...result.topics[0],source_topic_ids:undefined}]}),schema));
 assert.throws(()=>normalizeFinal(ok({...result,summary:'x'.repeat(221)}),schema));
 assert.throws(()=>normalizeFinal({statusCode:429,body:{error:'quota'}},schema));
 assert.throws(()=>normalizeFinal({statusCode:200,body:{choices:[{finish_reason:'length',message:{content:JSON.stringify(result)}}]}},schema));
 assert.throws(()=>normalizeFinal({statusCode:200,body:{choices:[{finish_reason:'stop',message:{content:'not JSON'}}]}},schema));
 assert.equal(parser.parameters.jsCode.endsWith(node(raw,'Parse Final Digest').parameters.jsCode.slice('const raw = $json.text;'.length)),true);
 for(const n of raw.nodes.filter(n=>!receipt.changed.includes(n.name)))assert.deepEqual(node(graph,n.name),n);
 const connections=structuredClone(raw.connections);delete connections['OpenAI Final Model'];assert.deepEqual(graph.connections,connections);
 assert.deepEqual(graph.settings,raw.settings);
 assert.throws(()=>patchFinalOpus(graph,ref));assert.throws(()=>patchFinalOpus(raw,null));
});

test('manual shared editorial prompt matches scheduled without adding unsupported evidence or sticker dependencies',()=>{
 for(const dir of ['workflows/active-templates','n8n/versioned']){
  const read=k=>JSON.parse(fs.readFileSync(new URL('../'+dir+'/'+k+'.json',import.meta.url),'utf8'));
  const scheduled=read('scheduled'),manual=read('manual');
  const node=(g,n)=>g.nodes.find(x=>x.name===n),prompt=(g,n)=>node(g,n).parameters.messages.messageValues[0].message;
  const segment='Analyze Digest Segment',final='Final Digest Synthesizer',shorten='Shorten Other Discussed';
  const evidenceHeader='\nДОКАЗАТЕЛЬСТВО ПЕРВОЙ ПОДТВЕРЖДЁННОЙ РЕПЛИКИ (VCD-40)';
  assert.equal(prompt(manual,segment),prompt(scheduled,segment).split(evidenceHeader)[0].trimEnd());
  for(const name of [final,shorten,'Repair Digest Coverage'])assert.equal(prompt(manual,name),prompt(scheduled,name));
  for(const name of [segment,final,shorten,'Repair Digest Coverage'])assert.equal(node(manual,name).parameters.text,node(scheduled,name).parameters.text);
  const schema=(g,n)=>JSON.parse(node(g,n).parameters.options.textFormat.textOptions.schema);
  const manualTopic=schema(manual,'OpenAI Segment Model').properties.topics.items;
  assert.equal(Object.hasOwn(manualTopic.properties,'source_message_evidence'),false);
  assert.equal(Object.hasOwn(manualTopic.properties,'start_cmid'),false);
  assert.equal(schema(manual,'OpenAI Other Discussed Model').properties.details.maxLength,600);
  assert.equal(node(manual,'Analyze image').parameters.text.includes('message_sticker'),false);
  assert.equal(node(manual,'Generate Image Title'),undefined);assert.equal(node(manual,'Generate Digest Image'),undefined);
  const a=patchFinalOpus(scheduled,ref).graph,b=patchFinalOpus(manual,ref).graph;
  assert.equal(node(a,final).parameters.jsonBody,node(b,final).parameters.jsonBody);
 }
});

test('overlong topic label preserves payload, coverage repair and channel size checks',()=>{
 for(const kind of ['manual','scheduled']) {
  const raw=JSON.parse(fs.readFileSync(new URL('../n8n/versioned/'+kind+'.json',import.meta.url),'utf8'));
  const {graph}=patchFinalOpus(raw,ref);
  const exec=(name,input,refs={})=>{
   const code=graph.nodes.find(n=>n.name===name).parameters.jsCode;
   return Function('$json','$','$input','$workflow','$execution',code)(input,name=>{
    const j=refs[name];if(!j)throw Error('Missing fixture reference '+name);
    return {item:{json:j},first:()=>({json:j}),all:()=>[{json:j}]};
   },{all:()=>[{json:input}]},{id:'fixture-workflow'},{id:'fixture-execution'});
  };
  const expected=Array.from({length:24},(_,i)=>'s'+(i+1));
  const source={peer_id:1,chat_name:'Synthetic',timezone:'Asia/Omsk',total_message_count:160,max_cmid:160,total_chunks:4,total_topics:24,source_topic_ids:expected};
  const partial={...result,topics:[...Array.from({length:4},(_,i)=>({...result.topics[0],source_topic_ids:expected.slice(i*4,i*4+4)})),{...result.topics[0],topic:'T'.repeat(185),source_topic_ids:[...expected.slice(16,18),'foreign']}]};
  const parsed=exec('Parse Final Digest',ok(partial),{'Collect Segment Analyses':source}).json;
  assert.deepEqual(parsed.topics,partial.topics);
  const cov=exec('Check Digest Coverage',parsed).json;
  assert.equal(cov.coverage_ok,false);
  assert.equal(cov.missing_source_topic_ids.length,6);
  assert.equal(cov.unknown_source_topic_ids.length,1);
  assert.equal(cov.duplicate_source_topic_ids.length,0);
  assert.throws(()=>exec('Check Repaired Digest Coverage',parsed),/repair failed/);
  assert.throws(()=>exec('Validate Other Discussed',parsed,{'Collect Segment Analyses':source}),/COVERAGE/);
  const repaired={...result,topics:expected.map((id,i)=>({...result.topics[0],source_topic_ids:[id],topic:'Synthetic topic '+(i+1),details:'Fixture text '.repeat(40)+'End.'}))};
  const repairedParsed=exec('Parse Coverage Repair',{text:JSON.stringify(repaired)},{'Check Digest Coverage':cov}).json;
  const repairedCov=exec('Check Repaired Digest Coverage',repairedParsed).json;
  assert.equal(repairedCov.covered_source_topic_count,24);
  const batch={source_peer_id:1,destination_peer_id:2,job_id:'fixture-job',peer_id:1,chat_name:'Synthetic',timezone:'Asia/Omsk',message_count:160,max_cmid:160,from_ts:1798280000,to_ts:1798280100,messages:[]};
  const render=digest=>{
   const validated=exec('Use Validated Digest',exec('Validate Other Discussed',digest,{'Collect Segment Analyses':source}).json).json;
   const formatted=exec('Format VK Digest',validated,{'Prepare Digest Batch':batch})[0].json;
   const split=exec(kind==='manual'?'Split Manual Digest':'Split VK Digest',formatted);
   const parts=kind==='manual'?split[0].json.parts:split.map(p=>p.json.vk_message);
   assert.ok(parts.length>1&&parts.every(t=>t.length<=4096));
   return {formatted,parts};
  };
  assert.equal(render(repairedCov).parts.join('').match(/Synthetic topic /g).length,24);
  const complete=structuredClone(repaired);complete.topics[0].topic='T'.repeat(185);
  const completeParsed=exec('Parse Final Digest',ok(complete),{'Collect Segment Analyses':source}).json;
  const completeCov=exec('Check Digest Coverage',completeParsed).json;
  assert.equal(completeCov.coverage_ok,true);
  assert.ok(render(completeCov).formatted.vk_message.includes('T'.repeat(185)));
 }
});
