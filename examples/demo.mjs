import fs from 'node:fs';
import { normalizeFinal } from '../n8n/final-opus.mjs';
const read = p => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
const messages = read('./messages.json');
const fixture = read('./response.json');
const graph = read('../workflows/active-templates/manual.json');
const schema = JSON.parse(graph.nodes.find(n => n.name === 'OpenAI Final Model').parameters.options.textFormat.textOptions.schema);
const parsed = JSON.parse(normalizeFinal(
  {statusCode: 200, body: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify(fixture)}}]}}, schema
));
const lines = ['# Демо-дайджест', '', `Вымышленные сообщения: ${messages.length}. Ответ заранее подготовлен; модель не вызывается.`, '', parsed.summary, ''];
for (const t of parsed.topics) lines.push('## ' + t.topic, '', t.details, '');
if (parsed.decisions.length) lines.push('### Решения', ...parsed.decisions.map(t => '- ' + t), '');
if (parsed.tasks.length) lines.push('### Задачи', ...parsed.tasks.map(t => '- ' + t.assignee + ': ' + t.task + ' (' + t.deadline + ')'), '');
if (parsed.open_questions.length) lines.push('### Открытые вопросы', ...parsed.open_questions.map(t => '- ' + t), '');
if (parsed.links.length) lines.push('### Ссылки', ...parsed.links.map(t => '- [' + t.title + '](' + t.url + ')'), '');
console.log(lines.join('\n'));
