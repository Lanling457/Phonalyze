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

test('filters lyric credit lines in UI while preserving them in TXT export', async () => {
  assert.equal(ReviewEngine.isCreditLine('作词：周杰伦'), true);
  assert.equal(ReviewEngine.isCreditLine('词/曲：林俊杰'), true);
  assert.equal(ReviewEngine.isCreditLine('编曲：钟兴民'), true);
  assert.equal(ReviewEngine.isCreditLine('Mixed by John'), true);
  assert.equal(ReviewEngine.isCreditLine('（间奏）'), true);
  assert.equal(ReviewEngine.isCreditLine('故事的小黄花'), false);

  const ref = makeTrack(8, () => 64);
  const lines = [
    { start: 0, end: 1000, text: '晴天 - 周杰伦' },
    { start: 1000, end: 2000, text: '作词：周杰伦' },
    { start: 2000, end: 3000, text: '作曲：周杰伦' },
    { start: 3000, end: 5500, text: '故事的小黄花', words: [] },
    { start: 5500, end: 8000, text: '从出生那年就飘着', words: [] }
  ];
  const resHidden = ReviewEngine.analyze({ ref, lyricLines: lines, prefs: { hideLyricCredits: true } });
  assert.equal(resHidden.phrases.length, 2);
  assert.equal(resHidden.phrases[0].text, '故事的小黄花');

  const resShown = ReviewEngine.analyze({ ref, lyricLines: lines, prefs: { hideLyricCredits: false } });
  assert.equal(resShown.phrases.length, 5);

  const sheet = ReviewEngine.buildLyricSheet({ ref, lyricLines: lines, prefs: { hideLyricCredits: true } });
  assert.equal(sheet.rows.length, 2);
  assert.equal(sheet.rows[0].text, '故事的小黄花');
  assert.deepEqual(sheet.credits, ['晴天 - 周杰伦', '作词：周杰伦', '作曲：周杰伦']);
  const txt = await ReviewEngine.sheetToText(sheet, { notation: 'sharp' }, 'note', true).text();
  assert.ok(txt.includes('曲目信息：'));
  assert.ok(txt.includes('作词：周杰伦'));
});

test('review analyze and lyric sheet respect tolerance and ignoreOctave', () => {
  const ref = makeTrack(4, () => 64);
  const take = makeTrack(4, t => (t < 2 ? 64.65 : 76)); // +65 ct first half, +12 st second half
  take.offset = 0;
  take.shift = 0;
  const lines = [
    { start: 0, end: 2000, text: '第一句', words: [] },
    { start: 2000, end: 4000, text: '第二句', words: [] }
  ];
  const strict = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50, ignoreOctave: false } });
  assert.equal(strict.overall.match, 0);
  assert.ok(strict.phrases[1].tags.includes('疑似八度跳变'));

  const relaxed = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 75, ignoreOctave: true } });
  assert.equal(relaxed.tolerance, 75);
  assert.equal(relaxed.overall.match, 100);
  assert.ok(!relaxed.phrases[1].tags.includes('疑似八度跳变'));

  const sheet = ReviewEngine.buildLyricSheet({ ref, take, lyricLines: lines, prefs: { tolerance: 75, ignoreOctave: true } });
  assert.equal(sheet.warnTol, 150);
  assert.equal(sheet.rows[0].match, 100);
  assert.equal(sheet.rows[1].match, 100);
});

test('ordinary line LRC truncates trailing interlude and maps onto voiced frames', () => {
  // 0..2s singing four distinct pitches (60, 62, 64, 67), 2..5.5s silence interlude, 5.5..6s stray hum (72)
  const ref = makeTrack(6, t => {
    if (t < 0.5) return 60;
    if (t < 1.0) return 62;
    if (t < 1.5) return 64;
    if (t < 2.0) return 67;
    if (t >= 5.5) return 72;
    return 0;
  });
  const lines = [{ start: 0, end: 6000, text: '风过长堤', words: [] }];
  const sheet = ReviewEngine.buildLyricSheet({ ref, lyricLines: lines, prefs: { notation: 'sharp' } });
  assert.equal(sheet.estimated, true);
  const mids = sheet.rows[0].tokens.filter(t => t.singable).map(t => Math.round(t.refMidi));
  assert.deepEqual(mids, [60, 62, 64, 67]);
});

