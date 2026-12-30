'use strict';
const $=id=>document.getElementById(id),send=(cmd,data={})=>Phone.send(JSON.stringify({cmd,...data}));
const clamp=Music.clamp,note=n=>Music.note(n,{}),time=t=>Music.time(t,false),esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const ui=(id,val)=>{const el=$(id);if(el.textContent!==val)el.textContent=val}, toggle=(el,on)=>el.classList.toggle('active',on);
const item=(title,sub,action,active=false)=>`<button class="list ${active?'active':''}" onclick="${esc(action)}"><div class="grow">${esc(title)}<small>${esc(sub)}</small></div>${active?'✓':'›'}</button>`;
const demo={id:'demo',name:'暮色回声',mode:1,parent:''};
const entries=()=>JSON.parse(Phone.list()).sort((a,b)=>b.at-a.at);
let song=demo,track,lines=[],stem='mix',page=0,t=0,a=-1,b=-1,speed=1,shift=0,run=false,showScores=false,span=6,drag=false,ready=false;
let ctx,mic='',live=[],detector,buf=new Float32Array(2048),session=0,asset,hideTimer,job;
const addons=[];
function toast(message){
 if($('sheet').open)$('sheet').append($('toast'));else document.body.append($('toast'));
 $('toast').hidden=false;ui('toast',message);clearTimeout(hideTimer);hideTimer=setTimeout(()=>$('toast').hidden=true,3000);
}
function panel(name,html){
 ui('heading',name);$('options').innerHTML=html;
 if(!$('sheet').open)$('sheet').showModal();$('sheet').scrollTop=0;$('options').scrollTop=0;
}
function closeSheet(){$('sheet').close()}
function back(){if($('sheet').open)closeSheet();else if(mic)stopMic();else if(page)go(0);else Phone.hide()}
function background(){if(live.length)stopMic();addons.forEach(x=>x.background?.())}
function go(n){
 if(mic)stopMic();
 if(n===2&&!track)return toast('正在加载歌曲');
 page=n;
 document.querySelectorAll('main>section').forEach((el,i)=>el.hidden=i!==n);
 document.querySelectorAll('nav button').forEach((el,i)=>toggle(el,i===n));
 if(n===1)libraryPage();
 if(n===2){
  $('practice').innerHTML=practicePage();
  setArt($('practiceCover'));
 }
 if(n===3)profilePage();
 document.querySelector('main').scrollTop=0;resize();animateChart();
}
function resize(){document.body.classList.toggle('wide',!page&&innerWidth>innerHeight&&innerHeight<600);draw()}
window.addEventListener('resize',resize);
function boot(){
 if(ready)return;ready=true;initViews();
 const paths=['M3 12h3m0-5v10m4-14v18m4-15v12m4-9v6m1-3h2','M4 4v16M9 4v16M14 5l6 14','M8 5a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM4 10a8 8 0 0 0 16 0M12 18v4','M8 7a4 4 0 1 1 8 0a4 4 0 1 1-8 0M4 21a8 7 0 0 1 16 0'];
 document.querySelector('nav').innerHTML=['分析','曲库','练习','我的'].map((v,i)=>`<button onclick="go(${i})"><svg viewBox="0 0 24 24"><path d="${paths[i]}"/></svg>${v}</button>`).join('');
 go(0);choose(localStorage.last||'demo');
 setInterval(()=>{if(!document.hidden)pollPlayer()},110);
 document.addEventListener('visibilitychange',()=>{
  resetClock();
  if(!document.hidden)pollPlayer();
 });
 $('sheet').addEventListener('close',()=>{draw();animateChart()});
}
const modes=['干声分析','快速分离','AI 人声分离'];
function shared(){importPanel('shared')}
function importPanel(kind='song'){
 panel(kind==='take'?'导入我的演唱':kind==='shared'?'接收分享的歌曲':'导入音频或视频',
 '<p>选择分析方式，再从手机中选择文件。</p>'+
 [1,2,0].map(i=>choice(['mic','signal','ai'][i],modes[i],['清唱或独奏，保留原音', '无需模型，适合快速试听',Phone.model()?'已安装模型，适合带伴奏的歌曲':'下载或导入 Voc_FT 模型'][i],`pick('${kind}',${i})`)).join('')+'<p class="privacy">最长 8 分钟 · 单个文件不超过 512 MB</p>');
}
function pick(kind,how){
 if(mic)return toast('请先结束录音');
 closeSheet();
 if(how===2&&!Phone.model()){modelPanel(kind);return}
 Phone.pick(kind,how,song.id);
}
function working(on){
 clearInterval(job);$('busy').hidden=!on;
 const update=()=>{$('busy').firstChild.textContent=Phone.progress()?'本机分析 '+Phone.progress()+'%  ':'正在读取文件  '};
 if(on){update();job=setInterval(update,500)}
}

