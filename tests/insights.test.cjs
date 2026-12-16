const test = require('node:test');
const assert = require('node:assert/strict');
require('../music.js');
require('../demo.js');
const {summarize, scale} = require('../insights.js');

// Place frames at the center of consecutive one-second intervals.
const song = values => ({
  duration:values.length,
  frames:values.map((value,i) => ({time:i + .5, value}))
});
const close = (x,y) => assert.ok(Math.abs(x-y) < 1e-8, x + ' != ' + y);

test('no statistics are displayed for empty, unvoiced, or fully filtered pitch tracks', () => {
  assert.equal(summarize(song([])), null);
  assert.equal(summarize(song([0, 0, undefined, NaN, Infinity])), null);
  const track = {duration:.1, hop:.01, frames:Array.from({length:10}, (_, i) => ({time:i*.01, hz:110}))};
  Music.prepare(track, {cutoff:125, tuning:440, smoothing:0});
  assert.equal(summarize(track), null);
  Music.prepare(track, {cutoff:0, tuning:440, smoothing:0});
  const s = summarize(track);
  close(s.voiced, .1);
  assert.equal(s.mainLow, 45);
  assert.equal(s.mainHigh, 45);
});

test('header and distribution use the same stable limits after filtering', () => {
  const values=[34,...Array(8).fill(47),58,...Array(8).fill(71),72];
  const track={duration:values.length*.016,hop:.016,frames:values.map((n,i)=>({
    time:i*.016,hz:440*2**((n-69)/12),confidence:n===71 ? .6 : .98
  }))};
  for(const minConfidence of [0,80,0]) {
    Music.prepare(track,{minConfidence,smoothing:1,tuning:440});
    const s=summarize(track);
    assert.deepEqual([track.low,track.high],minConfidence?[47,47]:[47,71]);
    assert.deepEqual(s.notes.map(b=>b.n),minConfidence?[47]:[47,58,71]);
    close(s.voiced,minConfidence ? .128 : .272);
    close(s.cents[50],s.voiced);
  }
});

test('weights by nearest-frame boundaries, including the first and final partial intervals', () => {
  const track = {
    duration:1.1,
    frames:[{time:0,value:60}, {time:.2,value:0}, {time:.4,value:61}, {time:1,value:60}]
  };
  const s = summarize(track);
  close(s.voiced, .9);
  close(s.coverage, .9/1.1);
  close(s.notes[0].seconds, .5);
  close(s.notes[1].seconds, .4);
  close(s.notes[0].longest, .4);
  assert.equal(s.notes[0].at, 1);
  close(s.cents[50], .9);
});

test('rank by total duration but jump to the longest uninterrupted occurrence of each note', () => {
  const track = song([69,69,0,69,69,69,67,67,67,67,69]);
  const stats = summarize(track);
  assert.deepEqual(stats.ranked.map(b => [b.n, b.seconds, b.longest,b.at]), [
    [69,6,3,3.5], [67,4,4,6.5]
  ]);
  assert.equal(stats.longest.n, 67);
  for (const bin of stats.notes) {
    assert.equal(Math.round(Music.at(track,bin.at).value), bin.n);
  }
});

test('central range excludes rare low and high notes while preserving them in the histogram', () => {
  const s = summarize(song([47, ...Array(20).fill(60), ...Array(18).fill(66), 92]));
  assert.equal(s.mainLow, 60);
  assert.equal(s.mainHigh, 66);
  assert.deepEqual(s.notes.map(b=>b.n), [47,60,66,92]);
});

test('deviations are signed relative to the closest semitone and median ignores silence', () => {
  const s = summarize(song([68.8,69.1,0,71.4999,0,69.5]));
  for (const ct of [-50,-20,10,50]) assert.equal(s.cents[50+ct], 1);
  assert.equal(s.median, -5);
  assert.equal(summarize(song([61.08,60,61.22])).median, 8);
});

test('demo stats agree with playback pitch and both duration distributions sum to voiced time', () => {
  const track = createDemo();
  Music.prepare(track,{tuning:440,cutoff:0,smoothing:1});
  const s = summarize(track);
  close(s.cents.reduce((a,b)=>a+b,0), s.voiced);
  close(s.notes.reduce((a,b)=>a+b.seconds,0), s.voiced);
  assert.ok(0 < s.coverage && s.coverage < 1);
  assert.equal(s.ranked[0].n, 69);
  assert.equal(Math.round(Music.at(track, s.longest.at).value), s.longest.n);
});

test('percentage axes contain the tallest bar without passing 100%', () => {
  for (const peak of [.1,4,7,9.2,15.1,21,26,39,68.9,96,100]) {
    const axis = scale(peak);
    assert.ok(axis.max >= peak && axis.max <= 100);
    assert.equal(axis.count * axis.step, axis.max);
  }
});
