// P1a spike (f) part 2 — claude-sonnet-5-5 rejected tool_choice "any"/"tool" (400 in results.json);
// re-test both model ids with tool_choice "auto" (the Investigator's mode). → evidence/spike/models.json
import { writeFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';

const ai = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 });
const out = [];
for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
  try {
    const m = await ai.messages.create({
      model,
      max_tokens: 300,
      tools: [{ name: 'get_liquidity_events', description: 'Fetch liquidity add/remove events for a Solana pool from CoinGecko', input_schema: { type: 'object', properties: { pool: { type: 'string' } }, required: ['pool'] } }],
      tool_choice: { type: 'auto' },
      messages: [{ role: 'user', content: 'Use the tool to check liquidity events for pool HdngvFTYVLFETcmv5ND3G3upH4yNR5r6NLyFUJtYD5mo. Do not answer without calling it.' }],
    });
    const tu = m.content.find((c) => c.type === 'tool_use');
    out.push({ model, tool_choice: 'auto', ok: true, resolved_model: m.model, stop_reason: m.stop_reason, tool_use: tu && tu.type === 'tool_use' ? { name: tu.name, input: tu.input } : null, usage: { in: m.usage.input_tokens, out: m.usage.output_tokens } });
  } catch (e) {
    out.push({ model, tool_choice: 'auto', ok: false, error: String(e).slice(0, 300) });
  }
}
writeFileSync('evidence/spike/models.json', JSON.stringify({ measured_at: new Date().toISOString(), out }, null, 2));
console.log(JSON.stringify(out));
