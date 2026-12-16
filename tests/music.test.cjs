const {test} = require('node:test');
const assert = require('node:assert/strict');
require('../music.js');
test('both stems are separate UTF-8 WAV entries, with original channel counts',async()=>{
  const samples=new Float32Array(800);
  const files=[Music.wave(samples,8000),Music.wave(samples,8000,samples,samples)];
  const archive=Buffer.from(await (await Music.stemZip(...files)).arrayBuffer());
  let pos=0;
  for(const [i,file] of files.entries()){
    assert.equal(archive.readUInt32LE(pos),0x04034b50);
    const start=pos+30+archive.readUInt16LE(pos+26);
    assert.equal(archive.toString('utf8',pos+30,start),['人声.wav','伴奏.wav'][i]);
    assert.equal(archive.readUInt16LE(start+22),i+1);
    assert.deepEqual(archive.subarray(start,start+file.size),Buffer.from(await file.arrayBuffer()));
    pos=start+file.size;
  }
  assert.equal(archive.readUInt32LE(archive.length-6),pos);
});
const pref = {tuning:440,notation:'sharp',smoothing:1};
test('confidence gate includes the threshold, combines with cutoff and restores original frames',async()=>{
  const t=fixture(Array(11).fill(440));
  t.frames[0].hz=90;
  t.frames[1].confidence=.8;
  t.frames[5].confidence=.799;
  Music.prepare(t,{...pref,cutoff:100,minConfidence:80});
  assert.equal(t.frames[0].value,0);
  assert.equal(t.frames[1].value,69);
  assert.equal(t.frames[5].y,0);
  assert.equal(t.notes.length,2);
  assert.match((await Music.csv(t,pref).text()).split('\r\n')[6],/,,,,,0\.0000$/);
  Music.prepare(t,pref);
  assert.equal(t.frames[5].value,69);
  assert.equal(t.frames[5].confidence,.799);
  assert.equal(t.notes.length,1);
});
function fixture(frequencies, hop=.016) {
  const track = {hop,duration:frequencies.length*hop,
    frames:frequencies.map((hz,i)=>({hz,time:i*hop,confidence:hz?1:0}))};
  Music.prepare(track,pref);
  return track;
}
test('frequency mapping and note naming use the selected reference',()=>{
  assert.equal(Music.midi(440),69);
  assert.equal(Music.midi(216,432),57);
  assert.equal(Music.note(61,pref),'C♯4');
  assert.equal(Music.note(61,{notation:'flat'}),'D♭4');
  assert.equal(Music.note(0,pref),'—');
  assert.equal(Music.time(59.999),'01:00.00');
});
test('64 ms note threshold is stable throughout the track',()=>{
  const t = fixture(Array.from({length:63*4},(_,i)=> i%8<4?440:220));
  assert.equal(t.notes.length,63);
  assert.equal(t.low,57);
  assert.equal(t.high,69);
});
test('rests produce empty CSV fields, MIDI preserves timing and note boundaries',async()=>{
  const t = fixture([...Array(10).fill(440),...Array(10).fill(0),...Array(10).fill(220)]);
  assert.equal(t.notes.length,2);
  assert.equal(Music.at(t,.23).hz,0);
  assert.equal(Music.at(t,.45).hz,220);
  const csv = await Music.csv(t,pref).text();
  assert.match(csv,/440.000,A4,69,0.00/);
  assert.match(csv,/0.2400,,,,,0.0000/);
  const mid = Buffer.from(await Music.midiFile(t).arrayBuffer());
  assert.equal(mid.toString('ascii',0,4),'MThd');
  assert.equal(mid.readUInt32BE(18),mid.length-22);
  assert.equal(mid.readUInt16BE(12),480);
  const events=[];
  for(let offset=29,ticks=0;offset<mid.length;) {
    let delta=0, b;
    do {b=mid[offset++];delta=delta*128+(b&127)} while (b&128);
    ticks+=delta;
    events.push([ticks,mid[offset],mid[offset+1]]);
    offset+=3;
  }
  assert.deepEqual(events,[[0,144,69],[146,128,69],[300,144,57],[453,128,57],[461,255,47]]);
});
test('WAV export includes a valid header and clips over-range samples',async()=>{
  const wav = Buffer.from(await Music.wave([0,1.2,-1.2],24000).arrayBuffer());
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(24),24000);
  assert.equal(wav.readUInt32LE(40),6);
  assert.deepEqual([44,46,48].map(i=>wav.readInt16LE(i)),[0,32767,-32767]);
});
test('RMS level and silence have a finite numeric representation',()=>{
  const t=fixture(Array(64).fill(0));
  t.sampleRate=8000;
  t.samples=new Float32Array(8192).fill(.5,0,4096);
  Music.prepare(t,{...pref,energy:true});
  assert.ok(Math.abs(t.levels[5]+6.0206)<.01);
  assert.equal(t.levels[58],-120);
  assert.equal(t.notes.length,0);
});
test('low pitch filtering is reversible and affects both visual and exported notes',async()=>{
  const t=fixture([...Array(12).fill(82),...Array(12).fill(440)]);
  Music.prepare(t,{...pref,cutoff:100});
  assert.deepEqual(t.notes.map(n=>n.n),[69]);
  assert.equal(t.low,69);
  assert.equal(t.frames[0].value,0);
  assert.doesNotMatch(await Music.csv(t,pref).text(),/82.000,E2/);
  Music.prepare(t,{...pref,cutoff:0});
  assert.equal(t.low,40);
  assert.match(await Music.csv(t,pref).text(),/82.000,E2/);
});
