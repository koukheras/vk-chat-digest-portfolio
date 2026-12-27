import {captureManualFailureCode,finishManualFailureCode} from './manual-failure.mjs';

export function patchManualReliability(input) {
  const graph=structuredClone(input);
  const byName=name=>graph.nodes.find(n=>n.name===name);
  const removed=new Set(['Estimate Manual Cost','Only Failure Notice']);
  graph.nodes=graph.nodes.filter(n=>!removed.has(n.name));
  for(const name of removed)delete graph.connections[name];
  for(const types of Object.values(graph.connections))for(const outputs of Object.values(types))for(let i=0;i<outputs.length;i++)outputs[i]=outputs[i].filter(t=>!removed.has(t.node));
  const connect=(source,target,index=0)=>{
    const outputs=(graph.connections[source]??={}).main??=[];
    while(outputs.length<=index)outputs.push([]);
    if(!outputs[index].some(t=>t.node===target))outputs[index].push({node:target,type:'main',index:0});
  };
  connect('Prepare Digest Batch','Has Photos?');
  const pagination=byName('Read Manual Range').parameters.options.pagination.pagination;
  pagination.limitPagesFetched=false;
  delete pagination.maxRequests;
  for(const types of Object.values(graph.connections))for(const outputs of Object.values(types))for(const targets of outputs)for(const t of targets)if(t.node==='Mark Manual Failure')t.node='Capture Manual Failure';
  graph.nodes.push({name:'Capture Manual Failure',type:'n8n-nodes-base.code',typeVersion:2,parameters:{jsCode:captureManualFailureCode},onError:'stopWorkflow',retryOnFail:false,executeOnce:true});
  graph.nodes.push({name:'Finish Manual Failure',type:'n8n-nodes-base.code',typeVersion:2,parameters:{jsCode:finishManualFailureCode},onError:'stopWorkflow',retryOnFail:false,executeOnce:true});
  graph.nodes.push({name:'Notify Manual Failure?',type:'n8n-nodes-base.if',typeVersion:2.3,parameters:{conditions:{options:{caseSensitive:true,leftValue:'',typeValidation:'strict'},conditions:[{leftValue:'={{ $json.notify }}',rightValue:true,operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}},onError:'continueErrorOutput',retryOnFail:false});
  byName('Mark Manual Failure').parameters.jsonBody='={{ {execution_id:String($execution.id),failure:$json.failure} }}';
  graph.connections['Mark Manual Failure']={main:[[{node:'Notify Manual Failure?',type:'main',index:0}]]};
  byName('Verify Failure Audience').parameters.jsCode=byName('Verify Failure Audience').parameters.jsCode.replace("$('Only Failure Notice')","$('Notify Manual Failure?')");
  byName('Only Prepared Failure').parameters.jsCode=byName('Only Prepared Failure').parameters.jsCode.replace('if($json.send!==true)return [];',"if($json.send!==true)throw new Error('Failure notice suppressed; primary cause retained');");
  byName('Only Accepted Failure').parameters.jsCode='return [{json:$json}];';
  connect('Capture Manual Failure','Mark Manual Failure');
  connect('Notify Manual Failure?','VK — Check Failure Audience',0);
  connect('Notify Manual Failure?','Finish Manual Failure',1);
  const failureNodes=['Mark Manual Failure','Notify Manual Failure?','VK — Check Failure Audience','Verify Failure Audience','Prepare Failure Delivery','Only Prepared Failure','Verify Failure Notice','Ack Failure Notice','Only Accepted Failure'];
  for(const name of failureNodes){const n=byName(name);n.onError='continueErrorOutput';n.retryOnFail=false;connect(name,'Finish Manual Failure',n.type==='n8n-nodes-base.if'?2:1);}
  connect('Only Accepted Failure','Finish Manual Failure');
  for(const name of ['Only Accepted Control','Only Accepted Part']){
    byName(name).parameters.jsCode="if($json.accepted===true)return [{json:$json}];throw new Error($json.outcome==='rejected'?'VK rejected send':'VK send outcome unknown; automatic resend forbidden');";
  }
  for(const name of ['Ack Control Reply','Ack Manual Part']){byName(name).onError='continueErrorOutput';byName(name).retryOnFail=false;connect(name,'Capture Manual Failure',1);}
  if(graph.nodeGroups)for(const g of graph.nodeGroups){g.nodeNames=g.nodeNames.filter(n=>!removed.has(n));if(g.nodeNames.includes('Mark Manual Failure'))g.nodeNames.push('Capture Manual Failure','Finish Manual Failure','Notify Manual Failure?');}
  graph.settings={...(graph.settings||{}),executionTimeout:-1,saveDataErrorExecution:'all',saveDataSuccessExecution:'all',saveManualExecutions:true};
  return graph;
}

export function vcd26Operations(before,after) {
  const operations=[],old=new Map(before.nodes.map(n=>[n.name,n])),next=new Map(after.nodes.map(n=>[n.name,n]));
  const edges=g=>Object.entries(g.connections).flatMap(([source,types])=>Object.entries(types).flatMap(([connectionType,outputs])=>outputs.flatMap((ts,sourceIndex)=>ts.map(t=>({source,target:t.node,sourceIndex,targetIndex:t.index,connectionType})))));
  const previous=edges(before),desired=edges(after),key=e=>JSON.stringify(e);
  const oldEdges=new Set(previous.map(key)),newEdges=new Set(desired.map(key));
  for(const e of previous)if(!newEdges.has(key(e)))operations.push({type:'removeConnection',...e});
  for(const n of before.nodes)if(!next.has(n.name))operations.push({type:'removeNode',nodeName:n.name});
  for(const n of after.nodes){
    const prev=old.get(n.name);
    if(!prev){operations.push({type:'addNode',node:{name:n.name,type:n.type,typeVersion:n.typeVersion,parameters:n.parameters}});}
    else if(JSON.stringify(n.parameters)!==JSON.stringify(prev.parameters))operations.push({type:'updateNodeParameters',nodeName:n.name,parameters:n.parameters,replace:true});
    const settings=Object.fromEntries(['onError','retryOnFail','executeOnce'].filter(k=>n[k]!==undefined&&(!prev||n[k]!==prev[k])).map(k=>[k,n[k]]));
    if(Object.keys(settings).length)operations.push({type:'setNodeSettings',nodeName:n.name,settings});
  }
  for(const e of desired)if(!oldEdges.has(key(e)))operations.push({type:'addConnection',...e});
  operations.push({type:'setWorkflowSettings',settings:{executionTimeout:-1,saveDataErrorExecution:'all',saveDataSuccessExecution:'all',saveManualExecutions:true}});
  if(after.nodeGroups)operations.push({type:'setNodeGroups',nodeGroups:after.nodeGroups});
  return operations;
}
