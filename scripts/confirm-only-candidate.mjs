import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {patchConfirmOnly} from '../n8n/confirm-only-patch.mjs';
import {operations} from './direct-command-candidate.mjs';
import {validationSdk} from './vcd19-candidate.mjs';

export function candidate(){
  const before=JSON.parse(fs.readFileSync(new URL('../n8n/versioned/manual.json',import.meta.url)));
  assert.equal(before.id,'__RUNTIME_METADATA_004__');
  const graph=patchConfirmOnly(before);
  graph.active=false;graph.activeVersionId=null;graph.activeVersion=null;
  assert.deepEqual(graph.settings,before.settings);
  return {before,graph,operations:operations(before,graph),rollback:operations(graph,before)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href&&process.argv.includes('--write')){
  const c=candidate();
  fs.writeFileSync(new URL('../n8n/manual-digest.candidate.workflow.json',import.meta.url),JSON.stringify(c.graph,null,2)+'\n');
  fs.writeFileSync(new URL('../n8n/manual-digest.sdk.ts',import.meta.url),validationSdk(c.graph));
  for(const [name,value]of [['candidate',c.graph],['operations',c.operations],['rollback',c.rollback]])fs.writeFileSync(new URL('../artifacts/private/confirm-only-'+name+'.json',import.meta.url),JSON.stringify(value,null,2)+'\n');
}
