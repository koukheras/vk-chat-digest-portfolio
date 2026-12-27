import {OTHER_DISCUSSED_RULES,OTHER_DISCUSSED_CORRECTION_PROMPT,otherDiscussedGuardSource} from './other-discussed.mjs';

export const VCD19_NAMES=['Validate Other Discussed','Other Discussed Needs Repair?','Use Validated Digest','Shorten Other Discussed','OpenAI Other Discussed Model','Apply Other Discussed Correction'];

export function patchOtherDiscussed(original) {
  const graph=structuredClone(original),nodes=graph.nodes,connections=graph.connections;
  const byName=name=>{const n=nodes.find(n=>n.name===name);if(!n)throw new Error('Missing node: '+name);return n;};
  if(nodes.some(n=>VCD19_NAMES.includes(n.name)))throw new Error('VCD19 already applied');
  const final=byName('Final Digest Synthesizer');
  final.parameters.messages.messageValues[0].message+='\n\n'+OTHER_DISCUSSED_RULES;
  const manual=nodes.some(n=>n.name==='Mark Manual Failure');
  const previous=structuredClone(connections['Coverage OK?'].main[0]);
  const repaired=structuredClone(connections['Check Repaired Digest Coverage'].main[0]);
  if(JSON.stringify(previous)!==JSON.stringify(repaired))throw new Error('Coverage exits differ; review required');
  const add=(name,type,typeVersion,parameters,extra={})=>{
    const i=VCD19_NAMES.indexOf(name)+1;
    const n={id:'c19a0000-0000-4000-8000-'+String(i).padStart(12,'0'),name,type,typeVersion,parameters,position:[8800+(i%3)*240,2000+Math.floor(i/3)*220],...extra};
    nodes.push(n);return n;
  };
  const code=(name,jsCode)=>add(name,'n8n-nodes-base.code',2,{mode:'runOnceForEachItem',language:'javaScript',jsCode});
  code('Validate Other Discussed',otherDiscussedGuardSource+"return {json:otherGuard.prepare($json,$('Collect Segment Analyses').item.json)};");
  add('Other Discussed Needs Repair?','n8n-nodes-base.if',2.3,{conditions:{options:{caseSensitive:true,leftValue:'',typeValidation:'strict',version:3},conditions:[{id:'vcd19-needs-repair',leftValue:'={{ $json.needs_repair }}',rightValue:'',operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}});
  code('Use Validated Digest',"if($json.needs_repair!==false)throw new Error('VCD19_UNVALIDATED_BYPASS');return {json:$json.digest};");
  add('Shorten Other Discussed','@n8n/n8n-nodes-langchain.chainLlm',1.9,{promptType:'define',text:'=<OTHER_DISCUSSION_DATA>\n{{ JSON.stringify($json.correction) }}\n</OTHER_DISCUSSION_DATA>',messages:{messageValues:[{message:OTHER_DISCUSSED_CORRECTION_PROMPT}]},batching:{}},{retryOnFail:false});
  const model=structuredClone(byName('OpenAI Coverage Repair Model'));
  model.id='c19a0000-0000-4000-8000-000000000005';model.name='OpenAI Other Discussed Model';model.position=[9100,2560];model.retryOnFail=false;
  model.parameters.responsesApiEnabled=true;
  model.parameters.options={reasoningEffort:'medium',timeout:60000,maxRetries:0,textFormat:{textOptions:{type:'json_schema',name:'other_discussed_details',strict:true,schema:JSON.stringify({type:'object',properties:{details:{type:'string',maxLength:600,description:'Только законченные предложения, максимум 600 символов с пробелами; никаких выдуманных фактов.'}},required:['details'],additionalProperties:false})}}};
  nodes.push(model);
  code('Apply Other Discussed Correction',otherDiscussedGuardSource+"return {json:otherGuard.apply($('Validate Other Discussed').item.json,$json.text)};");
  const edge=node=>({node,type:'main',index:0});
  const main=(name,outputs)=>{connections[name]={main:outputs.map(names=>names.map(edge))};};
  connections['Coverage OK?'].main[0]=[edge('Validate Other Discussed')];
  connections['Check Repaired Digest Coverage'].main[0]=[edge('Validate Other Discussed')];
  main('Validate Other Discussed',[['Other Discussed Needs Repair?']]);
  main('Other Discussed Needs Repair?',[['Shorten Other Discussed'],['Use Validated Digest']]);
  main('Shorten Other Discussed',[['Apply Other Discussed Correction']]);
  connections['OpenAI Other Discussed Model']={ai_languageModel:[[{node:'Shorten Other Discussed',type:'ai_languageModel',index:0}]]};
  connections['Use Validated Digest']={main:[structuredClone(previous)]};
  connections['Apply Other Discussed Correction']={main:[structuredClone(previous)]};
  if(manual)for(const name of VCD19_NAMES.filter(n=>n!=='OpenAI Other Discussed Model')) {
    byName(name).onError='continueErrorOutput';
    connections[name].main[name==='Other Discussed Needs Repair?'?2:1]=[edge('Mark Manual Failure')];
  }
  if(Array.isArray(graph.nodeGroups))for(const group of graph.nodeGroups)if(group.nodeNames.includes('Coverage OK?')&&group.nodeNames.includes('Check Repaired Digest Coverage'))group.nodeNames.push(...VCD19_NAMES);
  return graph;
}

export function vcd19Operations(before,after) {
  const old=new Map(before.nodes.map(n=>[n.name,n])),operations=[];
  for(const n of after.nodes){
    const previous=old.get(n.name);
    if(!previous)operations.push({type:'addNode',node:{id:n.id,name:n.name,type:n.type,typeVersion:n.typeVersion,parameters:n.parameters,position:n.position,credentials:n.credentials}});
    else if(JSON.stringify(previous.parameters)!==JSON.stringify(n.parameters))operations.push({type:'updateNodeParameters',nodeName:n.name,parameters:n.parameters,replace:true});
    if(!previous) {
      const settings=Object.fromEntries(['onError','retryOnFail'].filter(k=>n[k]!==undefined).map(k=>[k,n[k]]));
      if(Object.keys(settings).length)operations.push({type:'setNodeSettings',nodeName:n.name,settings});
    }
  }
  const flatten=graph=>Object.entries(graph.connections).flatMap(([source,types])=>Object.entries(types).flatMap(([connectionType,outputs])=>outputs.flatMap((targets,sourceIndex)=>targets.map(t=>({source,target:t.node,sourceIndex,targetIndex:t.index,connectionType})))));
  const b=flatten(before),a=flatten(after),key=x=>JSON.stringify(x);
  operations.push(...b.filter(x=>!a.some(y=>key(x)===key(y))).map(x=>({type:'removeConnection',...x})),...a.filter(x=>!b.some(y=>key(x)===key(y))).map(x=>({type:'addConnection',...x})));
  if(JSON.stringify(after.nodeGroups)!==JSON.stringify(before.nodeGroups))operations.push({type:'setNodeGroups',nodeGroups:after.nodeGroups});
  return operations;
}