test('autoAlignLyrics recovers shifted offset, slight tempo drift, and intro-less KTV skip', () => {
  // Phrase windows in LRC: [2,5], [6,9], [10,13], [14,17]
  const lyricLines = [
    { start: 2000, end: 5000, text: '第一句' },
    { start: 6000, end: 9000, text: '第二句' },
    { start: 10000, end: 13000, text: '第三句' },
    { start: 14000, end: 17000, text: '第四句' }
  ];
  // Case 1: delayed by +3.0s and stretched by 1.03x
  const ref1 = makeTrack(24, t => {
    const windows = lyricLines.map(l => [l.start / 1000 * 1.03 + 3.0, l.end / 1000 * 1.03 + 3.0]);
    return windows.some(([a, b]) => t >= a && t <= b) ? 64 : 0;
  }, 0.05);
  const res1 = ReviewEngine.autoAlignLyrics(ref1, lyricLines, 0);
  assert.ok(res1);
  assert.ok(res1.improved);
  assert.ok(res1.matchAfter > res1.matchBefore);
  assert.ok(Math.abs(res1.offsetMs - 3000) <= 600, 'offsetMs=' + res1.offsetMs);

  // Case 2: intro-less KTV recording (LRC starts at 25s, singing starts at 2s => ~-23s offset)
  const ktvLines = [
    { start: 25000, end: 28000, text: '第一句' },
    { start: 29000, end: 32000, text: '第二句' },
    { start: 33000, end: 36000, text: '第三句' }
  ];
  const ref2 = makeTrack(20, t => {
    const windows = [[2, 5], [6, 9], [10, 13]];
    return windows.some(([a, b]) => t >= a && t <= b) ? 64 : 0;
  }, 0.05);
  const res2 = ReviewEngine.autoAlignLyrics(ref2, ktvLines, 0);
  assert.ok(res2);
  assert.ok(res2.improved);
  assert.ok(Math.abs(res2.offsetMs + 23000) <= 700, 'offsetMs=' + res2.offsetMs);
});

test('analyze computes multi-tier accuracy, histogram, zones, bias, stability and tagCounts', () => {
  // 3 phrases at different pitches: low (55), mid (64), high (74)
  const ref = makeTrack(9, t => (t < 3 ? 55 : t < 6 ? 64 : 74));
  // low: +15 ct (<=25), mid: +60 ct (50..75), high: -120 ct (>100)
  const take = makeTrack(9, t => (t < 3 ? 55.15 : t < 6 ? 64.6 : 72.8));
  take.offset = 0;
  take.shift = 0;
  const lines = [
    { start: 0, end: 3000, text: '低音句' },
    { start: 3000, end: 6000, text: '中音句' },
    { start: 6000, end: 9000, text: '高音句' }
  ];
  const res = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50 } });
  const o = res.overall;
  assert.ok(o);
  assert.ok(o.tiers.t25 > 30 && o.tiers.t25 < 37);
  assert.ok(o.tiers.t75 > 63 && o.tiers.t75 < 70);
  assert.ok(o.tiers.over100 > 30 && o.tiers.over100 < 37);
  const tierSum = o.tiers.b25 + o.tiers.b50 + o.tiers.b75 + o.tiers.b100 + o.tiers.bOver;
  assert.ok(Math.abs(tierSum - 100) < 0.01);
  assert.equal(o.histogram.length, 13);
  const histSum = o.histogram.reduce((a, b) => a + b.count, 0);
  assert.equal(histSum, o.count);
  assert.equal(o.zones.length, 3);
  assert.ok(o.zones[0].match > 95);
  assert.ok(o.zones[2].match < 5);
  assert.ok(Number.isFinite(o.medianBias) && Number.isFinite(o.stability) && o.stability > 0);
  assert.ok(res.tagCounts.length >= 1);
  assert.ok(res.tagCounts.some(x => x.tag === '整体偏低'));
});

test('vibrato filter avoids false-flagging natural 6 Hz vibrato as pitch jitter', () => {
  // Natural 6 Hz vibrato with +-60 ct amplitude around C4 (60)
  const ref = makeTrack(2, () => 60);
  const take = makeTrack(2, t => 60 + 0.60 * Math.sin(2 * Math.PI * 6 * t));
  take.offset = 0;
  take.shift = 0;
  const lines = [{ start: 0, end: 2000, text: '自然颤音句' }];
  const res = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50 } });
  assert.equal(res.phrases.length, 1);
  assert.ok(!res.phrases[0].tags.includes('音高抖动'), 'natural 6 Hz vibrato should not be flagged as jitter');
});

