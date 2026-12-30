'use strict';
// MediaPlayer reports coarse timestamps over the WebView bridge. Keep a
// continuous local clock between samples. Small clock errors change velocity
// briefly instead of moving the graph backwards.
class AudioClock {
 constructor(){this.reset()}
 reset(){
  this.valid=false;
  this.offset=0;
  this.at=0;
 }
 read(now){
  const dt=Math.max(0,Math.min(450,now-this.at));
  return this.position+dt*this.rate/1000+this.offset*Math.min(1,dt/180);
 }
 sync(pos,rate,now){
  const predicted=this.valid?this.read(now):pos;
  const error=pos-predicted;
  const snap=!this.valid||this.rate!==rate||Math.abs(error)>.14||now-this.at>450;
  this.position=snap?pos:predicted;
  this.offset=snap?0:error*.45;
  this.rate=rate;
  this.at=now;
  this.valid=true;
 }
}
if(typeof module!=='undefined')module.exports=AudioClock;
