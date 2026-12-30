const assert=require('node:assert/strict');
const Clock=require('../ui/clock.js');
for(const rate of [.5,.75,1,1.25,1.5]){
 const clock=new Clock();
 let last=-1;
 for(let i=0;i<=6000;i++){
  const time=i*1000/60;
  if(i%7===0)clock.sync(10+rate*time/1000+Math.sin(i)*.025,rate,time);
  const pos=clock.read(time);
  assert.ok(pos>last&&Math.abs(pos-10-rate*time/1000)<.03);
  last=pos;
 }
 clock.sync(3,rate,100100);
 assert.equal(clock.read(100100),3);
 clock.reset();
 clock.sync(51,rate,101000);
 assert.equal(clock.read(101000),51);
}
console.log('Playback rate, jitter, loop and seek tests passed')
