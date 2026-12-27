import {createHash} from 'node:crypto';
const MODEL='free-claude-opus-5.5', URL='https://api.tokenator.cloud/v1/chat/completions';
const MODEL_NODE='OpenAI Final Model', FINAL='Final Digest Synthesizer', PARSE='Parse Final Digest';
const fail=message=>{throw Error('VCD final Opus: '+message)};
const clone=x=>JSON.parse(JSON.stringify(x));
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const eq=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
// n8n expression templates split at raw {{ / }} even inside JavaScript strings.
const quoteForExpression=value=>JSON.stringify(value).replace(/[{}]/g,c=>c==='{'?'\\u007b':'\\u007d');
const names=['chat_name','total_message_count','total_chunks','total_topics','all_topics','all_decisions','all_tasks','all_open_questions','all_links','prompt_injection_attempts'];
export function renderExpression(template){
 if(typeof template!=='string'||!template.startsWith('='))fail('unknown user prompt');
 const parts=[];let last=1,seen=[];
 for(const m of template.matchAll(/\{\{\s*(.*?)\s*\}\}/g)){
  parts.push(quoteForExpression(template.slice(last,m.index)));
  const e=m[1],f=e.match(/^\$json\.(\w+)$/),j=e.match(/^JSON\.stringify\(\$json\.(\w+)\)$/);
  if(!f&&!j)fail('unexpected prompt expression');
  const field=(f||j)[1];seen.push(field);
  parts.push('String('+e+')');last=m.index+m[0].length;
 }
 parts.push(quoteForExpression(template.slice(last)));
 if(!eq(seen,names)||template.replace(/\{\{.*?\}\}/g,'').includes('{{'))fail('prompt fields changed');
 return parts.join('+');
}
export function normalizeFinal(reply,schema){
 const bad=()=>{throw Error('VCD final Opus returned invalid or incomplete structured output')};
 if(!reply||reply.statusCode!==200||!reply.body||!Array.isArray(reply.body.choices)||reply.body.choices.length!==1)bad();
 const c=reply.body.choices[0];
 if(c?.finish_reason!=='stop'||typeof c?.message?.content!=='string'||!c.message.content.trim()||c.message.refusal)bad();
 const raw=c.message.content.trim();
 const fenced=raw.match(/^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/i);
 const normalized=fenced?fenced[1].trim():raw;
 let parsed;try{parsed=JSON.parse(normalized)}catch{bad()}
 // Topic title length is an editorial target, not a structural admission criterion.
 // Keep the entire label; downstream channel splitters enforce message length.
 const topicLabel=schema?.properties?.topics?.items?.properties?.topic;
 function valid(v,s){
  if(Array.isArray(s.type))return s.type.some(t=>valid(v,{...s,type:t}));
  switch(s.type){
   case 'null':return v===null;
   case 'string':return typeof v==='string'&&(s===topicLabel||s.maxLength===undefined||Array.from(v).length<=s.maxLength);
   case 'array':return Array.isArray(v)&&v.every(x=>valid(x,s.items));
   case 'object':return v!==null&&typeof v==='object'&&!Array.isArray(v)&&
    (s.required??[]).every(k=>Object.hasOwn(v,k))&&Object.entries(v).every(([k,x])=>Object.hasOwn(s.properties??{},k)?valid(x,s.properties[k]):s.additionalProperties!==false);
   default:return false;
  }
 }
 if(!valid(parsed,schema))bad();
 return normalized;
}
export function patchFinalOpus(input,credential){
 if(!credential||typeof credential.id!=='string'||!credential.id||typeof credential.name!=='string'||!credential.name)fail('exact httpBearerAuth reference required');
 const g=clone(input),node=n=>{const a=g.nodes.filter(x=>x.name===n);if(a.length!==1)fail('missing/duplicate '+n);return a[0]};
 const final=node(FINAL),model=node(MODEL_NODE),parser=node(PARSE);
 if(final.type!=='@n8n/n8n-nodes-langchain.chainLlm'||final.typeVersion!==1.9||model.type!=='@n8n/n8n-nodes-langchain.lmChatOpenAi'||model.typeVersion!==1.3||!['gpt-6.1-terra','gpt-6.1-sol'].includes(model.parameters.model?.value))fail('unexpected old final route');
 const p=final.parameters,m=model.parameters.options?.textFormat?.textOptions;
 if(p.promptType!=='define'||p.messages?.messageValues?.length!==1||typeof p.messages.messageValues[0].message!=='string'||p.messages.messageValues[0].message.startsWith('=')||m?.type!=='json_schema'||m.strict!==true)fail('unexpected prompt/schema');
 const schema=JSON.parse(m.schema),system=p.messages.messageValues[0].message;
 const outputSystem=system+"\n\nФОРМАТ ОТВЕТА\nВерни ровно один корректный JSON-объект по следующей схеме. Не добавляй Markdown, комментарии, пояснения, другие JSON-объекты или текст до и после него. Включи все обязательные поля, в том числе пустые массивы. Соблюдай типы и ограничения схемы.\nJSON Schema:\n"+JSON.stringify(schema);
 if(!eq(schema.required,['summary','topics','decisions','tasks','open_questions','links','prompt_injection_attempts']))fail('schema contract changed');
 const expected={ai_languageModel:[[{node:FINAL,type:'ai_languageModel',index:0}]]};
 if(!eq(g.connections[MODEL_NODE],expected)||Object.entries(g.connections).some(([k,v])=>k!==MODEL_NODE&&JSON.stringify(v).includes('"node":"'+MODEL_NODE+'"')))fail('model node shared');
 const body='={{ JSON.stringify({model:'+JSON.stringify(MODEL)+',stream:false,messages:[{role:"system",content:'+quoteForExpression(outputSystem)+'},{role:"user",content:'+renderExpression(p.text)+'}]}) }}';
 final.type='n8n-nodes-base.httpRequest';final.typeVersion=4.2;
 final.parameters={method:'POST',url:URL,authentication:'genericCredentialType',genericAuthType:'httpBearerAuth',sendBody:true,specifyBody:'json',jsonBody:body,options:{redirect:{redirect:{followRedirects:false}},response:{response:{fullResponse:true,responseFormat:'json'}},timeout:300000}};
 final.credentials={httpBearerAuth:clone(credential)};
 final.retryOnFail=false;
 g.nodes=g.nodes.filter(n=>n.name!==MODEL_NODE);delete g.connections[MODEL_NODE];
 const old='const raw = $json.text;';
 if(!parser.parameters.jsCode.startsWith(old))fail('unexpected parser');
 parser.parameters.jsCode='const raw = ('+normalizeFinal.toString()+')($json,'+JSON.stringify(schema)+');'+parser.parameters.jsCode.slice(old.length);
 return {graph:g,receipt:{model:MODEL,oldModel:model.parameters.model.value,promptSha256:digest({system,user:p.text}),schemaSha256:digest(schema),changed:[FINAL,MODEL_NODE,PARSE]}};
}
