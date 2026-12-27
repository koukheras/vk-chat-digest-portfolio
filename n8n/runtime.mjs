export function validatePages(pages,job) {
  if(!pages.length) throw new Error('D1: нет страниц');
  const rows=[]; let lastDate=0,lastCmid=0;
  for(let i=0;i<pages.length;i++) {
    const p=pages[i];
    if(p.ok!==true||p.peer_id!==job.source_peer_id||p.from!==job.from_ts||p.to!==job.to_ts||p.snapshot_cmid!==job.snapshot_cmid||p.total_count!==job.expected_count||!Array.isArray(p.messages)||p.count!==p.messages.length||p.count>500||typeof p.has_more!=='boolean') throw new Error('D1: некорректная страница или снимок изменился');
    if(i<pages.length-1 && (p.has_more!==true||p.count!==500)) throw new Error('D1: разрыв пагинации');
    for(const m of p.messages) {
      if(m.peer_id!==job.source_peer_id||!Number.isSafeInteger(m.date)||m.date<job.from_ts||m.date>=job.to_ts||!Number.isSafeInteger(m.conversation_message_id)||m.conversation_message_id<1||m.conversation_message_id>job.snapshot_cmid||m.date<lastDate||(m.date===lastDate&&m.conversation_message_id<=lastCmid)) throw new Error('D1: нарушен порядок или границы периода');
      rows.push(m);lastDate=m.date;lastCmid=m.conversation_message_id;
    }
    if(p.next_date!==lastDate||p.next_cmid!==lastCmid) throw new Error('D1: неверный курсор');
  }
  if(pages.at(-1).has_more!==false||rows.length!==job.expected_count||new Set(rows.map(m=>m.conversation_message_id)).size!==rows.length) throw new Error('D1: период загружен не полностью; анализ остановлен');
  return {ok:true,...job,peer_id:job.source_peer_id,messages:rows,message_count:rows.length,has_more:false,pages_loaded:pages.length};
}
export function verifyMembers(body,security) {
  if(body.error||!Array.isArray(body.response?.items)||!body.response.items.length||body.response.count!==body.response.items.length) throw new Error('Не удалось проверить полный состав управляющего чата');
  const ids=body.response.items.map(m=>Number(m.member_id));
  if(!ids.includes(-security.community_id)||ids.some(id=>!Number.isSafeInteger(id)||(id>0?!security.allowed_member_ids.includes(id):id!==-security.community_id))) throw new Error('Состав управляющего чата не соответствует разрешённому списку');
  return true;
}
export function verifyVk(input,delivery) {
  const result={outcome:'unknown',reason:'response_lost',http_status:null,vk_message_id:null,id_known:false,independently_confirmed:false};
  const status=input?.statusCode;
  if(!Number.isSafeInteger(status)||status<100||status>599) {
    const error=String(input?.error?.message||input?.error||'');
    result.reason=/timeout|timed out|ETIMEDOUT/i.test(error)?'network_timeout':/JSON|Unexpected token|parse/i.test(error)?'invalid_json':'response_lost';
    return result;
  }
  result.http_status=status;
  if(status<200||status>=300)return {...result,reason:'http_error'};
  let body=input.body??input.data;
  if(typeof body==='string'){try{body=JSON.parse(body);}catch{return {...result,reason:'invalid_json'};}}
  if(!body||typeof body!=='object'||Array.isArray(body))return {...result,reason:'invalid_body'};
  if(Object.hasOwn(body,'error')&&body.error!=null) {
    return Number.isSafeInteger(body.error?.error_code)&&body.error.error_code>0?{...result,outcome:'rejected',reason:'vk_error',vk_error_code:body.error.error_code}:{...result,reason:'invalid_vk_error'};
  }
  if(!Object.hasOwn(body,'response'))return {...result,reason:'missing_response'};
  if(!Number.isSafeInteger(body.response)||body.response<0||(body.response===0&&(!Number.isSafeInteger(delivery?.destination_peer_id)||delivery.destination_peer_id<__RUNTIME_CHAT_002__)))return {...result,reason:'invalid_vk_response'};
  return {...result,outcome:'accepted',reason:'vk_accepted',vk_message_id:body.response,id_known:body.response>0};
}
