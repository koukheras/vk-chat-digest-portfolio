// Embedded in existing Code nodes. Optional metadata never queries another node.
export function timestampFlow(){
 const int=n=>typeof n==='number'&&Number.isSafeInteger(n);
 const id=n=>int(n)&&n>0;
 const stamp=n=>id(n)&&n<=253402300799;
 const same=(a,b)=>!!a&&!!b&&JSON.stringify(a)===JSON.stringify(b);
 const count=x=>x?.message_count??x?.total_message_count;
 function identity(x,s){return !!x&&!!s&&x.peer_id===s.peer_id&&x.max_cmid===s.max_cmid&&count(x)===s.message_count&&x.timezone===s.timezone;}
 function scope(batch){
  if(!batch||!id(batch.peer_id)||!int(batch.source_after_cmid)||batch.source_after_cmid<0||!id(batch.max_cmid)||!Array.isArray(batch.messages)||batch.message_count!==batch.messages.length||typeof batch.timezone!=='string')return null;
  return {peer_id:batch.peer_id,after_cmid:batch.source_after_cmid,max_cmid:batch.max_cmid,message_count:batch.message_count,timezone:batch.timezone,from_ts:batch.from_ts??null,to_ts:batch.to_ts??null};
 }
 const signature=s=>JSON.stringify([s.peer_id,s.after_cmid,s.max_cmid,s.message_count,s.timezone,s.from_ts,s.to_ts]);
 function validScope(s){return s&&id(s.peer_id)&&int(s.after_cmid)&&s.after_cmid>=0&&id(s.max_cmid)&&id(s.message_count)&&typeof s.timezone==='string'&&s.timezone.length>0&&(s.from_ts===null||stamp(s.from_ts))&&(s.to_ts===null||stamp(s.to_ts));}
 function validKey(key,s){return typeof key==='string'&&key.length<512&&key.includes('|')&&key.endsWith('|'+signature(s));}
 function record(m,peer){
  const r=m.reply_message;
  return {cmid:m.conversation_message_id,date:m.date,text:typeof m.text==='string'?m.text:'',peer_id:m.peer_id??peer,
   forwarded:Array.isArray(m.fwd_messages)&&m.fwd_messages.length>0,
   reply:r?{cmid:r.conversation_message_id??null,peer_id:r.peer_id??peer,date:r.date??null,text:typeof r.text==='string'?r.text:null}:null};
 }
 function validRecord(m,s){return m&&id(m.cmid)&&m.cmid>s.after_cmid&&m.cmid<=s.max_cmid&&stamp(m.date)&&m.peer_id===s.peer_id&&(s.from_ts===null||m.date>=s.from_ts)&&(s.to_ts===null||m.date<s.to_ts);}
 function context(batch,messages,executionId,releaseTs){
  try{
   const s=scope(batch);if(!validScope(s)||typeof executionId!=='string'||!executionId||!stamp(releaseTs)||!Array.isArray(messages))return null;
   const rows=messages.map(m=>record(m,s.peer_id));
   if(rows.some(m=>!validRecord(m,s))||new Set(rows.map(m=>m.cmid)).size!==rows.length)return null;
   return {kind:'vcd43-context',scope:s,batch_key:executionId+'|'+signature(s),release_ts:releaseTs,records:rows};
  }catch{return null;}
 }
 function validQuote(q){return typeof q==='string'&&q.isWellFormed()&&Array.from(q).length>=20&&Array.from(q).length<=120&&(q.match(/[\p{L}\p{N}]{4,}/gu)||[]).length>=2;}
 function segment(chunk,rawTopics,topics){
  try{
   const c=chunk.timestamp_context,s=c?.scope,allowed=chunk.active_cmids;
   if(c?.kind!=='vcd43-context'||!validScope(s)||!identity(chunk,s)||!validKey(c.batch_key,s)||chunk.time_batch_key!==c.batch_key||!same(s,chunk.provenance_scope)||!Array.isArray(allowed)||!Array.isArray(c.records)||c.records.length!==chunk.chunk_message_count||!same(allowed,c.records.map(m=>m.cmid))||new Set(allowed).size!==allowed.length||c.records.some(m=>!validRecord(m,s))||!Array.isArray(rawTopics)||rawTopics.length!==topics.length)return null;
   const by_source_topic={};
   topics.forEach((t,i)=>{
    const raw=rawTopics[i],ev=raw?.source_message_evidence;
    let evidence=[];
    if(/^c\d+_t\d+$/.test(t.source_topic_id)&&Array.isArray(ev)&&ev.length>0&&ev.length<=2&&new Set(ev.map(e=>e?.cmid)).size===ev.length&&ev.every(e=>id(e?.cmid)&&allowed.includes(e.cmid)&&validQuote(e.quote)&&c.records.find(m=>m.cmid===e.cmid)?.text.includes(e.quote)))evidence=ev.map(e=>({cmid:e.cmid,quote:e.quote}));
    by_source_topic[t.source_topic_id]={continuation:typeof raw?.continuation==='boolean'?raw.continuation:null,evidence};
   });
   if(!stamp(c.release_ts))return null;
   return {kind:'vcd43-segment',scope:s,batch_key:c.batch_key,release_ts:c.release_ts,records:c.records,by_source_topic};
  }catch{return null;}
 }
 function collect(segments){
  try{
   const first=segments[0]?.provenance,s=first?.scope;
   if(first?.kind!=='vcd43-segment'||!validScope(s)||!validKey(first.batch_key,s))return null;
   const records=[],by_source_topic={};
   for(const segment of segments){
    const p=segment.provenance;
    if(p?.kind!=='vcd43-segment'||!identity(segment,s)||p.batch_key!==first.batch_key||segment.time_batch_key!==first.batch_key||!stamp(p.release_ts)||p.release_ts!==first.release_ts||!same(p.scope,s)||!Array.isArray(p.records))return null;
    records.push(...p.records);
    for(const [key,value]of Object.entries(p.by_source_topic??{})){if(!/^c\d+_t\d+$/.test(key)||Object.hasOwn(by_source_topic,key))return null;by_source_topic[key]={...value,evidence:value.evidence.map(e=>({...e}))};}
   }
   if(records.length!==s.message_count||new Set(records.map(m=>m.cmid)).size!==records.length||records.some(m=>!validRecord(m,s)))return null;
   for(const entry of Object.values(by_source_topic)){
    // Exact quote must identify one original message across the WHOLE batch.
    if(!entry.evidence.every(e=>records.filter(m=>typeof m.text==='string'&&m.text.includes(e.quote)).length===1))entry.evidence=[];
   }
   const compact=records.map(({text,reply,...m})=>({...m,reply:reply?{cmid:reply.cmid,peer_id:reply.peer_id,valid:reply.text===null||records.find(p=>p.cmid===reply.cmid)?.text===reply.text,date:reply.date}:null}));
   return {kind:'vcd43-evidence',scope:s,batch_key:first.batch_key,release_ts:first.release_ts,records:compact,by_source_topic};
  }catch{return null;}
 }
 function label(topic,digest,releaseTs){
  try{
   if(!topic||String(topic.topic).normalize('NFC').trim().toLocaleLowerCase('ru-RU').replace(/ё/g,'е')==='еще обсуждали')return '';
   const p=digest.topic_time_evidence,s=p?.scope,ids=topic.source_topic_ids;
   if(p?.kind!=='vcd43-evidence'||!validScope(s)||!identity(digest,s)||!validKey(p.batch_key,s)||digest.time_batch_key!==p.batch_key||!stamp(releaseTs)||!stamp(p.release_ts)||p.release_ts>releaseTs||!Array.isArray(ids)||!ids.length||ids.some(k=>typeof k!=='string'||!/^c\d+_t\d+$/.test(k))||new Set(ids).size!==ids.length||!Array.isArray(p.records)||p.records.length!==s.message_count||new Set(p.records.map(m=>m.cmid)).size!==p.records.length||p.records.some(m=>!validRecord(m,s)))return '';
   const index=new Map(p.records.map(m=>[m.cmid,m])),selected=new Map();let start=false;
   for(const key of ids){
    const entry=p.by_source_topic?.[key];
    if(!entry||typeof entry.continuation!=='boolean'||!Array.isArray(entry.evidence)||!entry.evidence.length||entry.evidence.length>2||new Set(entry.evidence.map(e=>e?.cmid)).size!==entry.evidence.length)return '';
    if(!entry.continuation)start=true;
    for(const e of entry.evidence){if(!id(e?.cmid)||!validQuote(e.quote)||!index.has(e.cmid))return '';selected.set(e.cmid,index.get(e.cmid));}
   }
   if(!start)return '';
   const messages=[...selected.values()],chains=[];
   for(const m of messages){
    const seen=new Set();let child=m;
    while(child){
     if(seen.has(child.cmid)||child.forwarded)return '';seen.add(child.cmid);
     const r=child.reply;if(!r)break;
     const parent=index.get(r.cmid);
     // Historical/forwarded/unknown replies never establish a new topic start.
     if(!id(r.cmid)||r.peer_id!==s.peer_id||r.valid!==true||!parent||parent.cmid>=child.cmid||parent.date>child.date||(r.date!==null&&r.date!==parent.date))return '';
     child=parent;
    }
    chains.push(seen);
   }
   for(let i=0;i<messages.length;i++)for(let j=i+1;j<messages.length;j++)if(!chains[i].has(messages[j].cmid)&&!chains[j].has(messages[i].cmid))return '';
   const first=messages.sort((a,b)=>a.date-b.date||a.cmid-b.cmid)[0];if(!first||first.date>p.release_ts)return '';
   const parts=ts=>Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:s.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ts*1000)).map(x=>[x.type,x.value]));
   const m=parts(first.date),release=parts(releaseTs);
   return (['year','month','day'].every(k=>m[k]===release[k])?'':m.day+'.'+m.month+' ')+m.hour+':'+m.minute;
  }catch{return '';}
 }
 return {scope,context,segment,collect,label};
}
