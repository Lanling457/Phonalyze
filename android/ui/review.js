'use strict';
let take=null,referenceStart=0,manual=0,until=0,started=false;
const offset=()=>referenceStart+manual/1000;
const mine=s=>s-offset();
const takes=()=>entries().filter(x=>x.parent===song.id);
function duetScore(ref,voice,from,to,delay,transpose=0){
 let count=0,paired=0,hits=0,err=0,bias=0;
 for(let i=Music.lower(ref.frames,from);i<ref.frames.length;i++){
  const f=ref.frames[i];if(f.time>=to)break;
  if(!f.y)continue;
  count++;
  const v=Music.at(voice,f.time-delay);if(!v?.y)continue;
  const cents=100*(v.y-f.y-transpose);
  if(Math.abs(cents)<=50)hits++;
  paired++;err+=Math.abs(cents);bias+=cents;
 }
 return {score:paired?Math.round(hits*100/paired):null,coverage:count?Math.round(100*paired/count):0,error:paired?Math.round(err/paired):null,bias:paired?Math.round(bias/paired):null};
}
function phrases(){
 const duration=track.duration;
 if(lines.length)return lines.map((l,i)=>({text:l.text,from:Math.max(0,l.start/1000),to:Math.min(duration,l.end/1000,(lines[i+1]?.start??Infinity)/1000),words:l.words})).filter(x=>x.from<x.to);
 return Array.from({length:Math.ceil(duration/8)},(_,i)=>({text:'片段 '+(i+1),from:8*i,to:Math.min(duration,8*i+8),words:[]}));
}
function getScore(from,to){return duetScore(track,take,from,to,offset(),shift)}
const showScore=s=>s.score==null?'没有对齐的有效音高':`命中 ${s.score}% · 覆盖 ${s.coverage}% · 平均误差 ${s.error} ct`;
function duets(){
 if(mic)return stopMic();
 panel('演唱对比',
  item('实时跟唱','建议佩戴耳机，录音自动保存在本机','sing()')+
  item('导入演唱','清唱选干声，带伴奏的录音可先分离',"importPanel('take')")+
  (take?item('演唱复盘','单句音准、歌词音高谱与延迟校正','review()'):'')+
  item('导出音频','保存原曲、分轨或当前录音','exportsPanel()')+
  '<h3>这首歌的录音</h3>'+ (takes().map(x=>item(x.name,new Date(x.at).toLocaleString(),`attach('${x.id}')`,x.id===take?.id)).join('')||'<p>还没有录音</p>'));
}
function exportsPanel(){
 let html=item('原曲 WAV',song.name,"saveTrack('mix')");
 if(song.mode)html+=item(song.id==='demo'?'旋律 WAV':'人声 WAV','单独导出',"saveTrack('voice')")+item('伴奏 WAV','单独导出',"saveTrack('back')");
 if(take)html+=item('我的演唱 WAV',take.name,"saveTrack('mine')");
 panel('保存音频',html);
}
function saveTrack(kind){
 const mine=kind==='mine';
 closeSheet();send('export',{id:mine?take.id:song.id,stem:mine?(take.mode?'voice':'mix'):kind,name:'Phonalyze-'+kind});
}
function sing(from=0,to=0){
 if(mic)return;
 if(!$('busy').hidden)return toast('请等待分析完成');
 closeSheet();setLoop(-1,-1);speed=1;params();
 until=to||track.duration;started=false;
 if(to||t>track.duration-.4)t=from;
 if(stem==='mine')stem='mix';
 if(song.mode&&stem==='mix')stem='back';
 stems();openTrack(false);startMic('take');
}
async function attach(id,auto=false){
 const x=takes().find(k=>k.id===id);if(!x)return;
 send('pause');
 const data=await readTrack(x);if(song.id!==x.parent)return;
 Music.prepare(data,{smoothing:1,cutoff:55,tuning:440,minConfidence:0});
 take=Object.assign(data,x);
 referenceStart=x.start/1000;manual=Number(localStorage['delay'+id]||0);
 shift=Number(localStorage['key'+id]||0);
 setLoop(-1,-1);stem='mix';t=clamp(offset(),0,track.duration);params();stems();openTrack(false);
 if(auto){localStorage['key'+id]=shift;addons.forEach(x=>x.scored?.(take))}
 if(auto&&lesson>=0&&Math.abs(phrases()[lesson].from-referenceStart)<.3)lessonAt(lesson);
 else review();
}
function review(){
 if(!take)return;
 const total=getScore(Math.max(0,offset()),Math.min(track.duration,offset()+take.duration));
 panel('演唱复盘',`<p>${esc(take.name)} · 第二条曲线为我的演唱</p>
 <article><strong>${total.score==null?'—':total.score+'%'}</strong><p>${showScore(total)}</p><small>命中指两轨都有音高时，偏差在 ±50 音分内的比例。覆盖为原曲有效音高中可对比的比例。</small></article>
 <div class="row"><button class="grow" onclick="listen('mix')">只听原曲</button><button class="grow" onclick="listen('mine')">只听自己</button></div>
 <h3>演唱位置校正 · ${manual} ms</h3><p>人声偏晚时向左调，偏早时向右调。</p>
 <div class="row"><button onclick="delayBy(-100)">−100</button><button onclick="delayBy(-10)">−10</button><button onclick="delayBy(10)">+10</button><button onclick="delayBy(100)">+100</button></div>`+
 item('自动对齐','在当前偏移前后 3 秒内匹配音高走势','alignTake()')+
 '<h3>逐句精查</h3>'+phrases().map((p,i)=>[p,i]).filter(([p])=>p.to>offset()&&p.from<offset()+take.duration).map(([p,i])=>item(time(p.from)+'  '+p.text,showScore(getScore(p.from,p.to)),`phrase(${i})`)).join('')+
 item('删除这条录音','仅删除本机副本','removeTake()'));
}
function removeTake(){
 panel('删除这条录音？',item('确认删除',take.name,`discard()`));
}
function discard(){
 send('pause');Phone.remove(take.id);delete localStorage['delay'+take.id];delete localStorage['key'+take.id];take=null;stem='mix';stems();openTrack(false);duets();
}
function delayBy(delta){
 manual=clamp(manual+delta,-Math.min(30000,Math.round((referenceStart+take.duration-.1)*1000)),Math.min(30000,Math.round((track.duration-referenceStart-.1)*1000)));
 localStorage['delay'+take.id]=manual;
 if(stem==='mine'){stem='mix';stems();openTrack(false)}
 review();draw();
}
function alignTake(){
 let best=-1,delta=0;
 for(let k=-3000;k<=3000;k+=20){
  let total=0;
  for(let j=0;j<take.frames.length;j+=6){
   let f=take.frames[j];if(!f.y)continue;
   let ref=Music.at(track,f.time+offset()+k/1000);
   if(ref?.y)total+=Math.max(0,1-Math.abs(ref.y+shift-f.y)/1.8);
  }
  if(total>best){best=total;delta=k}
 }
 if(best<4)return toast('可对比音高不足，请手动调整');
 delayBy(delta);
}
function listen(kind,from=Math.max(0,offset()),to=0){
 closeSheet();go(0);
 if(kind==='mine'){from=Math.max(0,from,offset());to=Math.min(to||Infinity,offset()+take.duration,track.duration)}
 t=from;stem=kind;stems();setLoop(-1,-1);openTrack(true);
 if(to>from+.35&&arguments.length>1)setLoop(from,to);
}
function phrase(i){
 const p=phrases()[i],s=getScore(p.from,p.to);
 panel(p.text,`<p>${showScore(s)}</p><p>${s.bias===null?'':s.bias>0?'平均偏高 '+s.bias+' ct':'平均偏低 '+Math.abs(s.bias)+' ct'}</p>`+sheetFor(p)+
 item('循环原曲',time(p.from),'listen("mix",'+p.from+','+p.to+')')+
 item('循环我的演唱','按校正后的位置试听','listen("mine",'+p.from+','+p.to+')')+
 item('再唱一次','仅录制这一句',`sing(${p.from},${p.to})`)+item('返回复盘','查看其他乐句','review()'));
}
function sheetFor(p){
 const chars=Array.from(p.text),parts=p.words.length?p.words:chars.map((text,j)=>({text,start:1000*(p.from+j*(p.to-p.from)/chars.length)}));
 const chips=lines.length?parts.map((u,j)=>{
  const from=u.start/1000,to=(parts[j+1]?.start/1000||p.to);
  const values=track.frames.slice(Music.lower(track.frames,from),Music.lower(track.frames,to)).filter(f=>f.y).map(f=>f.y).sort((a,b)=>a-b);
  return `<button onclick="jump(${from});closeSheet()">${esc(u.text)}<small>${note(values[Math.floor(values.length/2)]+shift)}</small></button>`;
 }).join(''):track.notes.filter(n=>n.start<p.to&&n.end>p.from).map(n=>`<button onclick="jump(${n.start});closeSheet()">${note(n.n+shift)}</button>`).join('');
 return '<h3>'+(lines.length?'歌词音高谱':'音符')+'</h3>'+(lines.length&&!p.words.length?'<small>缺少逐字时间，按字数估算</small>':'')+'<div class="chips">'+chips+'</div>';
}
addons.push({
 practice:()=>item('双轨跟唱','导入演唱或用耳机实时录音','duets()'),
 tools:()=>item('跟唱与复盘','录音、音高对比、位置校准','duets()')+item('导出 WAV','保存到系统文件夹','exportsPanel()'),
 imported:x=>{if(x.parent===song.id){localStorage['key'+x.id]=shift;attach(x.id,true)}},
 changed:()=>{take=null},stems:rows=>{if(take)rows.push(['mine','自己'])},
 open:spec=>{
  send('speed',{speed,pitch:stem==='mine'?1:2**(shift/12)});
  if(stem==='mine'){
   if(mine(t)<0||mine(t)>=take.duration)t=Math.max(0,offset());
   Object.assign(spec,{id:take.id,title:take.name,stem:take.mode?'voice':'mix',ms:Math.round(mine(t)*1000)});
  }
 },
 seek:v=>stem==='mine'?Math.max(0,v-offset()*1000):v,
 position:v=>stem==='mine'?v+offset():v,
 plot:(paint,color)=>{if(take)paint(take.frames,color,0,offset())},
 ready:type=>{if(type==='take'){started=true;send('play')}},
 tick:(ms,playing)=>{if(mic==='take'&&started&&(ms/1000>=until-.045||live.length>15&&!playing))stopMic()},
 end:type=>{if(type==='take'){started=false;send('pause')}}
});
