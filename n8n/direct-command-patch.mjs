// Shared by the current live-derived candidate and the Manual generator.
export const directCommandContextCode=`const c=$input.first().json.body;
if(!c||c.command_protocol!==3||typeof c.event_key!=='string'||typeof c.dispatch_token!=='string'||c.dispatch_token.length<16||!Number.isSafeInteger(c.user_id)||!Number.isSafeInteger(c.destination_peer_id)||c.destination_peer_id<__RUNTIME_CHAT_002__||!Array.isArray(c.allowed_member_ids)||!Number.isSafeInteger(c.community_id))throw new Error('Invalid direct command');
return [{json:c}];`;

export function patchDirectCommands(input) {
  const graph=structuredClone(input),old='Claim Manual Event',context='Manual Command Context';
  const removed=new Set(['Recover Queued Commands','Only Claimed Event']);
  graph.nodes=graph.nodes.filter(n=>!removed.has(n.name));
  const node=graph.nodes.find(n=>n.name===old);
  if(node) {
    node.name=context;node.type='n8n-nodes-base.code';node.typeVersion=2;
    node.parameters={jsCode:directCommandContextCode};
    delete node.credentials;delete node.webhookId;
    node.onError='stopWorkflow';node.retryOnFail=false;
  }
  const replace=value=>typeof value==='string'?value.replaceAll(old,context):Array.isArray(value)?value.map(replace):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replace(v)])):value;
  for(const n of graph.nodes)n.parameters=replace(n.parameters);
  for(const name of removed)delete graph.connections[name];
  if(graph.connections[old]){graph.connections[context]=graph.connections[old];delete graph.connections[old];}
  for(const types of Object.values(graph.connections))for(const outputs of Object.values(types))for(let i=0;i<outputs.length;i++)outputs[i]=(outputs[i]||[]).filter(t=>!removed.has(t.node)).map(t=>({...t,node:t.node===old?context:t.node}));
  graph.connections[context]={main:[[{node:'VK — Check Control Members',type:'main',index:0}]]};
  const command=graph.nodes.find(n=>n.name==='Process Manual Command');
  command.parameters.jsonBody="={{ {event_key:$('Manual Command Context').first().json.event_key,dispatch_token:$('Manual Command Context').first().json.dispatch_token,execution_id:String($execution.id),chats:$input.all().map(i=>i.json)} }}";
  const guard=graph.nodes.find(n=>n.name==='Guard Control Reply');
  guard.parameters.jsCode='if($json.duplicate===true)return [];\n'+guard.parameters.jsCode.replace(/^if\(\$json\.duplicate===true\)return \[\];\n/,'');
  graph.nodes.find(n=>n.name==='Mark Manual Failure').parameters.jsonBody="={{ {execution_id:String($execution.id),failure:$json.failure,event_key:$('VK Manual Webhook').first().json.body.event_key,dispatch_token:$('VK Manual Webhook').first().json.body.dispatch_token} }}";
  if(graph.nodeGroups)for(const g of graph.nodeGroups)g.nodeNames=g.nodeNames.filter(n=>!removed.has(n)).map(n=>n===old?context:n);
  graph.nodeCount=graph.nodes.length;graph.triggerCount=1;
  // Existing retention/timeout settings are intentionally not changed.
  return graph;
}
