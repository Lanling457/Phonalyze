const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parse, activeIndex, exportLrc, distribute, markLine, decode, practice
} = require('../lyrics.js');

test('LRC reads fractions, metadata, repeated stamps, translations and explicit gaps', () => {
  const { lines } = parse('\uFEFF[ar:演奏者]\r\n[offset:+150]\n[1:02.333][00:01.5]甲\n[00:01.50]A\n[00:03]\n[00:06:10]乙');
  assert.deepEqual(lines.map(l => [l.start, l.end, l.text]), [
    [1350,2850,'甲 / A'], [5950,62183,'乙'], [62183,Infinity,'甲']
  ]);
  assert.deepEqual([0,1350,2849,2850,6000,62183,1800].map(t => activeIndex(lines, t)), [-1,0,0,-1,1,2,0]);
});

test('repeating enhanced LRC keeps the original syllable intervals after a global shift', () => {
  const { lines } = parse('[00:01.00][00:11.00]<00:01.00>路<00:01.432>灯<00:02.00>');
  assert.equal(lines[1].text, '路灯');
  assert.equal(lines[1].end, 12000);
  assert.equal(activeIndex(lines[1].words,11431), 0);
  assert.equal(activeIndex(lines[1].words,11432), 1);
  assert.equal(activeIndex(lines,12000), -1);
  const shifted = parse(exportLrc(lines, -100)).lines;
  assert.equal(shifted[0].start, 900);
  assert.equal(shifted[1].words[1].start, 11332);
  assert.equal(shifted[1].end, 11900);
});

test('SRT multi-line cues and final silence survive conversion to LRC', () => {
  const { lines } = parse('1\r\n00:00:02,100 --> 00:00:03,432\r\n<i>甲</i>\r\n乙\r\n\r\n2\r\n01:02:03.456 --> 01:02:05.000\r\n丙');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, '甲 / 乙');
  assert.equal(lines[1].start, 3723456);
  assert.equal(activeIndex(lines,3432), -1);
  assert.equal(activeIndex(lines,3725000), -1);
  assert.deepEqual(parse(exportLrc(lines, 0)).lines, lines);
});

test('plain text can be stamped from the cursor, retimed, and distributed by line', () => {
  const plain = '蓝天\n\n白云';
  assert.equal(parse(plain).lines.length, 0);
  const first = markLine(plain, 0, 1250);
  const last = markLine(first.value, first.cursor, 5300);
  assert.equal(last.value, '[00:01.25]蓝天\n\n[00:05.30]白云\n');
  assert.equal(markLine(last.value, last.cursor, 8000), null);
  assert.ok(markLine(last.value, 2, 2222).value.startsWith('[00:02.222]蓝天'));
  assert.equal(distribute(last.value, 9500), '[00:00.00]蓝天\n[00:04.75]白云');
});

test('decodes Chinese UTF-8 and GBK text', () => {
  const sample = '你好';
  assert.equal(decode(new TextEncoder().encode(sample)), sample);
  assert.equal(decode(Uint8Array.of(0xc4, 0xe3, 0xba, 0xc3)), sample);
});

test('restamping enhanced lyrics preserves syllable offsets and accounts for LRC file offset', () => {
  const raw = '[offset:+100]\n[00:04.00]<00:04.00>清<00:04.50>风<00:05.00>';
  const { lines } = parse(markLine(raw, 0, 2500).value);
  assert.equal(lines[0].start, 2500);
  assert.equal(lines[0].end, 3500);
  assert.deepEqual(lines[0].words.map(w => w.start), [2500, 3000]);
});

test('original practice text has a time for every syllable and follows demo playback', () => {
  const { lines } = parse(practice);
  assert.equal(lines.length, 16);
  for (const line of lines) {
    assert.equal(line.words.length, [...line.text].length);
    assert.equal(line.start, line.words[0].start);
    assert.ok(line.words.every((w, i) => w.start < line.end && (!i || w.start > line.words[i-1].start)));
  }
  assert.equal(lines[activeIndex(lines,12200)].text, '唱给月亮听');
  assert.equal(activeIndex(lines,54400), -1);
});
