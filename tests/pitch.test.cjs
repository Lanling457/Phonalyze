// Run with node tests/pitch.test.cjs. No browser or installed packages needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
require('../pitch.js');

const tau = 2 * Math.PI;
const wave = (rate, duration, fn) =>
  Float32Array.from({ length: Math.round(rate * duration) }, (_, i) => fn(i / rate));
const cents = (hz, expected) => Math.abs(1200 * Math.log2(hz / expected));

test('file analysis resolves low, mid and upper pitches across sample rates', () => {
  for (const rate of [8000, 16000, 24000, 44100, 48000, 96000]) {
    for (const hz of [65.41, 110, 261.63, 440, 880, 1100]) {
      const samples = wave(rate, 0.25, t => 0.4 * Math.sin(tau * hz * t));
      const { frames, hop } = PitchEngine.analyze(samples, rate);
      assert.equal(frames.length, Math.ceil(0.25 / hop));
      frames.forEach((frame, i) => {
        assert.equal(frame.time, i * hop);
        assert.ok(cents(frame.hz, hz) < 3, `${rate} Hz sample rate, ${hz} Hz tone, got ${frame.hz}`);
        assert.ok(frame.confidence > 0.95 && frame.confidence <= 1);
      });
    }
  }
});

test('a weak third partial distinguishes a missing fundamental from its octave', () => {
  const samples=wave(44100,0.5,t=>{
    const a=tau*312.15*t;
    return .41*Math.sin(2*a)+.075*Math.sin(3*a)+.085*Math.sin(4*a);
  });
  assert.ok(PitchEngine.analyze(samples,44100).frames.every(f=>cents(f.hz,312.15)<10));
});

test('a dominant third harmonic is distinct from a genuine fifth above', () => {
  const rate=44100, root=369.99;
  const samples=wave(rate,1,t=>{
    const a=tau*root*t, b=0.751*a, sin=Math.sin;
    if(t>=0.5) return .15*sin(1.5*a)+.4*sin(3*a)+.09*sin(4.5*a)+
      .045*(sin(2*a)+sin(4*a)+sin(5*a));
    return .08*sin(2*a)+.4*sin(3*a)+.16*sin(4*a)+.11*sin(5*a)+
      .06*sin(2*b)+.14*sin(3*b)+.05*sin(5*b)+.075*sin(6*b);
  });
  const {frames}=PitchEngine.analyze(samples,rate);
  assert.ok(frames.slice(0,28).every(f=>cents(f.hz,root)<8));
  assert.ok(frames.slice(35).every(f=>cents(f.hz,1.5*root)<8));
});

test('a glide with vibrato remains continuous and unquantized', () => {
  const samples = wave(48000, 2, t =>
    0.6 * Math.sin(tau * (220 * t + 55 * t * t) + 1.2 * Math.sin(tau * 5 * t)));
  const { frames } = PitchEngine.analyze(samples, 48000);
  for (const { time, hz } of frames.slice(2, -2)) {
    const expected = 220 + 110 * time + 6 * Math.cos(tau * 5 * time);
    assert.ok(cents(hz, expected) < 5);
  }
});

test('microphone recovers weak or absent fundamentals, then resets on silence', () => {
  const detect = PitchEngine.createDetector(48000);
  for (const fundamental of [0.08, 0]) {
    const samples = wave(48000, 4096 / 48000, t =>
      fundamental * Math.sin(tau * 110 * t) +
      0.45 * Math.sin(tau * 220 * t) + 0.36 * Math.sin(tau * 330 * t));
    assert.ok(cents(detect(samples).hz, 110) < 3);
  }
  assert.deepEqual(detect(new Float32Array(4096)), { hz: 0, confidence: 0 });
  const shifted = wave(48000, 8192 / 48000, t => 0.4 * Math.sin(tau * (t < 0.08 ? 220 : 440) * t));
  assert.ok(cents(detect(shifted).hz, 440) < 3);
});

test('silence, DC offset and broadband noise do not create sustained notes', () => {
  for (const level of [0, 0.1]) {
    const samples = new Float32Array(44100).fill(level);
    const { frames } = PitchEngine.analyze(samples, 44100);
    assert.ok(frames.every(f => f.hz === 0 && f.confidence === 0));
  }
  let seed = 7;
  const noise = wave(44100, 2, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 0.04;
  });
  assert.ok(PitchEngine.analyze(noise, 44100).frames.filter(f => f.hz).length < 3);
});

test('the serialized worker is self-contained and reports monotone progress', () => {
  const context = {};
  vm.runInNewContext(`(${initPitchEngine.toString()})();`, context);
  const progress = [];
  const samples = wave(44100, 2.5, t => t < 1 ? 0 : 0.4 * Math.sin(tau * 330 * t));
  const { frames } = context.PitchEngine.analyze(samples, 44100, p => progress.push(p));
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.length > 2 && progress.every((p, i) => !i || p >= progress[i - 1]));
  assert.ok(frames.every(f => f.time > 0.95 || f.hz === 0));
  assert.ok(frames.every(f => f.time < 1.05 || cents(f.hz, 330) < 3));
});

test('the rendered demo mix follows the lead during voiced passages', () => {
  require('../demo.js');
  const demo = createDemo();
  const { frames } = PitchEngine.analyze(demo.samples, demo.sampleRate);
  let voiced = 0, correct = 0;
  for (const { time, hz } of frames) {
    const reference = demo.frames[Math.round(time / demo.hop)]?.hz;
    if (!reference) continue;
    voiced++;
    if (cents(hz, reference) < 50) correct++;
  }
  assert.ok(correct / voiced > 0.9, `${correct} / ${voiced} voiced frames within half a semitone`);
});
