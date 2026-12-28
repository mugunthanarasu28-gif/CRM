// Checks the AI-model path against a local stand-in server. No real model is called.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-ai-')); let reply, seen, status = 200;
const srv = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => { seen = JSON.parse(b); s.writeHead(status, { 'content-type': 'application/json' }); s.end(JSON.stringify(status === 200 ? { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } : { type: 'error', error: { type: 'authentication_error', message: 'no' } })); }); });
await new Promise(r => srv.listen(4872, '127.0.0.1', r));
Object.assign(process.env, { CRM_SKIP_DOTENV: '1', DATA_DIR: dir, ANTHROPIC_API_KEY: 'test-only', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4872', AI_PROVIDER: 'claude' });
const D = await import('../server/db.js'), A = await import('../server/services/assistant.js'), { aiStatus } = await import('../server/services/llm.js'); await (await import('../server/seed.js')).seed();
after(() => { srv.close(); srv.closeAllConnections(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const ask = () => A.answer({ text: 'I am Somchai Dee, call 081 234 5678. Price of a 2 bedroom at The Ari Garden?', name: 'Somchai Dee' });
test('uses the model reply when its prices match the database, and sends no personal data', async () => {
  const u = D.get(`SELECT u.* FROM units u JOIN projects p ON p.id=u.project_id WHERE p.name='The Ari Garden' AND bedrooms=2 AND status='available' ORDER BY price`);
  reply = { reply: `The Ari Garden ${u.code} is ฿${u.price.toLocaleString('en-US')}.`, handoff: 'none', sentiment: 'positive', score: 55 }; const r = await ask(); assert.equal(r.engine, 'claude'); assert.equal(r.reply, reply.reply);
  const sent = JSON.stringify(seen.messages); assert.ok(!/Somchai|5678/.test(sent)); assert.ok(sent.includes(u.code)); assert.equal(seen.model, 'claude-opus-5-6'); assert.equal(seen.output_config.format.type, 'json_schema');
});
test('rejects an invented price and falls back to facts', async () => { reply = { reply: 'Only ฿1,234,000 today!', handoff: 'none', sentiment: 'neutral', score: 10 }; const r = await ask(); assert.equal(r.engine, 'offline'); assert.ok(!r.reply.includes('1,234,000')); });
test('keeps answering when the AI service refuses the key', async () => { status = 401; const r = await ask(); assert.equal(r.engine, 'offline'); assert.match(aiStatus.lastError, /key was rejected/); });
