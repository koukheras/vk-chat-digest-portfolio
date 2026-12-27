// Shared by n8n's error branch and the existing Worker /manual/fail endpoint.
// Deliberately exclude input data, chat contents, stack, request/response bodies,
// headers, URLs and credentials. The original execution retains the full trace.
export function normalizeManualFailure(input={}, context={}) {
  const scalar=v=>typeof v==='string'||typeof v==='number'?String(v):'';
  const clean=v=>{
    let s=scalar(v).replace(/[\r\n].*$/s,'');
    for(const secret of context.secrets||[])if(typeof secret==='string'&&secret.length>=4)s=s.split(secret).join('[redacted]');
    return s.replace(/[\[{].*$/s,'(payload omitted)')
      .replace(/https?:\/\/\S+/gi,'(url redacted)')
      .replace(/\b(?:Bearer|Basic)\s+\S+/gi,'[authorization redacted]')
      .replace(/\b(?:authorization|access[_-]?token|api[_-]?key|secret|password|cookie)\s*[:=]\s*\S+/gi,'[credential redacted]')
      .replace(/\b(?:sk-|ghp_|vk1\.)[\w.-]+/g,'[token redacted]')
      .replace(/(["'`]).*?\1/g,'[quoted data omitted]')
      .replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,600);
  };
  const raw=input.error??input;
  const error=raw&&typeof raw==='object'?raw:{message:raw};
  const node=scalar(context.node||input.node||error.node?.name||'unknown').slice(0,120);
  const inferred=scalar(error.message).match(/^([A-Z][A-Z0-9_]{2,79}):/)?.[1];
  const code=scalar(input.code||error.code||error.httpCode||inferred||error.name||'MANUAL_OPERATION_FAILED').replace(/[^A-Za-z0-9_.:-]/g,'_').slice(0,80)||'MANUAL_OPERATION_FAILED';
  const message=clean(error.message||input.message)||'Manual operation failed; inspect the saved n8n error execution.';
  return {version:1,job_id:context.jobId??null,execution_id:scalar(context.executionId||input.execution_id).replace(/[^\w:.-]/g,'').slice(0,100),stage:node,node,code,message,timestamp:new Date(context.now??Date.now()).toISOString()};
}

export const captureManualFailureCode=normalizeManualFailure.toString()+`\nconst node=typeof $prevNode==='object'?$prevNode.name:'unknown';
let jobId=null;try{jobId=$('Only Started Job').first().json.job_id||null;}catch{}
if(!jobId)try{jobId=$('Guard Control Reply').first().json.job_id||null;}catch{}
return [{json:{failure:normalizeManualFailure($input.first().json,{node,jobId,executionId:String($execution.id)})}}];`;

export const finishManualFailureCode=`let failure=$('Capture Manual Failure').first().json.failure;
try{const saved=$('Mark Manual Failure').first().json.failure;if(saved)failure=saved;}catch{}
const error=new Error('Manual digest failed: '+JSON.stringify(failure));
error.name='ManualDigestFailure';
throw error;`;
