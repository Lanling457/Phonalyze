const test = require('node:test');
const assert = require('node:assert/strict');
require('../music.js');
require('../review.js');

function makeTrack(duration, fn, hop = 0.02) {
  const frames = [];
  for (let t = 0; t <= duration; t += hop) {
    const value = fn(t);
    frames.push({ time: t, value, y: value, hz: value ? 440 * 2 ** ((value - 69) / 12) : 0, confidence: value ? 0.95 : 0 });
  }
  return { duration, hop, frames };
}

test('dual-track review segments by lyrics, handles key shift and ranks top issues', () => {
  const ref = makeTrack(9, t => (t < 3 ? 64 : t < 6 ? 67 : 72));
  // User sings -2 semitones overall, plus phrase 2 is flat by an extra 1 semitone (-3 total)
  const take = makeTrack(9, t => (t < 3 ? 62 : t < 6 ? 64 : 70));
  take.offset = 0;
  take.shift = -2;
  const lyricLines = [
    { start: 0, end: 3000, text: '第一句准的' },
    { start: 3000, end: 6000, text: '第二句偏低' },
    { start: 6000, end: 9000, text: '第三句也准' }
  ];
  const res = ReviewEngine.analyze({ ref, take, lyricLines, lyricDelayMs: 0 });
  assert.equal(res.mode, 'dual');
  assert.equal(res.phrases.length, 3);
  assert.equal(res.phrases[0].level, 'green');
  assert.equal(res.phrases[1].level, 'red');
  assert.ok(res.phrases[1].tags.includes('整体偏低'));
  assert.equal(res.topIssues[0].text, '第二句偏低');
});

test('auto-segments without lyrics and flags jitter and single-track mode', () => {
  const ref = makeTrack(6, t => {
    if (t >= 0.2 && t <= 2.0) return 60;
    if (t >= 3.2 && t <= 5.0) return 64 + (Math.round(t * 25) % 2 ? 0.65 : -0.65);
    return 0;
  });
  const res = ReviewEngine.analyze({ ref, take: null, lyricLines: [], lyricDelayMs: 0 });
  assert.equal(res.mode, 'single');
  assert.equal(res.phrases.length, 2);
  assert.equal(res.phrases[0].auto, true);
  assert.equal(res.phrases[0].level, 'green');
  assert.ok(res.phrases[1].tags.includes('音高抖动'));
});

test('formatPitch supports standard note names and movable-Do jianpu', () => {
  const prefs = { notation: 'sharp' };
  assert.equal(ReviewEngine.formatPitch(60, prefs, 'note', 0), 'C4');
  assert.equal(ReviewEngine.formatPitch(60, prefs, 'jianpu', 0), '1');
  assert.equal(ReviewEngine.formatPitch(67, prefs, 'jianpu', 0), '5');
  assert.equal(ReviewEngine.formatPitch(72, prefs, 'jianpu', 0), "1'");
  // A minor (keyId=21) -> relative major C (tonic=0), so A4 (69) is 6
  assert.equal(ReviewEngine.formatPitch(69, prefs, 'jianpu', 21), '6');
  // D major (keyId=2) -> D4 (62) is 1
  assert.equal(ReviewEngine.formatPitch(62, prefs, 'jianpu', 2), '1');
});

test('buildLyricSheet aligns enhanced word LRC and estimated line LRC with key shift', () => {
  const ref = makeTrack(4, t => (t < 1 ? 64 : t < 2 ? 67 : t < 3 ? 69 : 72));
  const take = makeTrack(4, t => (t < 1 ? 62 : t < 2 ? 65 : t < 3 ? 65.5 : 70)); // -2 overall, word 3 extra -1.5 semitones
  take.offset = 0;
  take.shift = -2;
  const enhanced = [{
    start: 0, end: 4000, text: '风过长堤',
    words: [
      { start: 0, text: '风' },
      { start: 1000, text: '过' },
      { start: 2000, text: '长' },
      { start: 3000, text: '堤' }
    ]
  }];
  const s1 = ReviewEngine.buildLyricSheet({ ref, take, prefs: { notation: 'sharp' }, lyricLines: enhanced, lyricDelayMs: 0 });
  assert.equal(s1.estimated, false);
  assert.equal(s1.rows.length, 1);
  assert.equal(s1.rows[0].tokens[0].level, 'good');
  assert.equal(s1.rows[0].tokens[2].level, 'bad');
  assert.equal(s1.rows[0].tokens[3].level, 'good');

  const plainLine = [{ start: 0, end: 4000, text: '风过长堤', words: [] }];
  const s2 = ReviewEngine.buildLyricSheet({ ref, take, prefs: { notation: 'sharp' }, lyricLines: plainLine, lyricDelayMs: 0 });
  assert.equal(s2.estimated, true);
  assert.equal(s2.rows[0].tokens.filter(t => t.singable).length, 4);
  const blob = ReviewEngine.sheetToText(s1, { notation: 'sharp' }, 'note', true);
  assert.ok(blob.size > 40);
});