test('targeted diagnostics detect entry drift, interval leap miss, sustain drop, and build recommendations', () => {
  // Phrase 1 (0..2.5s): entry flat by -80 ct in first 0.25s, then spot-on
  // Phrase 2 (3..5.5s): big leap C4(60) -> G4(67) at t=4.0s, landing flat by -75 ct
  // Phrase 3 (6..8.5s): long sustained E4(64) dropping from 0 ct to -65 ct in second half
  const ref = makeTrack(9, t => {
    if (t <= 2.5) return 62;
    if (t >= 3 && t <= 5.5) return t < 4.0 ? 60 : 67;
    if (t >= 6 && t <= 8.5) return 64;
    return 0;
  });
  const take = makeTrack(9, t => {
    if (t <= 2.5) return t <= 0.26 ? 61.2 : 62;
    if (t >= 3 && t <= 5.5) return t < 4.0 ? 60 : (t <= 4.35 ? 66.25 : 67);
    if (t >= 6 && t <= 8.5) return t < 7.25 ? 64 : 63.35;
    return 0;
  });
  take.offset = 0;
  take.shift = 0;
  const lines = [
    { start: 0, end: 2500, text: '进唱句' },
    { start: 3000, end: 5500, text: '大跳句' },
    { start: 6000, end: 8500, text: '长音句' }
  ];
  const res = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50 } });
  assert.equal(res.phrases.length, 3);
  assert.ok(res.phrases[0].tags.includes('进唱偏低'));
  assert.ok(res.phrases[1].tags.includes('大跳偏低'));
  assert.ok(res.phrases[1].tip.includes('C4 → G4'));
  assert.ok(res.phrases[2].tags.includes('长音尾音下滑'));
  assert.ok(res.recommendations.length >= 1 && res.recommendations.length <= 4);
  assert.ok(res.recommendations.some(r => r.phraseIndex != null));
});

test('overall.histograms slices pitch error distribution by song section and pitch zone', () => {
  // 9s song: 0..3s low (55, +10 ct), 3..6s mid (64, +60 ct), 6..9s high (74, -120 ct)
  const ref = makeTrack(9, t => (t < 3 ? 55 : t < 6 ? 64 : 74));
  const take = makeTrack(9, t => (t < 3 ? 55.1 : t < 6 ? 64.6 : 72.8));
  take.offset = 0;
  take.shift = 0;
  const lines = [
    { start: 0, end: 3000, text: '前段低音' },
    { start: 3000, end: 6000, text: '中段中音' },
    { start: 6000, end: 9000, text: '后段高音' }
  ];
  const res = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50 } });
  const slices = res.overall.histograms;
  assert.ok(Array.isArray(slices));
  const byKey = Object.fromEntries(slices.map(s => [s.key, s]));
  for (const k of ['all', 'part1', 'part2', 'part3', 'low', 'mid', 'high']) {
    assert.ok(byKey[k], 'missing slice ' + k);
    assert.equal(byKey[k].bins.length, 13);
    assert.equal(byKey[k].bins.reduce((a, b) => a + b.count, 0), byKey[k].count);
  }
  assert.equal(byKey.part1.count + byKey.part2.count + byKey.part3.count, byKey.all.count);
  assert.equal(byKey.low.count + byKey.mid.count + byKey.high.count, byKey.all.count);
  assert.ok(byKey.high.medianBias < -100);
  assert.ok(Math.abs(byKey.low.medianBias - 10) < 5);
  assert.equal(res.profile.trend?.kind, 'fatigue');
  assert.equal(res.profile.zone?.kind, 'high');
});

test('profile detects warmup trend (shaky opening, steady finish) and weak low zone', () => {
  // 9s song: 0..3s weak opening (55, +90 ct), 3..6s steady mid (64, +5 ct), 6..9s steady high (74, +5 ct)
  const ref = makeTrack(9, t => (t < 3 ? 55 : t < 6 ? 64 : 74));
  const take = makeTrack(9, t => (t < 3 ? 55.9 : t < 6 ? 64.05 : 74.05));
  take.offset = 0;
  take.shift = 0;
  const lines = [
    { start: 0, end: 3000, text: '开头句' },
    { start: 3000, end: 6000, text: '中段句' },
    { start: 6000, end: 9000, text: '后段句' }
  ];
  const res = ReviewEngine.analyze({ ref, take, lyricLines: lines, prefs: { tolerance: 50 } });
  assert.equal(res.profile.trend?.kind, 'warmup');
  assert.equal(res.profile.zone?.kind, 'low');
  assert.ok(res.recommendations.some(r => r.title.includes('开局慢热')));
  assert.ok(res.recommendations.some(r => r.title.includes('低音区')));
});
