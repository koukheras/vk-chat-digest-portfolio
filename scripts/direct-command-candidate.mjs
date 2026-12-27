import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {patchConfirmOnly} from '../n8n/confirm-only-patch.mjs';
import {validationSdk} from './vcd19-candidate.mjs';

export function candidate() {
  const before=JSON.parse(fs.readFileSync(new URL('../n8n/versioned/manual.json',import.meta.url)));
  assert.equal(before.id,'__RUNTIME_METADATA_004__');
  const graph=patchConfirmOnly(before);graph.active=false;graph.activeVersionId=null;graph.activeVersion=null;
  assert.deepEqual(graph.settings,before.settings);
  assert.equal(graph.active,false);assert.equal(graph.activeVersionId,null);
  return {before,graph};
}
export function operations(before,after) {
  const result=[];
  const edges=g=>Object.entries(g.connections).flatMap(([source,types])=>Object.entries(types).flatMap(([connectionType,outputs])=>outputs.flatMap((ts,sourceIndex)=>(ts||[]).map(t=>({source,target:t.node,sourceIndex,targetIndex:t.index,connectionType})))));
  const a=edges(before),b=edges(after),key=e=>JSON.stringify(e),ak=new Set(a.map(key)),bk=new Set(b.map(key));
  for(const e of a)if(!bk.has(key(e)))result.push({type:'removeConnection',...e});
  for(const n of before.nodes)if(!after.nodes.some(m=>m.name===n.name))result.push({type:'removeNode',nodeName:n.name});
  for(const n of after.nodes){
    const previous=before.nodes.find(m=>m.name===n.name);
    if(!previous){
      const node=Object.fromEntries(['id','name','type','typeVersion','parameters','position','credentials','notes','disabled'].filter(k=>n[k]!==undefined).map(k=>[k,n[k]]));
      result.push({type:'addNode',node});
      const settings=Object.fromEntries(['onError','retryOnFail','executeOnce','alwaysOutputData','maxTries','waitBetweenTries'].filter(k=>n[k]!==undefined).map(k=>[k,n[k]]));
      if(Object.keys(settings).length)result.push({type:'setNodeSettings',nodeName:n.name,settings});
    }else if(JSON.stringify(n.parameters)!==JSON.stringify(previous.parameters))result.push({type:'updateNodeParameters',nodeName:n.name,parameters:n.parameters,replace:true});
  }
  for(const e of b)if(!ak.has(key(e)))result.push({type:'addConnection',...e});
  if(JSON.stringify(before.nodeGroups)!==JSON.stringify(after.nodeGroups))result.push({type:'setNodeGroups',nodeGroups:after.nodeGroups});
  return result;
}
const cli=process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href;
if(cli&&process.argv.includes('--write')){
  const {before,graph}=candidate();
  fs.writeFileSync(new URL('../n8n/manual-digest.candidate.workflow.json',import.meta.url),JSON.stringify(graph,null,2)+'\n');
  fs.writeFileSync(new URL('../n8n/manual-digest.sdk.ts',import.meta.url),validationSdk(graph));
  fs.writeFileSync(new URL('../artifacts/private/direct-command-operations.json',import.meta.url),JSON.stringify({workflowId:before.id,beforeVersion:before.versionId,operations:operations(before,graph)},null,2)+'\n');
  fs.writeFileSync(new URL('../artifacts/private/direct-command-rollback-operations.json',import.meta.url),JSON.stringify({workflowId:before.id,operations:operations(graph,before)},null,2)+'\n');
}
