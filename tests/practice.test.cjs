const test=require('node:test');
const assert=require('node:assert/strict');
require('../pitch.js');
require('../music.js');
require('../demo.js');
require('../tonality.js');
require('../duet.js');

function chords(roots,rate=11025){
  const result=new Float32Array(roots.length*rate);
  for(const [i,root] of roots.entries()){
    const triad=[[0,4,7],[5,9,12],[7,11,14],[0,4,7]][i%4];
    for(const degree of triad){
      const w=2*Math.PI*261.625565*2**((root+degree)/12)/rate;
      for(let j=0;j<rate;j++) result[i*rate+j]+=.23*Math.sin(w*j);
    }
  }
  return PitchEngine.chroma(result,rate);
}
test('audio chroma follows a sustained key change but ignores a two-second excursion',()=>{
  const scale=Array(32).fill(0);
  scale.fill(2,16,18);
  const keys=Tonality.identify(chords([...scale,...Array(32).fill(2)]));
  assert.deepEqual(keys.map(s=>s.name),['C 大调','D 大调']);
  assert.ok(Math.abs(keys[1].start-32)<=1);
  assert.equal(Tonality.at(keys,40).key,2);
});
test('minor key, silence, isolated tone and sparse input',()=>{
  const d=createDemo();
  assert.deepEqual(Tonality.identify(PitchEngine.chroma(d.samples,d.sampleRate)),[{start:0,key:21,name:'A 小调'}]);
  for(const count of [0,2,32])for(const value of [0,4]){
    const row=Array(12).fill(0);row[9]=value;
    assert.deepEqual(Tonality.identify(Array(count).fill(row)),[]);
  }
});
function melody(delay,shift=0){
  const values=[60,64,67,0,65,63,62,69,71,73,68,64];
  const duration=6+delay;
  const frames=Array.from({length:Math.round(duration*100)},(_,i)=>{
    const n=values[Math.floor((i-Math.round(delay*100))/50)];
    return {time:i/100,value:n?n+shift:0};
  });
  return {duration,frames,hop:.01};
}
test('align earlier and later recordings, including octave doubles',()=>{
  for(const delay of [-.38,.62,1.33]){
    const ref=melody(0),take=melody(delay,12);
    assert.ok(Math.abs(Duet.align(ref,take)+delay)<.03);
  }
  assert.equal(Duet.align(melody(0),{duration:6,frames:[]}),null);
});
test('compare overlapping voiced frames only, preserving actual pitch error',()=>{
  const ref=melody(0),take=melody(.4,.25);
  take.offset=-.4;
  let result=Duet.measure(ref,take);
  assert.equal(result.match,100);
  assert.equal(result.mean,25);
  assert.equal(result.count,550);
  take.offset=12;
  assert.equal(Duet.measure(ref,take).match,null);
});
test('vocal preview lifts quiet material with headroom and preserves the capture',async()=>{
  const samples=new Float32Array([0,.25,-.2]);
  const raw=Music.wave(samples,44100);
  const read=async blob=>new DataView(await blob.arrayBuffer()).getInt16(46,true)/32767;
  const preview=Duet.vocalPreview(samples,44100,raw);
  assert.ok(Math.abs(await read(preview)-.92)<.001);
  assert.ok(Math.abs(await read(raw)-.25)<.001);
  assert.equal(samples[1],.25);
  for(const peak of [.01,0,.98]){
    samples[1]=peak;samples[2]=0;
    const output=await read(Duet.vocalPreview(samples,44100));
    assert.ok(Math.abs(output-(peak===.01 ? .06 : peak))<.001);
  }
});
test('alignWithKey detects transposed singing and measures shifted accuracy',()=>{
  const ref=melody(0);
  const take=melody(.45,-2);
  const matched=Duet.alignWithKey(ref,take,6);
  assert.ok(matched);
  assert.equal(matched.shift,-2);
  assert.ok(Math.abs(matched.offset+.45)<.03);
  take.offset=matched.offset;
  take.shift=0;
  assert.equal(Duet.measure(ref,take).match,0);
  take.shift=matched.shift;
  const shifted=Duet.measure(ref,take);
  assert.equal(shifted.match,100);
  assert.ok(Math.abs(shifted.mean)<1);
});
test('Duet.measure respects custom tolerance and ignoreOctave option',()=>{
  const ref=melody(0);
  const take=melody(0,.65);
  take.offset=0;
  assert.equal(Duet.measure(ref,take).match,0);
  assert.equal(Duet.measure(ref,take,{tolerance:75}).match,100);

  const oct=melody(0,12);
  oct.offset=0;
  assert.equal(Duet.measure(ref,oct).match,0);
  const ignored=Duet.measure(ref,oct,{tolerance:50,ignoreOctave:true});
  assert.equal(ignored.match,100);
  assert.ok(Math.abs(ignored.mean)<1);
});
