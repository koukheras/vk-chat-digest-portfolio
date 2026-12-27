// n8n .all(0,-1) explicitly reads the latest run, without paired-item traversal.
// Latest is NOT sufficient: require exactly one matching chat/batch identity.
export function scopedDigestSource() {
  const positive=n=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
  function identity(source) {
    if(!source||typeof source!=='object')return null;
    const count=source.message_count??source.total_message_count;
    if(!positive(source.peer_id)||!positive(source.max_cmid)||!positive(count)||
      typeof source.timezone!=='string'||!source.timezone)return null;
    if(source.message_count!==undefined&&source.total_message_count!==undefined&&source.message_count!==source.total_message_count)return null;
    return {peer_id:source.peer_id,max_cmid:source.max_cmid,count,timezone:source.timezone};
  }
  const same=(a,b)=>a&&b&&a.peer_id===b.peer_id&&a.max_cmid===b.max_cmid&&a.count===b.count&&a.timezone===b.timezone;
  const latest=(lookup,name)=>lookup(name).all(0,-1);
  function batchMatches(batch,source) {
    if(!same(identity(batch),identity(source))||!Array.isArray(batch.messages)||batch.messages.length!==batch.message_count)return false;
    const scope=source.provenance_scope??source.provenance?.scope;
    if(scope&&(scope.peer_id!==batch.peer_id||scope.max_cmid!==batch.max_cmid||scope.after_cmid!==batch.source_after_cmid||
      scope.message_count!==batch.message_count||scope.timezone!==batch.timezone||
      scope.from_ts!==(batch.from_ts??null)||scope.to_ts!==(batch.to_ts??null)))return false;
    return true;
  }
  function selectBatch(source,lookup,required) {
    const fail=code=>{if(required)throw Error(code);return null;};
    if(!identity(source))return fail('VCD41_DIGEST_IDENTITY_INVALID');
    let items;
    try{items=latest(lookup,'Prepare Digest Batch');}catch{return fail('VCD41_BATCH_UNAVAILABLE');}
    if(!Array.isArray(items))return fail('VCD41_BATCH_UNAVAILABLE');
    const matches=items.map(i=>i?.json).filter(batch=>batchMatches(batch,source));
    if(matches.length!==1)return fail(matches.length?'VCD41_BATCH_AMBIGUOUS':'VCD41_BATCH_SCOPE_MISMATCH');
    return matches[0];
  }
  function assertSegments(segments) {
    const first=identity(segments[0]);
    if(!first||segments.some(s=>!same(first,identity(s))))throw Error('VCD41_SEGMENT_SCOPE_CONFLICT');
  }
  function optionalProvenance(digest,batch,lookup) {
    try {
      const expected=identity(digest),items=latest(lookup,'Collect Segment Analyses');
      if(!expected||!Array.isArray(items))return null;
      const matches=items.map(i=>i?.json).filter(s=>same(identity(s),expected));
      if(matches.length!==1)return null;
      const result=matches[0].provenance,scope=result?.scope;
      if(!scope||scope.peer_id!==batch.peer_id||scope.max_cmid!==batch.max_cmid||scope.after_cmid!==batch.source_after_cmid||
        scope.message_count!==batch.message_count||scope.timezone!==batch.timezone||
        scope.from_ts!==(batch.from_ts??null)||scope.to_ts!==(batch.to_ts??null))return null;
      return result;
    }catch{return null;}
  }
  return {requiredBatch:(source,lookup)=>selectBatch(source,lookup,true),
    optionalBatch:(source,lookup)=>selectBatch(source,lookup,false),assertSegments,optionalProvenance};
}
