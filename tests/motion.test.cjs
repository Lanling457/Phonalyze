const {test}=require('node:test');
const assert=require('node:assert/strict');
const {advanceMeter}=require('../motion.js');
const meter=()=>({target:30,cents:0,v:0,speed:0,wheel:0,strobe:0});
function run(m,hz,seconds,theme,playing=true){
  for(let i=0;i<Math.round(seconds*hz);i++)advanceMeter(m,1/hz,theme,playing);
}
test('Instruments are stable across display rates and leave measured pitch unchanged',()=>{
  for(const theme of ['aurora','chromatic','titanium']){
    const low=meter(),high=meter();
    run(low,30,.2,theme);
    run(high,120,.2,theme);
    assert.ok(Math.abs(low.cents-high.cents)<.01);
    assert.ok(Math.abs(low.wheel-high.wheel)<.01);
    assert.equal(low.target,30);
    assert.ok(low.cents>0&&low.cents<30);
    low.target=-48;
    run(low,30,2,theme);
    assert.equal(low.cents,-48);
    assert.equal(low.v,0);
  }
});
test('VFD needle rebounds, the gallery follows monotonically and only the reel coasts on pause',()=>{
  const needle=meter(),gallery=meter();
  run(needle,60,.32,'titanium');
  run(gallery,60,.32,'chromatic');
  assert.ok(needle.cents>needle.target);
  assert.ok(gallery.cents<gallery.target);
  assert.equal(gallery.wheel,0);
  const {speed,strobe,wheel}=needle;
  assert.ok(speed>0&&speed<155);
  run(needle,60,.1,'titanium',false);
  assert.ok(needle.wheel>wheel&&needle.speed<speed&&needle.speed>0);
  assert.equal(needle.strobe,strobe);
  run(needle,60,1.3,'titanium',false);
  assert.equal(needle.speed,0);
  const stop=needle.wheel;
  run(needle,60,.5,'titanium',false);
  assert.equal(needle.wheel,stop);
});
test('The optical strobe tracks the direction of the pitch error',()=>{
  const dial=meter();
  run(dial,60,.2,'aurora');
  assert.ok(dial.strobe>0);
  const before=dial.strobe;
  dial.target=-35;
  run(dial,60,.2,'aurora');
  assert.ok(dial.strobe<before);
});
