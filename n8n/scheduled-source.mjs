// Offline source contract. No HTTP, credentials lookup or publication.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
export const canonicalPath = new URL('./versioned/scheduled.json', import.meta.url);
export const publishedPath = new URL('./baselines/scheduled.published.json', import.meta.url);
export const manifestPath = new URL('./baselines/scheduled.published.manifest.json', import.meta.url);
export const readJson = path => JSON.parse(fs.readFileSync(path, 'utf8'));
export const stable = value => Array.isArray(value) ? value.map(stable) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
// Preserve EVERY node field, including future flags/layout, except assignments.
// Exclude top-level access/version/activation/runtime metadata explicitly.
export function safeGraph(input) {
  const w = input.workflow ?? input;
  return stable({id:w.id, name:w.name,
    nodes:w.nodes.map(({credentials, ...node}) => node),
    connections:w.connections, settings:w.settings ?? {}, nodeGroups:w.nodeGroups ?? []});
}
export const graphHash = input => createHash('sha256').update(JSON.stringify(safeGraph(input))).digest('hex');
export function diffPaths(a, b, path = '') {
  if (Object.is(a,b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return [path];
  return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(key => diffPaths(a[key],b[key],path+'/'+key));
}
function block(reason) { throw new Error('BLOCK: '+reason); }
function validateGraph(graph) {
  for (const key of ['id','name']) {
    const values = graph.nodes.map(n=>n[key]);
    if (values.some(v=>typeof v !== 'string' || !v) || new Set(values).size !== values.length) block('duplicate/missing node '+key);
  }
  const names = new Set(graph.nodes.map(n=>n.name));
  for (const [source, outputs] of Object.entries(graph.connections)) {
    if (!names.has(source)) block('unknown connection source '+source);
    for (const ports of Object.values(outputs)) for (const edges of ports) {
      const seen = new Set();
      for (const edge of edges) {
        const key=JSON.stringify(stable(edge));
        if (seen.has(key)) block('duplicate connection from '+source);
        seen.add(key);
        if (!names.has(edge.node)) block('unknown connection target from '+source);
      }
    }
  }
}
export function assertScheduledBaseline(input, {snapshot=readJson(publishedPath), manifest=readJson(manifestPath), sanitized=false}={}) {
  if (JSON.stringify(stable(snapshot)) !== JSON.stringify(safeGraph(snapshot))) block('confirmed snapshot contains excluded metadata or credential assignments');
  if (graphHash(snapshot) !== manifest.graph_sha256) block('confirmed Published snapshot hash changed');
  const graph=safeGraph(input);
  if (sanitized && JSON.stringify(stable(input)) !== JSON.stringify(graph)) block('canonical contains excluded metadata or credential assignments');
  validateGraph(graph);
  if (graph.nodes.length !== manifest.node_count) block('expected '+manifest.node_count+' nodes, got '+graph.nodes.length);
  const differences=diffPaths(safeGraph(snapshot),graph);
  if (differences.length) block('Scheduled drift at '+differences.slice(0,20).join(', '));
  return {status:'PASS',nodes:graph.nodes.length,graph_sha256:graphHash(graph),confirmed_version:manifest.published_version_id,
    production_freshness:'not established by a local snapshot; fresh Published/Draft read-back required before deployment'};
}
export function loadScheduled() {
  const graph=readJson(canonicalPath);
  assertScheduledBaseline(graph,{sanitized:true});
  return graph;
}
export function assertPublishedReadback(input) {
  const w=input.workflow??input, m=readJson(manifestPath);
  if (!w.active || w.versionId !== m.published_version_id || w.activeVersionId !== m.published_version_id || w.activeVersion?.sameAsDraft !== true) block('Published/Draft version or activity differs from confirmed baseline');
  return assertScheduledBaseline(w);
}
export function buildScheduled() {
  const first=JSON.stringify(stable(loadScheduled()),null,2)+'\n';
  const second=JSON.stringify(stable(loadScheduled()),null,2)+'\n';
  if (first !== second) block('non-reproducible Scheduled build');
  return first;
}