function imported(x){if(x.parent)addons.forEach(z=>z.imported?.(x));else choose(x.id)}
async function binary(id,file){const res=await fetch(id+'/'+file);return res.ok?res.arrayBuffer():null}
async function readTrack(meta){
 if(meta.id==='demo'){
  const d=createDemo();return {frames:d.frames,duration:d.duration,hop:d.hop,bpm:75,keys:[{start:0,name:'A 小调'}],words:Ly.practice};
 }
 const d=await (await fetch(meta.id+'/pitch.json')).json();
 d.keys=Tonality.identify(d.chroma);delete d.chroma;
 const bytes=await binary(meta.id,'tempo.bin');d.bpm=bytes?detectTempo(new Float32Array(bytes),4410)?.bpm:null;
 const tag=await binary(meta.id,'id3.bin');
 if(tag){const info=readId3(tag);d.cover=info.cover;d.words=info.embedded}
 return d;
}
async function choose(id){
 if(mic)return toast('请先结束录音');
 const turn=++session,next=entries().find(x=>x.id===id&&!x.parent)||demo;
 if(mic)stopMic();
 send('pause');closeSheet();
 try{
  const data=await readTrack(next);if(turn!==session)return;
  Music.prepare(data,{smoothing:1,cutoff:55,tuning:440,minConfidence:+$('limit').value});
  song=next;track=data;t=0;run=false;stem='mix';speed=1;shift=0;setLoop(-1,-1);params();localStorage.last=song.id;
  addons.forEach(x=>x.changed?.());go(0);
  if(asset)URL.revokeObjectURL(asset);
  asset=track.cover?URL.createObjectURL(track.cover):null;
  setArt($('cover'));updatePlay();
  ui('song',titleOf(song));ui('end',time(track.duration));$('seek').max=track.duration;
  stems();openTrack(false);lines=[];await reloadLyrics();draw();
 }catch(e){toast('加载失败 · '+e.message);if(next.id!=='demo')choose('demo')}
}
async function reloadLyrics(){
 const current=song.id,raw=await binary(current,'words.txt');if(current!==song.id)return;
 try{
  const text=raw?Ly.decode(raw):track.words||'';
  lines=Ly.parse(text).lines;track.approx=false;
  if(text&&!lines.length){lines=Ly.parse(Ly.distribute(text,track.duration)).lines;track.approx=true}
 }catch(e){lines=[];toast('歌词无法解析')}
 draw();
}
function stems(){
 const data=song.mode?[['mix','原曲'],['voice',song.id==='demo'?'旋律':'人声'],['back','伴奏']]:[['mix','原曲']];
 for(const x of addons)x.stems?.(data);
 $('stems').innerHTML=data.map(([k,name])=>`<button class="${stem===k?'active':''}" onclick="switchStem('${k}')">${name}</button>`).join('');
}
function switchStem(k){if(mic)return;stem=k;stems();openTrack(run);setLoop(a,b)}
function openTrack(playing){
 resetClock();
 const spec={id:song.id,stem,title:song.name,ms:Math.round(t*1000),run:playing};
 addons.forEach(x=>x.open?.(spec));send('open',spec);pollPlayer();
}
const playbackClock=new AudioClock();
let epoch=0,raf=0;
function resetClock(){epoch++;playbackClock.reset();cancelAnimationFrame(raf);raf=0}
function pollPlayer(){send('state',{sent:performance.now(),epoch})}
function play(){
 if(mic)return stopMic();
 resetClock();
 if(run)send('pause');
 else{if(t>=track.duration-.06)jump(0);send('play')}
 pollPlayer();
}
function animateChart(){
 if(raf||!track||!run||!playbackClock.valid||page||document.hidden||$('sheet').open||drag)return;
 raf=requestAnimationFrame(()=>{
  raf=0;
  if(!run||drag||page||document.hidden||$('sheet').open)return;
  const now=performance.now();
  let position=playbackClock.read(now);
  if(a>=0&&b>a)position=Math.min(position,b);
  t=clamp(position,0,track.duration);
  draw(true);
  if(now-playbackClock.at<450)animateChart();
 });
}
function state(ms,playing,sent=0,reply=epoch){
 if(!track||drag||reply!==epoch)return;
 const now=performance.now();
 if(sent&&now-sent>350)return;
 addons.forEach(x=>x.tick?.(ms,playing));
 let pos=ms/1000;
 for(const x of addons)pos=x.position?.(pos)??pos;
 const changed=run!==playing;
 run=playing;
 if(changed)updatePlay();
 if(page===1&&(changed||Math.floor(t)!==Math.floor(pos)))miniStatus(pos);
 if(!run){
  playbackClock.reset();
  if(changed||t!==pos){t=pos;draw()}
  return;
 }
 // The midpoint approximates when the native thread sampled playback.
 playbackClock.sync(pos,speed,sent?(sent+now)/2:now);
 if(page||$('sheet').open)t=pos;
 animateChart();
}
function jump(v){
 if(mic)stopMic();
 t=clamp(v,0,track.duration);
 if(a>=0&&b>a&&(t<a||t>=b))setLoop(-1,-1);
 let ms=t*1000;for(const x of addons)ms=x.seek?.(ms)??ms;
 resetClock();send('seek',{ms:Math.round(ms)});draw();
}
function setLoop(x,y){
 a=x;b=y;ui('loop',a<0?'A·B':b<0?'设 B':'取消');toggle($('loop'),a>=0);
 const delay=stem==='mine'?offset():0;
 send('range',{a:x<0?-1:Math.round(Math.max(0,x-delay)*1000),b:y<0?-1:Math.round((y-delay)*1000)});
}
function ab(){
 if(a<0){setLoop(t,-1);toast('起点 '+time(t)+'，请在终点设置 B')}
 else if(b>a)setLoop(-1,-1);
 else if(t-a>.35){setLoop(a,t);jump(a)}else toast('终点应晚于起点 0.35 秒以上')
}
function params(){resetClock();send('speed',{speed,pitch:stem==='mine'?1:Math.pow(2,shift/12)});ui('speed',speed+'×');draw()}
function speedPanel(){
 panel('播放速度','<p>调整速度，保留当前音高。</p><div class="rate-row">'+
  [.5,.75,1,1.25,1.5].map(v=>`<button class="${v===speed?'active':''}" onclick="speed=${v};params();closeSheet()">${v}×</button>`).join('')+'</div>');
}
function lyricsPanel(){
 const active=Ly.activeIndex(lines,t*1000,true);
 panel('同步歌词',choice('up','导入歌词',track.approx?'当前为纯文本估时':'支持 LRC、SRT 和纯文本',"pick('lyrics',0)")+
 lines.map((x,i)=>`<button class="lyric-row ${i===active?'active':''}" onclick="jump(${x.start/1000});closeSheet()"><time>${time(x.start/1000)}</time><span>${esc(x.text)}</span></button>`).join(''));
 const row=$('options').querySelector('.lyric-row.active');
 if(row)row.scrollIntoView({block:'center'});
}
function tools(){
 if(mic)return toast('请先结束录音');
 const actions=[
  ['list','同步歌词','lyricsPanel()'],['clock','播放速度','speedPanel()'],['data','音域统计','stats()'],
  ['tune','升降调','fitPanel()'],['lines','逐句练习','lessons()'],['mic','跟唱复盘','duets()']
 ];
 panel('歌曲工具','<div class="tools-grid">'+actions.map(([icon,text,action])=>
  `<button onclick="${action}">${iconFor(icon)}${text}</button>`).join('')+'</div>'+
  choice('down','导出音频','保存原曲、分轨或当前演唱','exportsPanel()')+
  (song.id==='demo'?'':'<button class="danger remove" onclick="deleteSong()">从曲库删除</button>'));
}
function deleteSong(){panel('确定删除这首歌？',item('删除','本机分析和关联录音将被删除，原文件不受影响','erase()'))}
function erase(){const id=song.id;localStorage.removeItem('star:'+id);send('pause');for(const x of entries())if(x.id===id||x.parent===id)Phone.remove(x.id);choose('demo')}
function stats(){
 const bins=new Map();
 for(const {n,end,start} of track.notes)bins.set(n,(bins.get(n)||0)+end-start);
 const rows=Array.from(bins.keys()).sort((x,y)=>x-y),peak=Math.max(...bins.values());
 const main=rows.find(n=>bins.get(n)===peak);
 const metric=(label,value)=>`<div><small>${label}</small><strong>${value}</strong></div>`;
 panel('音域与分布',rows.length?`<article class="score-board">
  ${metric('最低音',note(rows[0]))}${metric('最常唱',note(main))}${metric('最高音',note(rows.at(-1)))}</article>
  <p class="privacy">原调跨度 ${rows.at(-1)-rows[0]} 个半音 · 最低置信度 ${$('limit').value}%</p>`+
  keys()+'<h3>各音高时长</h3>'+bars(rows,bins,peak):'<p>当前阈值下没有稳定音符</p>'+keys());
}
function bars(rows,bins,peak){
 return rows.map(n=>`<div class="row pitch-bin"><small>${note(n)}</small><div class="grow">
  <div class="bar" style="width:${100*bins.get(n)/peak}%"></div></div><small>${bins.get(n).toFixed(1)} s</small></div>`).join('');
}
function keys(){return '<h3>调性与转调</h3>'+ (track.keys.map(k=>item(k.name,time(k.start),`jump(${k.start});closeSheet()`)).join('')||'<p>证据不足，未确定调性</p>')}
$('label').addEventListener('click',()=>{
 showScores=!showScores;
 $('label').setAttribute('aria-pressed',String(showScores));
 toggle($('label'),showScores);
 draw();
});
$('limit').oninput=e=>{ui('pct',e.target.value+'%');e.target.style.setProperty('--level',e.target.value+'%');Music.filterBlocks(track,+e.target.value);draw()};
$('seek').oninput=e=>jump(+e.target.value);
$('seek').onpointerdown=()=>drag=true;
$('seek').onlostpointercapture=()=>{drag=false;pollPlayer()};

