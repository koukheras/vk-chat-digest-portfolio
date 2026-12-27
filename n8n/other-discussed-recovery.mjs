// Scheduled correction protocol: lossless compaction, then at most two model attempts.
import {createOtherDiscussedGuard} from './other-discussed.mjs';
import reviewed from './vcd62-reviewed-correction.json' with {type: 'json'};
export function scheduledOtherRecovery() {
  const compact = value => typeof value === 'string' ? value.replace(/[\t \u00a0]+/gu, ' ').trim().replace(/\s*\/\s*/gu, '/').replace(/[\t ]+([,.;!?])/gu, '$1') : value;
  const info = error => {
    const message = typeof error?.message === 'string' ? error.message : '';
    return {reason: /^VCD19_([A-Z_]+):/.exec(message)?.[1] ?? 'CONTEXT_OR_INTERNAL_ERROR',
      issues: ['empty_or_invalid_details', 'details_over_600', 'damaged_details', 'unfinished_sentence'].filter(code => message.includes(code))};
  };
  function compactDigest(digest, guard, source) {
    const index = guard.inspect(digest, source).index;
    if (index < 0) return digest;
    const details = compact(digest.topics[index].details);
    const result = {...digest, topics: digest.topics.map((t, i) => i === index ? {...t, details} : t)};
    return guard.inspect(result, source).issues.length ? null : result;
  }
  function prepare(digest, source, guard) {
    const frame = guard.prepare(digest, source);
    if (!frame.needs_repair) return {...frame, correction_attempts: 0};
    const recovered = compactDigest(digest, guard, source);
    if (recovered) return {...frame, digest: recovered, needs_repair: false, correction: null, correction_attempts: 0,
      validation: guard.inspect(recovered, source), correction_status: 'LOSSLESS_COMPACTION'};
    return {...frame, correction_attempts: 0};
  }
  function apply(frame, raw, requestError, guard) {
    if (frame?.needs_repair !== true || ![0, 1].includes(frame.correction_attempts ?? 0)) throw new Error('VCD19_UNEXPECTED_CORRECTION: []');
    const source = {source_topic_ids: frame.source_ids};
    guard.inspect(frame.digest, source);
    const attempts = (frame.correction_attempts ?? 0) + 1;
    let failure;
    try {
      if (requestError) throw new Error('VCD19_CORRECTION_REQUEST_FAILED: []');
      const digest = guard.apply(frame, raw);
      return {...frame, digest, needs_repair: false, correction_attempts: attempts, correction_status: 'CORRECTED'};
    } catch (error) { failure = error; }
    const recovered = compactDigest(frame.digest, guard, source);
    if (recovered) return {...frame, digest: recovered, needs_repair: false, correction_attempts: attempts, correction_status: 'LOSSLESS_FALLBACK'};
    if (attempts === 1) return {...frame, correction_attempts: 1, correction_status: 'RETRY_REQUIRED',
      correction: {...frame.correction, retry_feedback: {...info(failure),
        instruction: 'Предыдущий ответ не прошёл проверку. Верни законченный связный текст, сохрани смысл всех исходных тем. Цель 500–550 символов, не более 600. Без обрыва и многоточий.'}}};
    failure.correction_attempts = attempts;
    throw failure;
  }
  function reject(stage, context, error, workflowId, executionId) {
    throw new Error('VCD62_CORRECTION_UNRESOLVED: ' + JSON.stringify({version: 1, workflow_id: workflowId,
      execution_id: executionId, peer_id: Number.isSafeInteger(context?.peer_id) ? context.peer_id : null,
      max_cmid: Number.isSafeInteger(context?.max_cmid) ? context.max_cmid : null,
      stage, ...info(error), attempts: error?.correction_attempts ?? 0,
      publication: 'not_attempted', cursor: 'unchanged', further_retry: false}));
  }
  return {compact, prepare, apply, reject};
}
const prefix = 'const otherGuard=(' + createOtherDiscussedGuard.toString() + ')();\nconst recovery=(' + scheduledOtherRecovery.toString() + ')();\n';
export const validateScheduledOther = prefix + `try {
  return {json: recovery.prepare($json, $('Collect Segment Analyses').item.json, otherGuard)};
} catch (error) {
  recovery.reject('other_discussed_validation', $json, error, $workflow.id, $execution.id);
}`;
export const applyScheduledOther = prefix + `let frame;
try {
  frame = $('Other Discussed Needs Repair?').item.json;
  return {json: recovery.apply(frame, $json?.text, $json?.error, otherGuard)};
} catch (error) {
  recovery.reject('other_discussed_correction', frame?.digest, error, $workflow.id, $execution.id);
}`;
export const scheduledCorrectionPrompt = reviewed.prompt;
export const scheduledCorrectionSchemaText = reviewed.schema;
