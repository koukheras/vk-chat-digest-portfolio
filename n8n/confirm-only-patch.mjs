import {patchDirectCommands} from './direct-command-patch.mjs';

export const confirmedJobCode=`const c=$input.first().json.body;
if(!c||c.command_protocol!==4||c.confirmed!==true||typeof c.job_id!=='string'||!c.job_id||typeof c.event_key!=='string'||typeof c.dispatch_token!=='string'||c.dispatch_token.length<16||!Number.isSafeInteger(c.user_id)||!Number.isSafeInteger(c.destination_peer_id)||c.destination_peer_id<__RUNTIME_CHAT_002__||!Array.isArray(c.allowed_member_ids)||!Number.isSafeInteger(c.community_id))throw new Error('Explicit confirmed job required');
return [{json:c}];`;

export function patchConfirmOnly(input) {
  // Accept both the saved production graph and the prior local direct candidate.
  const already=input.nodes.some(n=>n.name==='Manual Command Context')&&!input.nodes.some(n=>n.name==='Process Manual Command');
  const graph=already?structuredClone(input):patchDirectCommands(input);
  const removed=new Set(['Load Manual Chat Config','Process Manual Command','Guard Control Reply','Prepare Control Delivery','Only Prepared Control','VK — Send Control Reply','Verify Control Reply','Ack Control Reply','Only Accepted Control']);
  graph.nodes=graph.nodes.filter(n=>!removed.has(n.name));
  for(const name of removed)delete graph.connections[name];
  for(const types of Object.values(graph.connections))for(const outputs of Object.values(types))for(let i=0;i<outputs.length;i++)outputs[i]=(outputs[i]||[]).filter(t=>!removed.has(t.node));
  const byName=name=>graph.nodes.find(n=>n.name===name);
  byName('Manual Command Context').parameters={jsCode:confirmedJobCode};
  graph.connections['Verify Control Members'].main[0]=[{node:'Start Manual Job',type:'main',index:0}];
  byName('Start Manual Job').parameters.jsonBody="={{ {job_id:$('Manual Command Context').first().json.job_id,event_key:$('Manual Command Context').first().json.event_key,dispatch_token:$('Manual Command Context').first().json.dispatch_token,execution_id:String($execution.id)} }}";
  byName('Mark Manual Failure').parameters.jsonBody="={{ {execution_id:String($execution.id),failure:$json.failure,job_id:$('VK Manual Webhook').first().json.body.job_id,event_key:$('VK Manual Webhook').first().json.body.event_key,dispatch_token:$('VK Manual Webhook').first().json.body.dispatch_token} }}";
  byName('Capture Manual Failure').parameters.jsCode=byName('Capture Manual Failure').parameters.jsCode.replaceAll("$('Guard Control Reply')","$('Manual Command Context')");
  if(graph.nodeGroups)for(const g of graph.nodeGroups)g.nodeNames=g.nodeNames.filter(n=>!removed.has(n));
  graph.nodeCount=graph.nodes.length;graph.triggerCount=1;
  return graph;
}
