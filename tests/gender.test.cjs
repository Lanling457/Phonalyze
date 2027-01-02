const test = require('node:test');
const assert = require('node:assert/strict');
const DuetGender = require('../gender.js');

test('classifySegments separates clear solo phrases and preserves chorus harmonies', () => {
  const sr = 1000;
  const n = 9000; // 9 seconds: 0-3s male solo, 3-6s female solo, 6-9s chorus (female louder by 12dB but male active!)
  const male = new Float32Array(n);
  const female = new Float32Array(n);
  for (let i = 0; i < 3000; i++) {
    male[i] = 0.25 * Math.sin(i * 0.1);
    female[i] = 0.001 * Math.sin(i * 0.2);
  }
  for (let i = 3000; i < 6000; i++) {
    male[i] = 0.001 * Math.sin(i * 0.1);
    female[i] = 0.25 * Math.sin(i * 0.2);
  }
  for (let i = 6000; i < 9000; i++) {
    // Male harmony at -26 dB (0.05) while female lead at -12 dB (0.25) -> 14 dB gap, MUST stay duet!
    male[i] = 0.05 * Math.sin(i * 0.1);
    female[i] = 0.25 * Math.sin(i * 0.2);
  }
  const segs = [
    { index: 0, start: 0, end: 3, text: '男主歌' },
    { index: 1, start: 3, end: 6, text: '女主歌' },
    { index: 2, start: 6, end: 9, text: '高潮合唱' },
  ];
  const res = DuetGender.classifySegments(segs, male, female, sr);
  assert.equal(res[0].role, 'male');
  assert.equal(res[1].role, 'female');
  assert.equal(res[2].role, 'duet');
});

test('remixStems passes lossless vocals in solo and blocks opposite leak via self-gated fidelity', () => {
  const sr = 1000;
  const n = 4000;
  const voice = new Float32Array(n);
  const maleAi = new Float32Array(n);
  const femaleAi = new Float32Array(n);
  for (let i = 0; i < 2000; i++) {
    // Pure female solo segment (0-2s)
    voice[i] = 0.3;
    maleAi[i] = 0.0;
    femaleAi[i] = 0.25;
  }
  for (let i = 2000; i < 4000; i++) {
    // Duet segment where male is silent during first half (2-3s) and active in second half (3-4s)
    voice[i] = 0.4;
    maleAi[i] = i >= 3000 ? 0.2 : 0.0;
    femaleAi[i] = 0.3;
  }
  const segs = [
    { start: 0, end: 2, role: 'female' },
    { start: 2, end: 4, role: 'duet' },
  ];
  const { maleOut, femaleOut } = DuetGender.remixStems(voice, maleAi, femaleAi, sr, { fidelity: 0.2, segments: segs });

  // Inside female solo (around t=1.0s): female gets 100% lossless voice, male is strictly 0
  assert.ok(Math.abs(femaleOut[1000] - 0.3) < 1e-4);
  assert.ok(Math.abs(maleOut[1000]) < 1e-4);

  // Inside duet when maleAi is silent (around t=2.5s): self-gated fidelity keeps maleOut near 0 (no 20% female bleed!)
  assert.ok(Math.abs(maleOut[2500]) < 1e-3);

  // Inside duet when maleAi IS active (around t=3.5s): restores 20% vocal body -> 0.8*0.2 + 0.2*0.4 = 0.24
  assert.ok(Math.abs(maleOut[3500] - 0.24) < 0.01);
});

test('buildSegments falls back cleanly to vocal silence detection without lyrics', () => {
  const sr = 1000;
  const voice = new Float32Array(5000);
  for (let i = 200; i < 1200; i++) voice[i] = 0.2 * Math.sin(i * 0.2);
  // 1s silence gap (1200..2200)
  for (let i = 2200; i < 3600; i++) voice[i] = 0.2 * Math.sin(i * 0.2);
  const segs = DuetGender.buildSegments(voice, sr, [], 0);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].fromLyrics, false);
  assert.ok(segs[0].start < 0.3 && segs[0].end > 1.1);
  assert.ok(segs[1].start > 2.1 && segs[1].end > 3.5);
});

test('unpackDuetBinary decodes aligned header and float32 stems', () => {
  const header = { status: 'ok', is_duet: true, length: 2, hop: 0.016, male_frames: [], female_frames: [] };
  let json = JSON.stringify(header);
  while (Buffer.byteLength(json) % 4 !== 0) json += ' ';
  const hb = Buffer.from(json, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(hb.length, 0);
  const m = Buffer.from(new Float32Array([0.5, -0.25]).buffer);
  const f = Buffer.from(new Float32Array([0.1, 0.2]).buffer);
  const full = Buffer.concat([lenBuf, hb, m, f]);
  const ab = full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
  const { header: parsed, maleAi, femaleAi } = DuetGender.unpackDuetBinary(ab);
  assert.equal(parsed.status, 'ok');
  assert.equal(maleAi.length, 2);
  assert.ok(Math.abs(maleAi[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(femaleAi[1] - 0.2) < 1e-6);
});

test('viterbiSegment snaps solo handoffs to silence gaps and protects weak chorus harmonies', () => {
  const sr = 1000;
  // 0-3s: male solo, 3.0-3.3s: silence breath gap, 3.3-6.3s: female solo,
  // 6.3-6.6s: breath gap, 6.6-9.0s: chorus (female loud 0.25, male weak harmony 0.08 ~ -25 dB)
  const n = 9000;
  const voice = new Float32Array(n);
  const male = new Float32Array(n);
  const female = new Float32Array(n);
  for (let i = 0; i < 3000; i++) {
    const s = 0.25 * Math.sin(i * 0.12);
    voice[i] = s;
    male[i] = s;
    female[i] = 0.0005 * Math.sin(i * 0.2);
  }
  for (let i = 3300; i < 6300; i++) {
    const s = 0.25 * Math.sin(i * 0.22);
    voice[i] = s;
    male[i] = 0.0005 * Math.sin(i * 0.12);
    female[i] = s;
  }
  for (let i = 6600; i < 9000; i++) {
    const sm = 0.08 * Math.sin(i * 0.12);
    const sf = 0.25 * Math.sin(i * 0.22);
    voice[i] = sm + sf;
    male[i] = sm;
    female[i] = sf;
  }
  const segs = DuetGender.viterbiSegment(voice, male, female, sr);
  assert.equal(segs.length, 3);
  assert.equal(segs[0].role, 'male');
  assert.equal(segs[1].role, 'female');
  assert.equal(segs[2].role, 'duet');
  // Boundary between male solo and female solo must snap cleanly inside the 3.0-3.3s breath gap
  assert.ok(segs[0].end >= 2.95 && segs[0].end <= 3.35, `expected handoff in [2.95, 3.35], got ${segs[0].end}`);
  // Boundary into chorus must snap cleanly inside the 6.3-6.6s breath gap
  assert.ok(segs[1].end >= 6.25 && segs[1].end <= 6.65, `expected chorus start in [6.25, 6.65], got ${segs[1].end}`);
});
