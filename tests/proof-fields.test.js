const { test } = require('node:test');
const assert = require('node:assert/strict');
const { suggestProofFields } = require('../src/domains/documents/processors/portfolioProofFields');

test('certification uses issue date rather than expiry, and PDF wording rather than invented skills', () => {
  const result = suggestProofFields('Certificate\nIssued on: 18 September 2025\nExpiry date: 30 September 2027\nCourse description: Practiced SQL joins and indexing.','certification');
  assert.equal(result.date,'18 September 2025');
  assert.equal(result.description,'Practiced SQL joins and indexing.');
});
test('achievement preserves event ranges and the stated accomplishment', () => {
  const result = suggestProofFields('Event Date: 16–18 September 2025\nEvent Title: Student Innovation Day\nAward citation: Won first place for an air monitoring dashboard.','achievement');
  assert.equal(result.date,'16 September 2025 – 18 September 2025');
  assert.equal(result.title,'Student Innovation Day');
  assert.equal(result.description,'Won first place for an air monitoring dashboard.');
});
test('does not invent a day, guess ambiguous dates, or describe unreadable files', () => {
  assert.equal(suggestProofFields('Completed on: February 2026','certification').date,'February 2026');
  for (const text of ['','Expiry Date: 18 September 2028','Issued on: 03/04/2026','Event Date: 31 February 2026']) {
    const result = suggestProofFields(text, 'achievement');
    assert.equal(result.date,'');
    assert.equal(result.description,'');
  }
});
test('does not prefill dates when two separate equally plausible dates disagree', () => {
  assert.equal(suggestProofFields('Issued on: 2 April 2026\nCompleted on: 8 April 2026','certification').date,'');
});
