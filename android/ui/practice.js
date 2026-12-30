'use strict';
// Keep the landing page focused on the song. Training modes own their detail sheets.
const practiceIcons={
 clock:'M12 3a9 9 0 1 0 .01 0M12 7v5l3 2',
 swap:'M3 7h17l-4-4M21 17H4l4 4',
 mic:'M8 6a4 4 0 1 1 8 0v5a4 4 0 0 1-8 0zM4 10a8 8 0 0 0 16 0M12 18v4',
 lines:'M4 6h16M4 12h12M4 18h8M19 14v7M16 18h6',
 signal:'M2 11v2M6 7v10M10 3v18M14 6v12M18 9v6M22 11v2',
 range:'M3 19V9m6 10V5m6 14V2m6 17v-7M2 22h20',
 tune:'M4 7h5m4 0h7M11 5a2 2 0 1 0 .01 0M4 17h10m4 0h2M16 15a2 2 0 1 0 .01 0',
 metro:'M10 3h4l5 18H5zM8 16h8M12 16l8-11',
 note:'M10 16V5l10-2v12M10 16a3.5 3 0 1 1-7 0a3.5 3 0 1 1 7 0M20 15a3 2.6 0 1 1-6 0a3 2.6 0 1 1 6 0',
 interval:'M4 8v8M20 8v8M4 12h16M9 5l-3 3M15 19l3-3',
 repeat:'M4 9a8 8 0 0 1 15-1l1 2m0-6v6h-6M20 15a8 8 0 0 1-15 1l-1-2m0 6v-6h6',
 hold:'M3 6v12M21 6v12M6 12h12',
 steps:'M2 20h5v-5h5v-5h5V5h5',
 bend:'M2 18h3C12 18 10 6 18 6h4',
 arrow:'M9 6l6 6-6 6'
};
function iconFor(name){
 return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${practiceIcons[name]}"/></svg>`;
}
function practicePage(){
 const daily=sumTime(logbook().filter(x=>day(x.at)===day(Date.now())));
 const title=song.name.replace(/\.(mp3|wav|flac|m4a|aac|ogg|mp4|webm)$/i,'');
 const info=[track?.keys[0]?.name,track?.bpm&&track.bpm+' BPM',track&&time(track.duration)].filter(Boolean);
 const shortcuts=[
  ['signal','实时测音',"startMic('meter')"],['range','音域测试','rangeIntro()'],
  ['tune','适唱度','fitPanel()'],['metro','节拍器','metronome()']
 ];
 const skills=[
  ['repeat','听音模唱','听一遍，唱一遍','prepareDrill(0)'],
  ['hold','长音稳定','稳住一个音 6 秒','prepareDrill(1)'],
  ['steps','音阶跟唱','逐音上行与下行','prepareDrill(2)'],
  ['bend','滑音练习','平滑连接两个音','prepareDrill(3)'],
  ['note','辨认音名','听单音选音名','quizStart(0)'],
  ['interval','音程辨听','判断两音的距离','quizStart(1)']
 ];
 return `<div class="row hub-title">
  <h2 class="grow">练习室</h2>
  <button onclick="historyView()" aria-label="查看练习历史">${iconFor('clock')}今日 ${time(daily)} ${iconFor('arrow')}</button>
 </div>
 <div class="hub-grid">
 <div class="song-zone">
  <div class="song-card">
   <div class="row">
    <button class="grow now-song" onclick="go(0)" aria-label="查看歌曲音高">
     <span class="artwork" id="practiceCover"></span>
     <span class="grow"><strong class="cut">${esc(title)}</strong><small class="cut">${esc(info.join(' · '))}</small></span>
    </button>
    <button class="swap" onclick="switchSong()">${iconFor('swap')}换歌</button>
   </div>
   <div class="row actions">
    <button class="primary" onclick="duets()">${iconFor('mic')}双轨跟唱</button>
    <button onclick="lessons()">${iconFor('lines')}逐句练习</button>
   </div>
   ${lesson>=0?`<button class="resume" onclick="lessonAt(${lesson})"><span class="cut">继续第 ${lesson+1} 句　${esc(phrases()[lesson]?.text||'')}</span>${iconFor('arrow')}</button>`:''}
  </div>
  <div class="shortcuts">${shortcuts.map(([icon,title,action])=>`<button onclick="${action}"><span>${iconFor(icon)}</span>${title}</button>`).join('')}</div>
 </div>
 <div class="skills">
  <h3>专项训练</h3>
  <div class="skill-grid">${skills.map(([icon,title,hint,action])=>`<button onclick="${action}">${iconFor(icon)}<span><strong>${title}</strong><small>${hint}</small></span></button>`).join('')}</div>
 </div>
 </div>`;
}
function switchSong(){
 const list=[demo,...entries().filter(x=>!x.parent)];
 panel('选择练习歌曲',item('导入新歌','从手机选择音频或视频','importPanel()')+
  list.map(x=>item(x.name,x===demo?'内置练习曲':modes[x.mode],`practiceSong('${x.id}')`,x.id===song.id)).join(''));
}
async function practiceSong(id){
 closeSheet();
 if(id===song.id)return;
 await choose(id);
 if(song.id===id)go(2);
}
