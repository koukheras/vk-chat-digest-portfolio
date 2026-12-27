import {scopedDigestSource} from './scoped-digest-source.mjs';
export const VCD41_NODES=Object.freeze(['Parse Segment Analysis','Collect Segment Analyses','Format VK Digest']);
function replaceOnce(text,old,value,label){if(!text.includes(old)||text.indexOf(old)!==text.lastIndexOf(old))throw Error('VCD-41 baseline drift: '+label);return text.replace(old,value);}
export function applyScopedDigestSource(input) {
  if(input.id!=='__RUNTIME_ID_001__')throw Error('VCD-41 is Scheduled-only');
  const graph=structuredClone(input),prefix=scopedDigestSource.toString()+'\nconst digestSources=scopedDigestSource();\n';
  for(const name of VCD41_NODES){
    const matches=graph.nodes.filter(n=>n.name===name);if(matches.length!==1)throw Error('Expected unique '+name);
    const node=matches[0];let code=node.parameters.jsCode;
    if(code.includes('const digestSources='))throw Error('VCD-41 already applied');
    if(name==='Parse Segment Analysis')code=replaceOnce(code,"topicTimes.segment($('Prepare Digest Batch').item.json,chunk,analysis.topics,topics)","topicTimes.segment(digestSources.optionalBatch(chunk,$),chunk,analysis.topics,topics)",'segment evidence batch');
    if(name==='Collect Segment Analyses'){
      code=replaceOnce(code,'const first = segments[0];','const first = segments[0];\ndigestSources.assertSegments(segments);','segment isolation');
      code=replaceOnce(code,"topicTimes.collect($('Prepare Digest Batch').item.json,segments)","topicTimes.collect(digestSources.optionalBatch(first,$),segments)",'collected evidence batch');
    }
    if(name==='Format VK Digest'){
      code=replaceOnce(code,"const batch =\n  $('Prepare Digest Batch')\n    .item\n    .json;",'const batch = digestSources.requiredBatch(digest,$);','required format batch');
      code=replaceOnce(code,"let provenance=null;\ntry{provenance=$('Collect Segment Analyses').item.json.provenance;}catch{}",'const provenance=digestSources.optionalProvenance(digest,batch,$);','optional format evidence');
    }
    node.parameters.jsCode=prefix+code;
  }
  return graph;
}
