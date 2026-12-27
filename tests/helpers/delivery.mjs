import assert from 'node:assert/strict';
export async function ackDelivery(call,item,vk_message_id=123) {
  const reserved=item.attempt_id?item:await call('/manual/outbox/prepare',item);
  if(!item.attempt_id)assert.equal(reserved.send,true,JSON.stringify(reserved));
  return call('/manual/ack',{...item,...reserved,execution_id:item.execution_id,receipt:{outcome:'accepted',http_status:200,vk_message_id}});
}
