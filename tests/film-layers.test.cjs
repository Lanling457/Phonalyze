const test=require('node:test');
const assert=require('node:assert/strict');
const {filmLayout,keptParts}=require('../film-layers.js');
const movieAudio=require('../video-worker.js');

test('Resize guides snap free edges independently and keep locked layers proportional',()=>{
  const {snapFilmResize}=require('../film-layers.js');
  const l={id:'text',x:.1,y:.1,w:.4,h:.2};
  const drag={l,W:1000,H:600,horizontal:[],vertical:[[.2,.2]]};
  const free=snapFilmResize(drag,{w:.403,h:.297});
  assert.equal(free.xLine,.5);
  assert.equal(free.yLine,.4);
  l.id='pitch';
  const locked=snapFilmResize(drag,{w:.403,h:.2015});
  assert.equal(locked.w/locked.h,2);
  assert.equal(locked.xLine,.5);
  assert.ok(Math.abs(locked.yLine-.3)<1e-9);
  drag.vertical=[[.303,.1]];
  assert.equal(snapFilmResize(drag,{w:.401,h:.2005}).yLine,null);
  assert.deepEqual(snapFilmResize(drag,{w:.45,h:.225}),{w:.45,h:.225});
});

test('Dragging snaps to canvas and peer guides within a screen-space radius',()=>{
  const {snapFilmAxis:snap}=require('../film-layers.js');
  assert.deepEqual(snap(.404,.2,1000,[]),{position:.4,line:.5});
  assert.equal(snap(.404,.2,2000,[]).line,null);
  assert.equal(snap(.002,.2,1000,[]).line,0);
  assert.equal(snap(.798,.2,1000,[]).line,1);
  assert.equal(snap(.301,.2,1000,[[.3,.1]]).line,.3);
  assert.equal(snap(.102,.2,1000,[[.3,.1]]).line,.3);
  assert.equal(snap(.251,.2,1000,[[.3,.1]]).line,.35);
  assert.equal(snap(.999,.2,1000,[]).position,.8);
});

test('Free layout presets fit the frame and do not mutate each other',()=>{
  for(const mode of ['background','top','side','stack','pip']){
    const layers=filmLayout(mode);
    assert.equal(new Set(layers.map(l=>l.id)).size,layers.length);
    for(const {x,y,w,h} of layers)assert.ok(x>=0&&y>=0&&x+w<=1&&y+h<=1);
    layers[0].visible=false;
    assert.ok(filmLayout(mode)[0].visible);
  }
  const stack=filmLayout('stack'),pitch=stack.find(l=>l.id==='pitch');
  assert.ok(stack[0].h<=pitch.y);
  assert.equal(stack[0].fit,'contain');
});

test('Trim intersects retained segments and skips removed audio at the exact frame boundary',()=>{
  const parts=[{a:0,b:1,keep:true},{a:1,b:3,keep:false},{a:3,b:5,keep:true}];
  const segments=keptParts([.5,4],{parts});
  assert.deepEqual(segments,[[.5,1],[3,4]]);
  const mix=new Float32Array(44100*5);
  mix.fill(.25,0,44100);mix.fill(1,44100,3*44100);mix.fill(-.5,3*44100);
  const audio=movieAudio({mix,source:'original',sampleRate:44100,start:.5,end:4,segments});
  assert.equal(audio.samples,66150);
  assert.equal(audio.at(.5),3);
  assert.equal(audio.at(0),.5);
  const packet=audio.packet(22049);
  assert.equal(packet[0],.25);
  assert.equal(packet[1],-.5);
  assert.equal(packet[1025],-.5);
  assert.deepEqual(keptParts([1,3],{parts}),[]);
});

test('Analysis layers resize uniformly within both frame orientations',()=>{
  const {fittedFilmLayer,resizeFilmLayer}=require('../film-layers.js');
  for(const portrait of [true,false]){
    const [W,H]=portrait?[1080,1920]:[1920,1080];
    for(const [id,ratio] of Object.entries(portrait?
      {pitch:984/828,stats:425/322,distribution:520/280,info:1080/300}:
      {pitch:1360/606,stats:418/350,distribution:520/280,info:1920/180})){
      const l=fittedFilmLayer(filmLayout('stack').find(layer=>layer.id===id),portrait);
      for(const [dx,dy] of [[.2,0],[0,-.2],[1,1],[-1,-1]]){
        const {w,h}=resizeFilmLayer(l,dx,dy,W,H);
        assert.ok(w>0&&h>0&&l.x+w<=1.000001&&l.y+h<=1.000001);
        assert.ok(Math.abs(w*W/(h*H)-ratio)<1e-8);
      }
    }
  }
  const mask=filmLayout('stack').find(layer=>layer.id==='mask');
  assert.equal(resizeFilmLayer(mask,-.2,0,1920,1080).h,mask.h);
});

test('Auto layout respects film bounds, visibility and protected footage',()=>{
  const {autoFilmLayout}=require('../film-layers.js');
  for(const portrait of [true,false])for(const aspect of [16/9,9/16,1]){
    const ls=filmLayout('background');
    for(const l of ls)l.visible=!['mask','mosaic'].includes(l.id);
    autoFilmLayout(ls,portrait,aspect);
    for(const a of ls.filter(l=>l.visible)){
      assert.ok(a.x>=0&&a.y>=0&&a.w>0&&a.h>0&&a.x+a.w<=1&&a.y+a.h<=1);
      for(const b of ls.filter(l=>l.visible&&l!==a))
        assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y);
    }
    const pinned=ls.filter(l=>['video','mosaic'].includes(l.id));
    pinned[1].visible=true;
    const before=structuredClone(pinned);
    autoFilmLayout(ls,!portrait,aspect);
    assert.deepEqual(pinned,before);
  }
});

test('Adding masks keeps hidden regions and a visible second region pins the video',()=>{
  const {addMosaic,autoFilmLayout}=require('../film-layers.js');
  const layers=filmLayout('background');
  const box={x:.1,y:.1,w:.2,h:.1};
  assert.equal(addMosaic(layers,box),'mosaic');
  const first=layers.at(-1);
  first.visible=false;
  first.block=60;
  assert.equal(addMosaic(layers,{...box,x:.6}),'mosaic-2');
  assert.equal(first.block,60);
  assert.equal(first.visible,false);
  assert.equal(layers.at(-1).block,32);
  const before=structuredClone(layers[0]);
  autoFilmLayout(layers,false,16/9);
  assert.deepEqual(layers[0],before);
});

test('Video configuration is independent of source files, subtitles and edits',()=>{
  const {movieStyleSnapshot}=require('../video-studio.js');
  const layers=filmLayout('stack');
  layers.find(l=>l.id==='translation').visible=true;
  const style=movieStyleSnapshot({layers,parts:[1],file:'private',translation:['old']},
    {title:'old',size:720,clip:[1,2],videoFile:'private'},true);
  assert.equal(style.options.size,720);
  assert.equal(style.layers.find(l=>l.id==='translation').visible,false);
  assert.equal(layers.find(l=>l.id==='translation').visible,true);
  assert.doesNotMatch(JSON.stringify(style),/private|old|clip|parts/);
});
