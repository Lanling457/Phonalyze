'use strict';
const savedRange=()=>JSON.parse(localStorage.range||'null');
const rangeLabel=r=>r?note(r.low)+' – '+note(r.high):'尚未测量';
const shiftName=n=>!n?'原调':(n>0?'升 ':'降 ')+Math.abs(n)+' 个半音';
let lesson=-1,rangeActive=false;
function rangeIntro(){
 panel('测一测稳定音域',`<article><small>上次结果</small><h2>${rangeLabel(savedRange())}</h2></article>
 <p>从舒适的音开始，每个音持续约 1 秒。慢慢唱低，再逐音升高，最后点「结束」。至少唱出三个不同的稳定音。</p>
 <p>只记录你能稳定唱出的音。不要挤压嗓子或勉强挑战极限。</p>`+
 item('开始测试','仅在本机测量，不保存原始录音',"startMic('range')"));
}
function rangeResult(){
 const r=stableRange(live);
 if(!r||r.count<3){panel('还需要更多稳定音','<p>请用不同音高分别唱出至少三个长音。</p>'+item('重新测试','每个音保持约 1 秒','rangeIntro()'));return}
 panel('本次稳定音域',`<article><strong>${rangeLabel(r)}</strong><p>${r.count} 个不同的稳定音 · 跨度 ${r.high-r.low} 个半音</p></article>`+
 item('保存并分析当前歌曲',song.name,`useRange(${r.low},${r.high})`)+item('重新测试','替换前可以再次测量','rangeIntro()'));
}
function useRange(low,high){
 localStorage.range=JSON.stringify({low,high});
 addons.forEach(x=>x.range?.({low,high}));fitPanel();
}
function transpose(n){
 shift=clamp(n,-12,12);
 if(stem==='mine'){stem='mix';stems();openTrack(run)}
 params();fitPanel();
}
function fitPanel(){
 const r=savedRange(),blocks=track.notes,base=blocks.length?[Math.min(...blocks.map(b=>b.n)),Math.max(...blocks.map(b=>b.n))]:null;
 const now=r&&fitKey(blocks,r,shift),best=r&&bestKey(blocks,r);
 panel('适唱度与升降调',`<article><small>${esc(song.name)}</small><h2>${base?note(base[0]+shift)+' – '+note(base[1]+shift):'暂无稳定音符'}</h2><p>个人稳定音域　${rangeLabel(r)}</p></article>
 <div class="row"><button onclick="transpose(shift-1)">−1</button><b class="grow" style="text-align:center">${shiftName(shift)}</b><button onclick="transpose(shift+1)">+1</button><button onclick="transpose(0)">原调</button></div>`+
 (r&&base?`<p>按有效音符时长计算，当前约 ${now.percent}% 落在稳定音域内。建议仅供试唱参考。</p>`+
 item('应用建议 · '+shiftName(best.shift),'预计覆盖 '+best.percent+'% · 优先减少超出音域的距离与时长',`transpose(${best.shift})`,shift===best.shift):'')+
 item('试听当前调',shiftName(shift),'closeSheet();go(0);send("play")')+
 item('测量个人音域','重新测试稳定的低音和高音','rangeIntro()')+
 (now?.issues.length?'<h3>超出稳定音域的音符</h3>'+now.issues.slice(0,80).map(x=>item(note(x.n)+' · '+time(x.at),'超出 '+x.dist+' 个半音',`go(0);jump(${Math.max(0,x.at-1)});closeSheet();send('play')`)).join(''):''));
}
function lessons(){
 panel('选择练习乐句',phrases().map((x,i)=>item(x.text,time(x.from)+' – '+time(x.to),`lessonAt(${i})`)).join(''));
}
function lessonAt(i){
 const list=phrases(),p=list[i];if(!p)return lessons();
 lesson=i;
 const matched=take&&offset()<p.to&&offset()+take.duration>p.from;
 panel(`第 ${i+1} / ${list.length} 句`,`<article><h2>${esc(p.text)}</h2><p>${time(p.from)} – ${time(p.to)} · ${shiftName(shift)}</p>${matched?'<b>'+showScore(getScore(p.from,p.to))+'</b>':''}</article>`+
 sheetFor(p)+item('循环试听原曲','熟悉旋律后再录制',`listen('mix',${p.from},${p.to})`)+
 item(matched?'再唱一次':'开始跟唱','戴耳机，唱到句尾自动保存',`sing(${p.from},${p.to})`)+
 (matched?item('回放与精查','对比两条音轨',`phrase(${i})`):'')+
 `<div class="row"><button class="grow" onclick="lessonAt(${i-1})">${i?'上一句':'选句'}</button><button class="grow" onclick="lessonAt(${i+1})">${i+1===list.length?'选句':'下一句'}</button></div>`);
}
addons.push({
 changed:()=>lesson=-1,
 practice:()=>item('单句练习',lesson<0?'选一句，反复试听和跟唱':'继续第 '+(lesson+1)+' 句',lesson<0?'lessons()':'lessonAt(lesson)')+
 item('个人音域测试',rangeLabel(savedRange()),'rangeIntro()')+item('适唱度与升降调','根据稳定音域推荐移调','fitPanel()'),
 tools:()=>item('升降调与适唱度',shiftName(shift),'fitPanel()')+item('单句练习','查看歌词音高谱','lessons()'),
 ready:type=>{if(type==='range'){rangeActive=true;ui('measure','结束测试')}},
 sample:()=>{if(mic==='range'&&live.length%6===0){const r=stableRange(live);ui('lyric','已测得 '+rangeLabel(r))}},
 end:type=>{if(type==='range'&&rangeActive){rangeActive=false;rangeResult()}}
});
