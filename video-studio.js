// Video transport has its own clock and ranges. It never seeks the main
// player, changes the practice loop or reuses a live monitor/recording mix.
function readMovieTime(value){
  const match=/^(?:(\d{1,5})[:：])?(\d+(?:[.,]\d{1,3})?)$/.exec(value.trim());
  if(!match)return NaN;
  const seconds=Number(match[2].replace(',','.'));
  if(match[1] && seconds>=60)return NaN;
  return Number(match[1]||0)*60+seconds;
}
function movieRange(duration,range,side,t){
  if(!Number.isFinite(t)||t<0||t>duration+.005)return null;
  const result=range.slice();
  result[side]=Math.min(t,duration);
  return result[1]-result[0]>=.1-1e-8?result:null;
}

function createVideoWorkspace({s,lyrics,toast,hideMenus,soundContext,pauseReference,defaults,artwork,exportMovie}){
  const $=id=>document.getElementById(id);
  const {time,clamp}=Music;
  const view=$('videoSetup'),cv=$('filmPreview'),seek=$('filmSeek'),wave=$('filmWave');
  const range=$('filmRange'),source=$('filmAudio'),volume=$('filmVolume');
  const layouts=view.querySelectorAll('[data-layout]');
  const drafts=new WeakMap();
  let item=null,playback=null,raf=0,muted=false;

  function bounds(){
    if(range.value==='ab' && item.ab)return item.ab;
    return range.value==='clip'?item.custom:[0,item.song.duration];
  }
  function settings(){
    const opts={theme:$('filmTheme').value,title:$('filmName').value,artist:$('filmArtist').value,
      layout:item.layout,size:+$('filmSize').value,fps:+$('filmFps').value,
      source:source.value,lyrics:$('filmLyrics').checked,spectrum:$('filmSpec').checked,
      cover:$('filmCover').checked,confidence:$('filmConfidence').checked};
    if(range.value!=='all')opts.clip=bounds().slice();
    return opts;
  }
  function remember(){
    if(!item)return;
    drafts.set(item.song,{opts:settings(),choice:range.value,custom:item.custom.slice(),at:item.t});
  }
  function drawWave(){
    const paint=Theme.current;
    if(!item || !wave.clientWidth)return;
    const dpr=window.devicePixelRatio||1;
    const w=wave.clientWidth,h=wave.clientHeight;
    if(wave.width!==Math.round(w*dpr)||wave.height!==Math.round(h*dpr)){
      wave.width=Math.round(w*dpr);wave.height=Math.round(h*dpr);
    }
    const c=wave.getContext('2d');
    c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,h);
    const {song,t}=item;
    const {duration}=song;
    const samples=source.value==='voice'?song.voice:song.samples;
    const subtract=source.value==='backing'?song.voice:null;
    const x=sec=>clamp(sec/duration*w,1,w-1);
    const [a,b]=bounds().map(x),now=x(t);
    const count=Math.ceil(w/4);
    if(item.wave?.length!==count || item.waveSource!==source.value){
      const data=new Float32Array(count),stride=samples.length/count;
      let peak=0;
      for(let i=0;i<count;i++){
        let p=0;
        const stop=Math.min(samples.length,Math.ceil((i+1)*stride));
        for(let k=Math.floor(i*stride);k<stop;k++)p=Math.max(p,Math.abs(samples[k]-(subtract?subtract[k]:0)));
        data[i]=p;peak=Math.max(peak,p);
      }
      item.wave=data;item.peak=peak||1;item.waveSource=source.value;
    }
    if(range.value!=='all'){
      c.fillStyle=paint.accent+'13';c.fillRect(a,0,b-a,h);
      c.fillStyle=paint.accent;c.fillRect(a-1,0,2,h);c.fillRect(b-1,0,2,h);
    }
    for(let i=0;i<count;i++){
      const pos=4*i+1;
      c.fillStyle=pos<a||pos>b?paint.line:pos<=now?paint.signal:paint.accentDeep;
      const height=2+(h-18)*(item.wave[i]/item.peak)**.78;
      c.fillRect(pos,(h-height)/2,2.4,height);
    }
    for(const key of song.keys||[]){
      if(!key.start)continue;
      c.fillStyle=paint.take;c.fillRect(x(key.start)-1,0,2,8);
    }
    c.fillStyle=paint.fg;c.fillRect(now-1,0,2,h);
    c.beginPath();c.moveTo(now-5,0);c.lineTo(now+5,0);c.lineTo(now,6);c.fill();
  }
  new ResizeObserver(drawWave).observe(wave);

  function scene(whole){
    const opts=settings();
    if(whole)delete opts.clip;
    const data=filmProject(item.song,s.prefs,item.lyric,opts,true);
    return createVideoScene(cv,data,opts.cover?item.art:null,item.cache);
  }
  function draw(){
    if(!item)return;
    const {t}=item,[a,b]=bounds();
    // Users may scrub outside the selection to extend either edge.
    if(t<a||t>b)(item.outside??=scene(true))(t);
    else item.draw(t);
    seek.value=t;
    seek.setAttribute('aria-valuetext',time(t));
    $('filmTime').textContent=time(t);
    drawWave();
  }
  function rebuild(){
    if(!item)return;
    const opts=settings(),[a,b]=bounds();
    const wide=opts.layout==='wide',long=opts.size===1080?1920:1280;
    const width=wide?long:opts.size,height=wide?opts.size:long;
    for(const btn of layouts)btn.setAttribute('aria-pressed',btn.dataset.layout===opts.layout);
    $('filmStage').classList.toggle('portrait',!wide);
    // Keep the preview proportional to the final raster, including in focus mode.
    cv.width=width;cv.height=height;
    $('filmFormat').textContent=width+' × '+height+'  ·  '+opts.fps+' FPS';
    $('filmSummary').textContent=time(b-a)+'   ·   H.264 + AAC';
    $('filmIn').value=time(a);$('filmOut').value=time(b);
    item.draw=scene(false);item.outside=null;
    draw();
  }
  function level(){
    const silent=muted||+volume.value===0;
    $('filmMute').innerHTML=icon(silent?'muted':'volume');
    $('filmMute').setAttribute('aria-pressed',silent);
    $('filmMute').title=silent?'取消预览静音':'预览静音';
    volume.style.setProperty('--percent',volume.value+'%');
    if(playback)playback.gain.gain.setTargetAtTime(silent?0:+volume.value/100,playback.ctx.currentTime,.01);
  }
  volume.oninput=()=>{muted=false;level()};
  $('filmMute').onclick=()=>{
    if(+volume.value===0){volume.value=75;muted=false}else muted=!muted;
    level();
  };
  function button(playing){
    const btn=$('filmPlay');
    btn.innerHTML=icon(playing?'pause':'play');
    btn.title=(playing?'暂停':'播放')+'预览 (空格)';
    btn.setAttribute('aria-label',playing?'暂停预览':'播放预览');
  }
  function position(){
    return Math.min(playback.end,playback.from+Math.max(0,playback.ctx.currentTime-playback.when));
  }
  function pause(){
    if(!playback)return;
    item.t=position();
    const {sources,gain}=playback;
    playback=null;cancelAnimationFrame(raf);
    for(const node of sources){node.onended=null;node.stop();node.disconnect()}
    gain.disconnect();button(false);
    draw();
  }
  function play(){
    if(!item||playback)return;
    const [a,b]=bounds(),song=item.song;
    if(item.t<a||item.t>=b-.005)item.t=a;
    try{
      const ctx=soundContext(),gain=ctx.createGain();
      const sources=[];
      const mono=(samples,key)=>{
        if(!item[key]){
          const buf=ctx.createBuffer(1,samples.length,song.sampleRate);
          buf.copyToChannel(samples,0);item[key]=buf;
        }
        return item[key];
      };
      const connect=(buf,invert=false)=>{
        const node=ctx.createBufferSource();
        node.buffer=buf;
        if(invert){
          const minus=ctx.createGain();minus.gain.value=-1;
          node.connect(minus).connect(gain);
        }else node.connect(gain);
        sources.push(node);
      };
      if(source.value!=='voice')connect(song.buffer||mono(song.samples,'mixBuffer'));
      if(source.value!=='original')connect(mono(song.voice,'voiceBuffer'),source.value==='backing');
      gain.gain.value=muted?0:+volume.value/100;
      gain.connect(ctx.destination);
      const when=ctx.currentTime+.015;
      playback={ctx,gain,sources,when,from:item.t,end:b};
      sources[0].onended=()=>{
        if(playback?.sources===sources){pause();item.t=b;draw()}
      };
      for(const node of sources)node.start(when,item.t,b-item.t);
      button(true);
      const tick=()=>{
        if(!playback)return;
        const t=position();
        if(t>=b){pause();return}
        if(t-item.t>=1/ +$('filmFps').value-.002){item.t=t;draw()}
        raf=requestAnimationFrame(tick);
      };
      tick();
    }catch{pause();toast('无法播放此音轨，请检查音频设备')}
  }
  function go(seconds,resume=!!playback){
    pause();
    item.t=clamp(seconds,0,item.song.duration);
    draw();
    if(resume&&item.t>=bounds()[0]&&item.t<bounds()[1])play();
  }
  $('filmPlay').onclick=()=>playback?pause():play();
  $('filmBack').onclick=()=>go(item.t-5);
  $('filmForward').onclick=()=>go(item.t+5);
  $('filmToStart').onclick=()=>go(bounds()[0]);
  seek.onpointerdown=()=>{item.dragging=!!playback;pause()};
  seek.oninput=()=>go(+seek.value,false);
  seek.onpointerup=()=>{
    if(item?.dragging && item.t>=bounds()[0] && item.t<bounds()[1])play();
    if(item)item.dragging=false;
  };
  function mark(side,t){
    const next=movieRange(item.song.duration,bounds(),side,t);
    if(!next){
      toast('起点须早于终点，片段至少 0.1 秒且不能超过全曲');
      const [a,b]=bounds();
      $('filmIn').value=time(a);$('filmOut').value=time(b);
      return;
    }
    pause();item.custom=next;range.value='clip';
    item.t=next[side];rebuild();
  }
  for(const [i,key] of ['In','Out'].entries()){
    const field=$('film'+key);
    $('filmSet'+key).onclick=()=>mark(i,playback?position():item.t);
    field.onchange=()=>mark(i,readMovieTime(field.value));
    field.onkeydown=e=>{
      if(e.key==='Enter')field.blur();
      if(e.key==='Escape'){e.stopPropagation();field.value=time(bounds()[i]);field.blur()}
    };
  }
  range.onchange=()=>{
    pause();
    if(range.value==='clip' && item.ab && item.custom[0]===0 && item.custom[1]===item.song.duration)
      item.custom=item.ab.slice();
    item.t=bounds()[0];rebuild();
  };
  for(const btn of layouts)btn.onclick=()=>{item.layout=btn.dataset.layout;rebuild()};
  view.querySelector('.film-form').oninput=e=>{
    const resume=playback&&e.target===source;
    if(resume)pause();
    rebuild();
    if(resume)play();
  };
  function expand(on){
    document.body.classList.toggle('film-expanded',on);
    $('filmExpand').innerHTML=icon(on?'shrink':'expand');
    $('filmExpand').title=on?'退出放大 (Esc)':'放大预览 (F)';
    $('filmExpand').setAttribute('aria-pressed',on);
  }
  $('filmExpand').onclick=()=>expand(!document.body.classList.contains('film-expanded'));
  function restore(draft){
    const {song,lyric,ab}=item;
    const opts=draft?.opts||defaults(song,lyric);
    $('filmName').value=opts.title;$('filmArtist').value=opts.artist;
    item.layout=opts.layout;
    $('filmTheme').value=opts.theme||'follow';
    $('filmSize').value=opts.size;$('filmFps').value=opts.fps;
    range.options[2].disabled=!ab;
    range.value=draft?.choice==='ab'&&!ab?'all':draft?.choice||'all';
    item.custom=draft?.custom||[0,song.duration];
    source.options[1].textContent=song.demo?'主旋律':'人声';
    for(const opt of source.options)opt.disabled=opt.value!=='original'&&!song.voice;
    source.value=opts.source;
    $('filmLyrics').checked=!!lyric.lines.length&&opts.lyrics;
    $('filmLyrics').disabled=!lyric.lines.length;
    $('filmCover').checked=!!song.cover&&opts.cover;$('filmCover').disabled=!song.cover;
    $('filmSpec').checked=opts.spectrum;$('filmConfidence').checked=opts.confidence;
    item.t=clamp(draft?.at??s.t,...bounds());
    rebuild();
  }
  $('filmReset').onclick=()=>{pause();restore()};
  $('filmStart').onclick=()=>{
    if(!item||s.track!==item.song)return;
    pause();
    exportMovie(item.song,item.lyric,settings());
  };
  async function load(){
    if(view.hidden)return;
    pause();remember();
    const song=s.track;
    const ab=s.a!=null && s.b>s.a?[s.a,s.b]:null;
    const current=item={song,ab,cache:{},art:null,lyric:lyrics.snapshot()};
    $('filmSong').textContent=song.name;$('filmSong').title=song.name;
    $('filmEnd').textContent=time(song.duration);
    seek.max=song.duration;
    $('pitchView').setAttribute('aria-pressed',false);
    $('statsView').setAttribute('aria-pressed',false);
    if($('reviewView')) $('reviewView').setAttribute('aria-pressed',false);
    restore(drafts.get(song));
    current.art=await artwork(song);
    if(item===current && current.art)rebuild();
    const started=performance.now();
    while(item===current&&(!song.keys||!song.tempoReady)&&performance.now()-started<10000)
      await new Promise(resolve=>setTimeout(resolve,80));
    if(item===current)rebuild();
  }
  function open(){
    if(item || s.live || !s.track || document.body.classList.contains('singing')){
      if(!item)toast('请先结束录音并载入歌曲');
      return;
    }
    hideMenus();pauseReference();
    if(!volume.dataset.ready){
      volume.value=$('volume').value;
      volume.dataset.ready='true';
    }
    level();
    document.body.classList.add('filming');
    view.hidden=false;
    $('filmJobSlot').append($('renderJob'));
    $('videoView').setAttribute('aria-pressed',true);
    load();
  }
  function close(){
    if(!item)return;
    pause();remember();item=null;
    expand(false);
    document.body.classList.remove('filming');
    view.hidden=true;
    document.body.append($('renderJob'));
    const isPitch=!document.querySelector('.editor').hidden;
    const isStats=!$('insights').hidden;
    const isReview=$('review')?!$('review').hidden:false;
    $('pitchView').setAttribute('aria-pressed',isPitch);
    $('statsView').setAttribute('aria-pressed',isStats);
    if($('reviewView')) $('reviewView').setAttribute('aria-pressed',isReview);
    $('videoView').setAttribute('aria-pressed',false);
  }
  function keydown(e){
    const key=e.key.toLowerCase();
    if(key==='escape'){
      if(document.body.classList.contains('film-expanded'))expand(false);
      else close();
      return;
    }
    if(e.target.matches('input:not([type]),input[type=text]')||e.repeat||e.isComposing)return;
    if(key===' '&&e.target.matches('select,input[type=checkbox]'))return;
    if(key===' '){e.preventDefault();$('filmPlay').click()}
    if(key==='f')$('filmExpand').click();
    if(key==='m')$('filmMute').click();
    if(key==='i')$('filmSetIn').click();
    if(key==='o')$('filmSetOut').click();
    if((key==='arrowleft'||key==='arrowright')&&e.target!==volume&&!e.target.matches('select')){
      e.preventDefault();go(item.t+(key==='arrowright'?1:-1)*(e.shiftKey?.1:5));
    }
  }
  $('videoView').onclick=$('videoOptions').onclick=open;
  $('videoClose').onclick=close;
  window.addEventListener('pagehide',pause);
  // A sidecar file can finish loading after the audio has opened in this view.
  function lyricsChanged(song){
    if(!item||item.song!==song)return;
    const next=lyrics.snapshot();
    if(!item.lyric.lines.length || !next.lines.length)$('filmLyrics').checked=next.visible;
    $('filmLyrics').disabled=!next.lines.length;
    item.lyric=next;
    rebuild();
  }
  return {load,close,keydown,lyricsChanged,get visible(){return !view.hidden},refresh:rebuild};
}
if(typeof module!=='undefined')module.exports={readMovieTime,movieRange};
