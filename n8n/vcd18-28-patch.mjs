import {createReplyContextFormatter,REPLY_SEGMENT_RULES,REPLY_FINAL_RULES,REPLY_REPAIR_RULES} from './reply-context.mjs';

export const VCD18_NODES=['Build Digest Chunks','Analyze Digest Segment','Final Digest Synthesizer','Repair Digest Coverage'];
export const VCD28_NODES=['Format VK Digest'];
function replaceOnce(text,old,value,label){if(!text.includes(old)||text.indexOf(old)!==text.lastIndexOf(old))throw Error('VCD18/28 baseline drift: '+label);return text.replace(old,value);}

export function patchRepliesAndHeaders(original,{replies=true,headers=true}={}) {
  const graph=structuredClone(original),byName=name=>{const n=graph.nodes.find(n=>n.name===name);if(!n)throw Error('Missing node '+name);return n;};
  if(replies){
    const n=byName('Build Digest Chunks');let code=n.parameters.jsCode;
    if(code.includes('createReplyContextFormatter'))throw Error('VCD18 already applied');
    const start=code.indexOf('function formatReply(reply) {'),end=code.indexOf('\n\nfunction formatForwarded(',start);
    if(start<0||end<0)throw Error('VCD18 reply formatter baseline drift');
    code=code.slice(0,start)+createReplyContextFormatter.toString()+`\n\nconst replyContext=createReplyContextFormatter({batch,authorName,formatAttachments,limitNestedText,sanitizeUnicode});
let replyRenderScope;
function formatReply(reply){return replyRenderScope?replyContext.format(reply,replyRenderScope):replyContext.estimate(reply);}
`+code.slice(end);
    code=replaceOnce(code,'    baseContent +\n    visionBlock +\n    formatReply(\n      message.reply_message\n    ) +\n    formatForwarded(\n      message.fwd_messages\n    );','    baseContent +\n    visionBlock +\n    formatForwarded(message.fwd_messages);', 'message content');
    code=replaceOnce(code,'    result\n  );','    `[CURRENT_MESSAGE cmid=${Number(message.conversation_message_id)}]\\n`+result+\n    \'\\n[/CURRENT_MESSAGE]\'+formatReply(message.reply_message)\n  );','message envelope');
    const oldContext=`    const contextTranscript =
      sanitizeUnicode(
        contextItems
          .map(
            item =>
              item.text
          )
          .join('\\n')
      );`;
    const newContext=`    replyRenderScope=replyContext.scope(contextItems.map(i=>i.message),chunk.map(i=>i.message));
    const contextTranscript = sanitizeUnicode(contextItems.map(item=>formatMessage(item.message)).join('\\n'));`;
    code=replaceOnce(code,oldContext,newContext,'overlap transcript');
    code=replaceOnce(code,'        chunk\n          .map(\n            item =>\n              item.text\n          )','        chunk\n          .map(item => formatMessage(item.message))','segment transcript');
    // Initial layout reserves full quote or reference size, whichever is larger.
    n.parameters.jsCode=code;
    for(const [name,rules]of [['Analyze Digest Segment',REPLY_SEGMENT_RULES],['Final Digest Synthesizer',REPLY_FINAL_RULES],['Repair Digest Coverage',REPLY_REPAIR_RULES]])byName(name).parameters.messages.messageValues[0].message+='\n\n'+rules;
  }
  if(headers){
    const n=byName('Format VK Digest');
    n.parameters.jsCode=replaceOnce(n.parameters.jsCode,"    const starter =\n      topic.topic_starter\n        ? ` — ${topic.topic_starter}`\n        : '';\n\n    lines.push(\n      `💬 ${topic.topic}${starter}`\n    );","    lines.push(\n      `💬 ${topic.topic}`\n    );",'topic heading');
  }
  return graph;
}

export function replyHeaderOperations(before,after){
  if(JSON.stringify(before.connections)!==JSON.stringify(after.connections)||JSON.stringify(before.settings)!==JSON.stringify(after.settings))throw Error('VCD18/28 must not change graph/settings');
  return after.nodes.filter(n=>JSON.stringify(n.parameters)!==JSON.stringify(before.nodes.find(p=>p.name===n.name)?.parameters)).map(n=>({type:'updateNodeParameters',nodeName:n.name,parameters:n.parameters,replace:true}));
}
