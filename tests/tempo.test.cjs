const test=require('node:test');
const assert=require('node:assert/strict');
require('../tempo.js');
require('../demo.js');
test('tempo and phase across different sample rates',()=>{
  for(const [rate,bpm] of [[12000,60],[44100,90],[48000,120],[16000,150],[22050,180]]){
    const data=new Float32Array(rate*18);
    for(let t=.15;t<18;t+=60/bpm)data[Math.round(t*rate)]=1;
    const beat=detectTempo(data,rate);
    assert.ok(Math.abs(beat.bpm-bpm)<.4);
    assert.ok(Math.abs(beat.offset-.15)<.03);
  }
});
test('original demo and unmetered audio',()=>{
  const demo=createDemo();
  assert.equal(detectTempo(demo.samples,demo.sampleRate).bpm,75);
  assert.equal(detectTempo(new Float32Array(48000),12000),null);
  assert.equal(detectTempo(Float32Array.from({length:120000},(_,i)=>Math.sin(i*440*Math.PI/6000)),12000),null);
});
