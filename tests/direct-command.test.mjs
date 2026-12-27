import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {candidate} from '../scripts/confirm-only-candidate.mjs';
import {operations,candidate as legacyCandidate} from '../scripts/direct-command-candidate.mjs';
import {validationSdk} from '../scripts/vcd19-candidate.mjs';

// Protocol-3 per-command entry tests are superseded by confirm-only.test.mjs.
test('both deployment generators produce only confirmed-job entry, never restore n8n UI',()=>{
  for(const {graph} of [candidate(),legacyCandidate()]){
    assert.equal(graph.active,false);
    assert.equal(graph.nodes.some(n=>n.name==='Process Manual Command'),false);
    assert.equal(graph.nodes.some(n=>n.name==='Load Manual Chat Config'),false);
    assert.equal(graph.nodes.some(n=>n.name==='Claim Manual Event'),false);
    assert.deepEqual(graph.nodes.filter(n=>/Trigger|webhook/.test(n.type)).map(n=>n.name),['VK Manual Webhook']);
  }
  assert.doesNotMatch(validationSdk(candidate().graph),/Process Manual Command|Load Manual Chat Config|scheduleTrigger/);
});

test('deployment and rollback operations round-trip only the intended graph; no settings or activation operations',()=>{
  const {before,graph}=candidate();
  const apply=(input,ops)=>{
    const g=structuredClone(input);
    for(const op of ops){
      if(op.type==='removeConnection'){
        const list=g.connections[op.source][op.connectionType][op.sourceIndex];
        const i=list.findIndex(t=>t.node===op.target&&t.index===op.targetIndex);assert.ok(i>=0);list.splice(i,1);
      }else if(op.type==='removeNode'){g.nodes=g.nodes.filter(n=>n.name!==op.nodeName);delete g.connections[op.nodeName];}
      else if(op.type==='addNode')g.nodes.push(structuredClone(op.node));
      else if(op.type==='setNodeSettings')Object.assign(g.nodes.find(n=>n.name===op.nodeName),op.settings);
      else if(op.type==='updateNodeParameters')g.nodes.find(n=>n.name===op.nodeName).parameters=structuredClone(op.parameters);
      else if(op.type==='addConnection'){
        const out=((g.connections[op.source]??={})[op.connectionType]??=[]);while(out.length<=op.sourceIndex)out.push([]);
        out[op.sourceIndex].push({node:op.target,type:op.connectionType,index:op.targetIndex});
      }else if(op.type==='setNodeGroups')g.nodeGroups=structuredClone(op.nodeGroups);
      else assert.fail('Unexpected operation '+op.type);
    }
    return g;
  };
  const normalize=g=>({settings:g.settings,nodeGroups:g.nodeGroups,nodes:[...g.nodes].sort((a,b)=>a.name.localeCompare(b.name)),connections:Object.entries(g.connections).flatMap(([source,types])=>Object.entries(types).flatMap(([type,outputs])=>outputs.flatMap((ts,i)=>(ts||[]).map(t=>JSON.stringify([source,type,i,t.node,t.index]))))).sort()});
  assert.deepEqual(normalize(apply(before,operations(before,graph))),normalize(graph));
  assert.deepEqual(normalize(apply(graph,operations(graph,before))),normalize(before));
});
