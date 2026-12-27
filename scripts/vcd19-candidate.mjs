import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {patchOtherDiscussed,vcd19Operations,VCD19_NAMES} from '../n8n/vcd19-patch.mjs';

export function validationSdk(graph) {
  const handles=Object.fromEntries(graph.nodes.map((n,i)=>[n.name,'v'+i]));
  const models=new Set(graph.nodes.filter(n=>n.type.includes('lmChat')).map(n=>n.name));
  function serialize(value,key='') {
    if(typeof value==='string')return value.startsWith('=')&&value.includes('{{')&&key!=='jsCode'?'expr('+JSON.stringify(value.slice(1))+')':JSON.stringify(value);
    if(Array.isArray(value))return '['+value.map(v=>serialize(v)).join(',')+']';
    if(value&&typeof value==='object')return '{'+Object.entries(value).map(([k,v])=>JSON.stringify(k)+':'+serialize(v,k)).join(',')+'}';
    return JSON.stringify(value);
  }
  const declarations=[];
  for(const n of [...graph.nodes.filter(n=>models.has(n.name)),...graph.nodes.filter(n=>!models.has(n.name))]) {
    const config={name:n.name,parameters:n.parameters};
    for(const k of ['alwaysOutputData','executeOnce','onError','retryOnFail','maxTries','waitBetweenTries'])if(n[k]!==undefined)config[k]=n[k];
    let body=serialize(config).slice(0,-1);
    if(n.credentials)body+=',credentials:{'+Object.entries(n.credentials).map(([k,v])=>JSON.stringify(k)+':newCredential('+JSON.stringify(v.name)+','+JSON.stringify(v.id)+')').join(',')+'}';
    const model=Object.entries(graph.connections).find(([,types])=>types.ai_languageModel?.some(a=>a.some(t=>t.node===n.name)));
    if(model)body+=',subnodes:{model:'+handles[model[0]]+'}';
    const factory=models.has(n.name)?'languageModel':n.type.endsWith('Trigger')||n.type.endsWith('webhook')?'trigger':'node';
    declarations.push(`const ${handles[n.name]}=${factory}({type:${JSON.stringify(n.type)},version:${n.typeVersion},config:${body}},output:[{}]});`);
  }
  let sdk="import {workflow,node,trigger,languageModel,newCredential,expr} from '@n8n/workflow-sdk';\n"+declarations.join('\n')+"\nexport default workflow('vcd19-validation','VCD-19 candidate validation')";
  for(const n of graph.nodes.filter(n=>!models.has(n.name)))sdk+='\n.add('+handles[n.name]+')';
  for(const [name,types]of Object.entries(graph.connections))for(const [type,outputs]of Object.entries(types))if(type==='main')outputs.forEach((ts,i)=>(ts||[]).forEach(t=>{sdk+='\n.add('+handles[name]+'.output('+i+').to('+handles[t.node]+'.input('+t.index+')))';}));
  sdk+=';\n';
  return sdk;
}

export function candidate(kind) {
  assert.ok(['scheduled','manual'].includes(kind));
  const before=JSON.parse(fs.readFileSync('tests/fixtures/history/vcd19-'+kind+'-before.json'));
  assert.equal(before.active,true);assert.equal(before.versionId,before.activeVersionId);
  const graph=patchOtherDiscussed(before),operations=vcd19Operations(before,graph);
  assert.equal(graph.nodes.length,before.nodes.length+6);
  assert.deepEqual(graph.settings,before.settings);
  for(const n of before.nodes.filter(n=>n.name!=='Final Digest Synthesizer'))assert.deepEqual(graph.nodes.find(x=>x.name===n.name),n);
  return {kind,before_version:before.versionId,id:before.id,graph,operations,sdk:validationSdk(graph),new_nodes:graph.nodes.filter(n=>VCD19_NAMES.includes(n.name)),modified_nodes:graph.nodes.filter(n=>n.name==='Final Digest Synthesizer')};
}
const cli=process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href;
if(cli&&process.argv.includes('--json'))process.stdout.write(JSON.stringify(candidate(process.argv[2])));
if(cli&&process.argv.includes('--sdk'))process.stdout.write(candidate(process.argv[2]).sdk);
if(cli&&process.argv.includes('--ops-json')){const c=candidate(process.argv[2]);process.stdout.write(JSON.stringify({id:c.id,before_version:c.before_version,operations:c.operations,new_nodes:c.new_nodes,modified_nodes:c.modified_nodes}));}
if(cli&&process.argv.includes('--write')){const c=candidate(process.argv[2]);fs.writeFileSync('artifacts/private/vcd19-'+c.kind+'-candidate.json',JSON.stringify(c.graph,null,2)+'\n');fs.writeFileSync('artifacts/private/vcd19-'+c.kind+'-operations.json',JSON.stringify(c.operations,null,2)+'\n');}