function tone(n,d=.65,delay=0){
 ctx??=new AudioContext();ctx.resume();
 const o=ctx.createOscillator(),g=ctx.createGain(),at=ctx.currentTime+delay;
 o.type='triangle';o.frequency.value=440*2**((n-69)/12);
 g.gain.setValueAtTime(.001,at);g.gain.linearRampToValueAtTime(.27,at+.014);g.gain.exponentialRampToValueAtTime(.001,at+d);
 o.connect(g).connect(ctx.destination);o.start(at);o.stop(at+d+.01);
}
let pressed=0,grid,lastReadout=-Infinity;
let chartWidth=0,chartHeight=0,palette=null;
const canvas=$('chart'),c=canvas.getContext('2d');
function draw(animated=false){
 if(!track||page)return;
 if(animated!==true||!chartWidth){chartWidth=canvas.clientWidth;chartHeight=canvas.clientHeight}
 const w=chartWidth,h=chartHeight;if(!w||!h)return;
 const scale=Math.min(devicePixelRatio,2.5,Math.sqrt(1350000/(w*h)));
 if(canvas.width!==Math.round(w*scale)||canvas.height!==Math.round(h*scale)){canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);c.setTransform(scale,0,0,scale,0,0)}
 c.clearRect(0,0,w,h);
 if(!palette){
  const css=getComputedStyle(document.body);
  palette={};
  for(const key of ['ink','accent','second','soft','line'])palette[key]=css.getPropertyValue('--'+key);
 }
 const {accent,second,soft:muted}=palette;
 const solo=mic&&mic!=='take',now=solo?(live.at(-1)?.time||0):t;

 const frame=mic?live.at(-1):stem==='mine'?Music.at(take,mine(t)):Music.at(track,t);
 const value=mic?frame?.y:frame?.y&&frame.y+(stem==='mine'?0:shift);
 if(animated!==true||performance.now()-lastReadout>=48){
 lastReadout=performance.now();
 const key=track.keys.filter(k=>k.start<=t).at(-1);
 ui('info',[song.id==='demo'?'示例':modes[song.mode],key?.name,track.bpm&&track.bpm+' BPM',shift&&((shift>0?'+':'')+shift+' ♫')].filter(Boolean).join(' · '));
 ui('note',note(value));ui('freq',value?(440*2**((value-69)/12)).toFixed(1)+' Hz':'— Hz');
 ui('cents',value?((value>=Math.round(value)?'+':'')+Math.round((value-Math.round(value))*100)+' ct'):'— ct');
 const lyric=lines[Ly.activeIndex(lines,t*1000)];
 const html=mic==='range'?'保持长音，再逐个换音':solo?'对着麦克风唱一个长音':lyric?lyric.words.length?lyric.words.map(x=>x.start<=t*1000?'<b>'+esc(x.text)+'</b>':esc(x.text)).join(''):'<b>'+esc(lyric.text)+'</b>':lines.length?'···':'＋ 导入歌词';
 if(mic!=='drill'&&(mic!=='range'||live.length<6)&&$('lyric').innerHTML!==html)$('lyric').innerHTML=html;
 ui('elapsed',time(t));$('seek').value=t;$('seek').style.setProperty('--level',100*t/track.duration+'%');
 }
 const at=solo?span*.86:Math.min(span*.42,now);
 const left=now-at,edge=50,px=(w-edge)/span,X=s=>edge+(s-left)*px;
 let low=solo?45:track.low+shift,high=solo?80:track.high+shift;
 if(!isFinite(low)){low=48;high=72}
 if(take&&!solo&&isFinite(take.low)){low=Math.min(low,take.low);high=Math.max(high,take.high)}
 if(solo&&value){low=Math.min(low,Math.floor(value));high=Math.max(high,Math.ceil(value))}
 low-=2;high+=2;const step=(h-18)/(high-low+1),Y=n=>18+(high-n+.5)*step;
 grid={high,step,px};
 c.font='10px sans-serif';c.textAlign='center';c.textBaseline='middle';
 for(let n=low;n<=high;n++){
  const y=Y(n),black=[1,3,6,8,10].includes(n%12),active=pressed===n||!pressed&&Math.round(value)===n;
  c.fillStyle=active?accent:black?'#11152a':'#e4e7f7';c.fillRect(0,y-step/2,black?17:27,Math.max(1,step-.65));
  c.fillStyle=active?accent:muted;
  if(active||n%12===0&&(!value||Math.abs(value-n)*step>13))c.fillText(note(n),38,y);
  c.globalAlpha=active?.16:black?.06:.02;c.fillRect(edge,y-step/2,w-edge,step-.4);c.globalAlpha=1;
 }
 c.save();c.beginPath();c.rect(edge,0,w-edge,h);c.clip();
 for(let s=Math.ceil(left);s<=left+span;s++){
  if(s<0||span>9&&s%2)continue;
  c.fillStyle=muted;c.fillText(time(s),X(s),9);c.fillStyle=palette.line;c.fillRect(X(s),18,1,h);
 }
 const markers=[];
 if(!solo){
  let first=0,last=track.notes.length;
  while(first<last){
   const mid=(first+last)>>1;
   if(track.notes[mid].end<left)first=mid+1;else last=mid;
  }
  for(let i=first;i<track.notes.length;i++){
   const block=track.notes[i];
   if(block.start>left+span)break;
   let x=X(block.start),y=Y(block.n+shift),width=(block.end-block.start)*px;
   c.fillStyle=second;c.globalAlpha=.35;c.fillRect(x,y-step*.32,width,step*.64);c.globalAlpha=1;
   if(showScores){
    if(x+width>edge&&x<w){
     const mid=(Math.max(edge,x)+Math.min(w,x+width))/2;
     markers.push({x:mid,y,block,start:x,end:x+width});
    }
   }else if(width>23){
    c.fillStyle=palette.ink;c.fillText(note(block.n+shift),x+width/2,y-step*.36-7);
   }
  }
 }
 function curve(frames,ink,delta=0,offset=0){
  let prev,connected=false;
  c.strokeStyle=ink;
  c.beginPath();
  c.lineWidth=2.4;c.lineCap=c.lineJoin='round';
  for(let i=Music.lower(frames,left-offset-.08);i<frames.length;i++){
   const f=frames[i];if(f.time+offset>left+span)break;
   if(f.y&&prev?.y&&f.time-prev.time<.11&&Math.abs(f.y-prev.y)<2.4){
    if(!connected)c.moveTo(X(prev.time+offset),Y(prev.y+delta));
    c.lineTo(X(f.time+offset),Y(f.y+delta));connected=true;
   }else connected=false;
   prev=f;
  }
  c.stroke();
 }
 if(!solo)curve(track.frames,accent,shift);
 if(mic)curve(live,solo?accent:second);
 else addons.forEach(x=>x.plot?.(curve,second));
 for(const p of [a,b])if(!solo&&p>=0){c.fillStyle=second;c.fillRect(X(p),0,2,h)}
 c.fillStyle=palette.ink;c.fillRect(X(now),16,1.4,h);
 if(value){c.beginPath();c.arc(X(now),Y(value),5,0,7);c.fillStyle=mic?second:accent;c.fill();c.strokeStyle=palette.ink;c.lineWidth=2;c.stroke()}
 if(showScores){
  if(solo&&frame?.y)markers.push({x:X(now),y:Y(frame.y),block:{n:frame.y-shift,confidence:frame.confidence}});
  drawScores(markers,now,edge,w,h,step);
 }
 c.restore();
}

