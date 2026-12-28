// The only file that talks to an AI model. Everything else works without one.
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';

let client;
export const aiStatus = { engine: config.ai.enabled ? 'claude' : 'offline', model: config.ai.enabled ? config.ai.model : null, lastError: null, calls: 0 };

/** Removes personal data before text leaves our servers. */
export function redact(text, name) {
  let t = String(text ?? '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]').replace(/\+?\d[\d\s().-]{7,}\d/g, m => (m.replace(/\D/g, '').length >= 9 ? '[number]' : m));
  for (const part of String(name || '').split(/\s+/).filter(p => p.length > 2)) t = t.replaceAll(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[name]');
  return t;
}

/** Returns parsed JSON matching `schema`, or null if AI is off or failed (callers then use built-in logic). */
export async function askJson({ system, user, schema, effort = 'low', maxTokens = 16000 }) {
  if (!config.ai.enabled) return null;
  try {
    client ||= new Anthropic({ timeout: 45000, maxRetries: 1 });
    aiStatus.calls++;
    const r = await client.beta.messages.create({
      model: config.ai.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }],
      output_config: { effort, format: { type: 'json_schema', schema } },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    });
    if (r.stop_reason !== 'end_turn') throw new Error(`stopped: ${r.stop_reason}`);
    const out = JSON.parse(r.content.filter(b => b.type === 'text').map(b => b.text).join(''));
    for (const k of schema.required) if (!(k in out)) throw new Error(`missing ${k}`);
    aiStatus.lastError = null;
    return out;
  } catch (e) {
    aiStatus.lastError = e instanceof Anthropic.AuthenticationError ? 'The AI key was rejected' : e instanceof Anthropic.RateLimitError ? 'AI rate limit reached' : e instanceof Anthropic.APIError ? `AI service error ${e.status ?? ''}`.trim() : `AI call failed: ${e.message}`.slice(0, 160);
    console.error('[ai]', aiStatus.lastError);
    return null;
  }
}
export const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
