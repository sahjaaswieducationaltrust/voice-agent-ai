// Post-call coaching feedback: Claude scores the trainee against the scenario rubric.

import Anthropic from '@anthropic-ai/sdk';

let client;
function getClient() {
  // Created lazily so the server can start (and run calls) without Claude credentials.
  client ??= new Anthropic();
  return client;
}

// Can we reach Claude with the configured credentials? (models.list is free)
export async function checkClaude() {
  try {
    await getClient().models.list({ limit: 1 });
    return { ok: true, detail: 'Connected' };
  } catch (err) {
    return { ok: false, detail: err.status === 401 ? 'Credentials rejected' : 'Not configured: set ANTHROPIC_API_KEY or run ant auth login' };
  }
}

const ASSESSMENT_SCHEMA = {
  type: 'object',
  properties: {
    overall_score: { type: 'integer', description: '0-100' },
    headline: { type: 'string', description: 'One-sentence verdict for the trainee' },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          score: { type: 'integer', description: '0-5' },
          evidence: { type: 'string', description: 'What the trainee said or failed to say, quoting the transcript briefly' },
        },
        required: ['name', 'score', 'evidence'],
        additionalProperties: false,
      },
    },
    strengths: { type: 'array', items: { type: 'string' } },
    improvements: { type: 'array', items: { type: 'string' } },
    missed_actions: { type: 'array', items: { type: 'string' }, description: 'Required actions the trainee did not take' },
  },
  required: ['overall_score', 'headline', 'criteria', 'strengths', 'improvements', 'missed_actions'],
  additionalProperties: false,
};

const LABELS = {
  user: () => 'TRAINEE (call handler)',
  assistant: (p) => `CALLER (${p.caller.name})`,
  reference: () => 'ORIGINAL AGENT IN THE RECORDING (reference only, not the trainee)',
};

// turns: [{ role: 'user' | 'assistant' | 'reference', content }]
export async function assessCall(scenario, turns) {
  const transcript = turns
    .filter((t) => LABELS[t.role] && t.content?.trim())
    .map((t) => `${LABELS[t.role](scenario)}: ${t.content}`)
    .join('\n');

  const prompt = `You are an experienced contact-centre quality coach in the UK. Assess the TRAINEE's handling of this practice call.

Scenario: ${scenario.title}
Trainee brief: ${scenario.summary}

What the simulated caller knew (hidden from the trainee):
<caller_brief>
${scenario.brief}
</caller_brief>

Score each rubric criterion from 0 (not done) to 5 (excellent), in this order:
${scenario.rubric.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Then give an overall score out of 100 that reflects the criteria and the caller's outcome.

Notes:
- The transcript comes from speech-to-text, so ignore small transcription errors and judge intent.
- British colloquial language from either side is normal; don't penalise a trainee for informal but polite phrasing.
- Be specific and fair. Quote short phrases as evidence. Write feedback addressed to the trainee ("you").
- If the call was too short to judge a criterion, score it 0 and say so.
- Lines marked ORIGINAL AGENT are what a real agent said in the source recording. Do not score them; you may compare the trainee's reply with them.
- Note whether the trainee understood any regional slang the caller used.

<transcript>
${transcript || '(no speech was captured)'}
</transcript>`;

  const response = await getClient().beta.messages.create({
    model: process.env.ASSESS_MODEL || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: ASSESSMENT_SCHEMA } },
    messages: [{ role: 'user', content: prompt }],
  });

  if (response.stop_reason === 'refusal') throw new Error('The assessment request was declined by the model.');
  if (response.stop_reason === 'max_tokens') throw new Error('The assessment was cut off; try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}