// Place the current note first. Alternate rows for short adjacent notes and
// keep the confidence and note name together, clear of the timeline.
function drawScores(markers,now,edge,w,h,step){
 const placed=[];
 const active=markers.find(m=>m.block.start<=now&&now<m.block.end);
 c.font='600 10px sans-serif';
 const paint=({x,y,block})=>{
  const cx=clamp(x,edge+17,w-17);
  const top=y-Math.max(6,step*.36)-12;
  const bottom=y+Math.max(6,step*.36)+12;
  const options=[top,bottom,top-25,bottom+25];
  // Reserve a fallback for the playing note even in a dense passage.
  if(active?.block===block)options.push(top>=31?top:bottom);
  for(const [index,cy] of options.entries()){
   if(cy<31||cy>h-13)continue;
   if(placed.some(p=>Math.abs(p.x-cx)<34&&Math.abs(p.y-cy)<25))continue;
   if(index<4&&markers.some(p=>p.block!==block&&p.start<cx+16&&p.end>cx-16&&Math.abs(p.y-cy)<15+step*.35))continue;
   placed.push({x:cx,y:cy});
   if(Math.abs(cy-y)>30||Math.abs(cx-x)>6){
    const side=Math.sign(cy-y);
    c.strokeStyle=palette.soft;c.lineWidth=.75;
    c.beginPath();c.moveTo(x,y+side*4);c.lineTo(cx,cy-side*12);c.stroke();
   }
   c.fillStyle='#101526ed';c.fillRect(cx-16,cy-12,32,24);
   c.fillStyle=palette.accent;c.fillText(Music.percent(block.confidence)+'%',cx,cy-5);
   c.fillStyle=palette.ink;c.fillText(note(block.n+shift),cx,cy+6);
   return;
  }
 };
 if(active)paint(active);
 for(const m of markers)if(m!==active)paint(m);
}
new ResizeObserver(draw).observe(canvas);
let origin;
const distance=ts=>Math.max(10,Math.abs(ts[0].clientX-ts[1].clientX));
canvas.ontouchstart=e=>{
 if(!grid)return;
 const p=e.touches[0],r=canvas.getBoundingClientRect();
 if(e.touches.length===2){origin={gap:distance(e.touches),span};return}
 if(p.clientX-r.x<50){pressed=grid.high-Math.floor((p.clientY-r.y-18)/grid.step);tone(pressed);draw();return}
 if(!mic){drag=true;origin={x:p.clientX,t}}
};
canvas.ontouchmove=e=>{
 if(origin?.gap&&e.touches.length===2){span=clamp(origin.span*origin.gap/distance(e.touches),1.4,18);draw()}
 else if(origin?.x)jump(origin.t+(origin.x-e.touches[0].clientX)/grid.px);
};
canvas.ontouchend=canvas.ontouchcancel=()=>{pressed=0;origin=null;drag=false;draw()};
function startMic(kind){
 if(!$("busy").hidden)return toast("请先完成分析");
 if(mic){stopMic();return}
 closeSheet();go(0);send('pause');mic=kind;live=[];buf.fill(0);detector=PitchEngine.createDetector(16000);requestMic();
}
function requestMic(){send('mic',mic==='take'?{song:song.id,start:Math.round(t*1000)}:{})}
function permission(ok){if(ok&&mic)requestMic();else{micEnd();toast('请在设置中允许麦克风权限')}}
function micReady(){updatePlay();ui('measure','结束');addons.forEach(x=>x.ready?.(mic))}
function sample(raw){
 if(!mic)return;
 const bytes=atob(raw),len=bytes.length/2;
 buf.copyWithin(0,len);
 for(let i=0;i<len;i++)buf[buf.length-len+i]=((bytes.charCodeAt(2*i)|bytes.charCodeAt(2*i+1)<<8)<<16>>16)/32768;
 const f=detector(buf);f.y=f.confidence>.38?Music.midi(f.hz):0;
 f.time=(live.at(-1)?.time??(mic==='take'?t:0))+len/16000;
 live.push(f);if(live.length>15000)live.shift();
 addons.forEach(x=>x.sample?.(f));if(!raf)draw();
}
function stopMic(){if(mic)send('stop')}
function micEnd(){const type=mic;mic='';updatePlay();ui('measure','实时测音');addons.forEach(x=>x.end?.(type));draw()}
