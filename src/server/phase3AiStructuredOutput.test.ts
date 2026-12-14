import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAndValidateAiJson,
  IdeaCoreScorecardSchema,
  IdeaSectionsEnrichmentSchema,
} from './ai/structuredOutput';

test('AI-03: parseAndValidateAiJson accepts valid JSON and markdown-wrapped JSON', () => {
  const validRaw = JSON.stringify({
    title: 'Artisanal Millet Snacks India',
    viabilityScore: 78,
    viabilitySignal: 'Strong Fit',
    executiveSummary: 'Strong demand in urban tier-1 markets.',
  });
  const res1 = parseAndValidateAiJson(validRaw, IdeaCoreScorecardSchema);
  assert.equal(res1.ok, true);
  if (res1.ok) {
    assert.equal(res1.data.title, 'Artisanal Millet Snacks India');
    assert.equal(res1.data.viabilityScore, 78);
  }

  const fencedRaw = `\`\`\`json\n${validRaw}\n\`\`\``;
  const res2 = parseAndValidateAiJson(fencedRaw, IdeaCoreScorecardSchema);
  assert.equal(res2.ok, true);
});

test('AI-03: parseAndValidateAiJson rejects empty, truncated, and malformed JSON', () => {
  const emptyRes = parseAndValidateAiJson('   ', IdeaCoreScorecardSchema);
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) assert.equal(emptyRes.stage, 'EMPTY');

  const truncatedRes = parseAndValidateAiJson('{"title": "Incomplete', IdeaCoreScorecardSchema);
  assert.equal(truncatedRes.ok, false);
  if (!truncatedRes.ok) assert.equal(truncatedRes.stage, 'JSON_PARSE');
});

test('AI-03: parseAndValidateAiJson rejects invalid field types and out-of-bounds numeric estimates', () => {
  const badType = JSON.stringify({
    title: 'Test',
    viabilityScore: 'very high',
  });
  const res1 = parseAndValidateAiJson(badType, IdeaCoreScorecardSchema);
  assert.equal(res1.ok, false);
  if (!res1.ok) assert.equal(res1.stage, 'SCHEMA_VALIDATION');

  const outOfBounds = JSON.stringify({
    viabilityScore: 145,
  });
  const res2 = parseAndValidateAiJson(outOfBounds, IdeaCoreScorecardSchema);
  assert.equal(res2.ok, false);
  if (!res2.ok) assert.equal(res2.stage, 'SCHEMA_VALIDATION');

  const badSegments = JSON.stringify({
    customerSegments: [{ name: '', share: '40%', need: 'Quick delivery', urgency: 'High' }],
  });
  const res3 = parseAndValidateAiJson(badSegments, IdeaSectionsEnrichmentSchema);
  assert.equal(res3.ok, false);
  if (!res3.ok) assert.equal(res3.stage, 'SCHEMA_VALIDATION');
});
