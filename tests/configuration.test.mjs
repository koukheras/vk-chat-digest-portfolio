import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

test('stage-2 deployment configurations preserve production settings and permit only interface-on/generation-off',()=>{
  const read=file=>JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
  const off=read('cloudflare/config-templates/wrangler.production.jsonc'),ui=read('cloudflare/config-templates/wrangler.interface.jsonc');
  const stage1=read('tests/fixtures/stage1-config.json');
  for(const key of ['compatibility_date','compatibility_flags','observability','routes','workers_dev','preview_urls'])assert.deepEqual(off[key],stage1[key]);
  assert.deepEqual(off.d1_databases,[stage1.d1]);assert.deepEqual(off.secrets.required,[...stage1.secret_names,'VK_MANUAL_ACCESS_TOKEN']);assert.deepEqual(off.triggers.crons,stage1.crons);
  assert.equal(off.name,'vcd-demo-worker');assert.equal(off.keep_vars,true);assert.equal(off.main,'worker-wrapper.mjs');
  const {MANUAL_MAX_MESSAGES:obsolete,...originalVars}=stage1.vars;
  assert.deepEqual(off.vars,{...originalVars,MANUAL_GENERATION_ENABLED:'false'});
  assert.deepEqual(ui,{...off,vars:{...off.vars,MANUAL_ENABLED:'true'}});
  // Real materialization still requires the historical production checksum.
  // Synthetic test config has its own fixed checksum; this is not a production attestation.
  const expected=process.env.VCD_SYNTHETIC_RUNTIME==='1'?'2fae3c42a573b212abc04b4334b8c343b8adda2a08ea18643996ef58c3a5be90':'5f5aaa7c9411fc7332160f334d2a4370810bc8f8efaff90bea228049e4104c3f';
  assert.equal(createHash('sha256').update(fs.readFileSync(new URL('../cloudflare/production-original.mjs',import.meta.url))).digest('hex'),expected);
});
