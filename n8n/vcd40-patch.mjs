import {topicTimeTools,TOPIC_TIME_RULES} from './topic-time.mjs';
export const VCD40_NODES=Object.freeze(['Build Digest Chunks','Analyze Digest Segment','OpenAI Segment Model','Parse Segment Analysis','Collect Segment Analyses','Format VK Digest']);
function replaceOnce(text,source,target,label) {
  if(!text.includes(source)||text.indexOf(source)!==text.lastIndexOf(source))throw Error('VCD-40 baseline drift: '+label);
  return text.replace(source,target);
}
export function applyTopicTimes(input) {
  if(input.id!=='__RUNTIME_ID_001__')throw Error('VCD-40 is Scheduled-only');
  const graph=structuredClone(input),node=name=>{const matches=graph.nodes.filter(n=>n.name===name);if(matches.length!==1)throw Error('Expected unique '+name);return matches[0];};
  if(node('Analyze Digest Segment').parameters.messages.messageValues[0].message.includes('(VCD-40)'))throw Error('VCD-40 already applied');
  const factory=topicTimeTools.toString()+'\nconst topicTimes=topicTimeTools();\n';
  let n=node('Build Digest Chunks');
  n.parameters.jsCode=replaceOnce(n.parameters.jsCode,"$('Enrich Messages with Vision')\n    .first()","$('Enrich Messages with Vision')\n    .item",'paired enriched batch');
  // .item is a property, not a method.
  n.parameters.jsCode=factory+replaceOnce(n.parameters.jsCode,'        chunk_message_count:\n          chunk.length,','        chunk_message_count:\n          chunk.length,\n\n        active_cmids: chunk.map(item=>item.message.conversation_message_id),\n        provenance_scope: topicTimes.scope(batch),','trusted active IDs');
  node('Analyze Digest Segment').parameters.messages.messageValues[0].message+='\n\n'+TOPIC_TIME_RULES;
  const options=node('OpenAI Segment Model').parameters.options.textFormat.textOptions;
  const schema=JSON.parse(options.schema),topic=schema.properties.topics.items;
  topic.properties.source_message_evidence={type:'array',maxItems:2,description:'Exact current-message evidence or [] if unknown/ambiguous; no timestamps.',items:{type:'object',properties:{cmid:{type:'integer'},quote:{type:'string',description:'Exact substantive contiguous excerpt, 20–120 Unicode characters.'}},required:['cmid','quote'],additionalProperties:false}};
  topic.required.push('source_message_evidence');options.schema=JSON.stringify(schema,null,2);
  n=node('Parse Segment Analysis');
  n.parameters.jsCode=replaceOnce(n.parameters.jsCode,"const chunkItems =\n  $('Build Digest Chunks').all();\n\nconst chunk =\n  chunkItems[$itemIndex]?.json;","const chunk = $('Build Digest Chunks').item.json;",'paired chunk');
  n.parameters.jsCode=factory+replaceOnce(n.parameters.jsCode,'    topics,',"    topics,\n\n    provenance: (()=>{try{return topicTimes.segment($('Prepare Digest Batch').item.json,chunk,analysis.topics,topics);}catch{return null;}})(),",'segment sidecar');
  n=node('Collect Segment Analyses');
  n.parameters.jsCode=factory+replaceOnce(n.parameters.jsCode,'    all_topics:\n      allTopics,',"    all_topics:\n      allTopics,\n\n    provenance: (()=>{try{return topicTimes.collect($('Prepare Digest Batch').item.json,segments);}catch{return null;}})(),",'collect sidecar');
  n=node('Format VK Digest');
  n.parameters.jsCode=replaceOnce(n.parameters.jsCode,"$('Prepare Digest Batch')\n    .first()","$('Prepare Digest Batch')\n    .item",'paired format batch');
  n.parameters.jsCode=factory+replaceOnce(n.parameters.jsCode,"const lines = [];","let provenance=null;\ntry{provenance=$('Collect Segment Analyses').item.json.provenance;}catch{}\nconst digestReleaseTs=Math.floor(Date.now()/1000);\nconst lines = [];",'resolve after all repair');
  n.parameters.jsCode=replaceOnce(n.parameters.jsCode,'      `💬 ${topic.topic}`','      `💬 ${topic.topic}${(()=>{const time=topicTimes.label(topic,batch,provenance,digestReleaseTs);return time?` — ${time}`:\'\';})()}`','optional topic time');
  return graph;
}
