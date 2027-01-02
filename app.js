(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  if(window.phonalyzeCaption){
    const send=action=>window.ipc.postMessage('caption:'+action);
    const bar=document.createElement('div');
    bar.id='desktopCaption';
    bar.innerHTML='<span>Phonalyze　·　音高工作台</span>';
    document.body.prepend(bar);
    const grip=bar.firstChild;
    grip.onmousedown=e=>{if(e.button===0)send(e.detail===2?'max':'move')};
    for(const [key,label,path] of [['min','最小化','M1 6.5H11'],['max','最大化或还原','M1.5 1.5H10.5V10.5H1.5Z'],['close','关闭','M1 1L11 11M11 1L1 11']]){
      const button=document.createElement('button');
      button.title=label;button.setAttribute('aria-label',label);
      button.innerHTML='<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"><path d="'+path+'"/></svg>';
      button.onclick=()=>send(key);bar.append(button);
    }
    for(const edge of ['n','s','e','w','ne','nw','se','sw']){
      const el=document.createElement('div');
      el.className='captionEdge';
      el.style.cursor=edge+'-resize';
      el.style.width=edge.length===2?'8px':/[ew]/.test(edge)?'4px':'100%';
      el.style.height=edge.length===2?'8px':/[ns]/.test(edge)?'4px':'100%';
      el.style[edge.includes('s')?'bottom':'top']='0';
      el.style[edge.includes('e')?'right':'left']='0';
      el.onmousedown=e=>{if(e.button===0)send(edge)};
      document.body.append(el);
    }
  }
  const {time, note, filteredMidi, at, clamp, prepare} = Music;
  if(window.phonalyzeDesktop) $('version').textContent='v'+window.phonalyzeDesktop.version;
  const audio = $('media');
  const art = $('art').innerHTML;
  const cover=art.replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ');
  document.querySelector('.summary').style.setProperty('--scape','url("data:image/svg+xml,'+encodeURIComponent(cover)+'")');
  const plot = $('plot'), wave = $('waveform'), dialog = $('dialog');
  let context, toastTimeout, raf, currentUrl, wantsPlay=false;
  const defaults = {tuning:440,notation:'sharp',showConfidence:false,smoothing:1,labels:true,energy:false,cutoff:0,minConfidence:0,remember:true,uiScale:'auto',fontSize:'normal',tolerance:50,ignoreOctave:false,autoKeyShift:false,ktvPreset:false,ktvPrev:null,hideLyricCredits:true,sheetFormat:'note',lyricSource:'both',biliLimit:20,autoGenderSplit:false,duetDir:'',duetFidelity:0.2};
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem('phonalyze-prefs')); } catch { /* private browsing */ }
  const s = {
    t:0, track:null, live:false, camera:null, zoom:45, spectrum:true, curve:true, blocks:true,
    loop:false, a:null, b:null, overview:false, prefs:{...defaults,...prefs}
  };
  function computeAutoScale() {
    const aw=window.screen?.availWidth||window.innerWidth;
    const ah=window.screen?.availHeight||window.innerHeight;
    if(aw>=1380 && ah>=780) return 1;
    return clamp(Math.round(Math.min(aw/1380,ah/780)*20)/20,0.75,1);
  }
  function applyDisplayPrefs() {
    document.documentElement.dataset.fontSize=['compact','normal','large','xlarge'].includes(s.prefs.fontSize)?s.prefs.fontSize:'normal';
    const raw=s.prefs.uiScale??'auto';
    const factor=raw==='auto'?computeAutoScale():clamp(Number(raw)||1,0.75,1.25);
    if(window.ipc) window.ipc.postMessage('zoom:'+factor.toFixed(2));
  }
  applyDisplayPrefs();
  let gender;
  const lyrics=createLyrics({seek,getTime:()=>s.t,toast,download,getPrefs:()=>s.prefs,onChange:song=>{gender?.lyricsChanged(song);videoWorkspace.lyricsChanged(song);if(!$('review').hidden||review.isFloatOpen?.())review.refresh()}});
  const studio=createStudio({s,toast,showDialog,useTrack,analysisChanged,demo,analyze,lyrics,audio,volume:()=>+$('volume').value/100,
    onStemChange:stem=>gender?.onStemChanged(stem),
    onMdxReady:song=>{if(s.prefs.autoGenderSplit)gender?.startSplit(song,true)}});
  const insights=createInsights({seek,showPitch});
  const editor=document.querySelector('.editor');
  const practice=createPractice({s,audio,studio,showDialog,toast,seek,play,render,showPitch,soundContext,download,
    onChange:()=>{if(!$('review').hidden||review.isFloatOpen?.())review.refresh()},
    onReview:()=>{videoWorkspace.close();setView('review')}});
  const review=createReview({s,lyrics,practice,audio,seek,selectAB,resetAB,play,showPitch,setSpeed,download,toast});
  gender=createGenderController({s,studio,lyrics,toast,showDialog,hideMenus,seek,
    onVoicePartChange:part=>applyVoicePart(part),
    onDuetUpdated:track=>{videoWorkspace.duetChanged?.(track);if(!$('review').hidden||review.isFloatOpen?.())review.refresh();render()}});
  const onlineFetch=createOnlineFetch({s,studio,practice,showDialog,toast,dialog});
  if($('onlineImport')) $('onlineImport').onclick=()=>onlineFetch.open();
  const metronome=createMetronome(audio,soundContext,toast);
  const videoExport=createVideoExporter({s,lyrics,toast,hideMenus,soundContext,useTrack,studio,pauseReference(){
    wantsPlay=false;audio.pause();metronome.stopFree();
  }});
  const videoWorkspace=videoExport.workspace;
  $('scopeMode').onclick=()=>{
    s.detailSpectrum=!s.detailSpectrum;
    render();
  };
  const editions=createEditions(s,lyrics,seek);
  setupAppearance();
  window.addEventListener('appearancechange',()=>{
    render();
    if(!$('review').hidden || review.isFloatOpen?.()) review.refresh();
    videoWorkspace.refresh();
  });
  function setView(next) {
    if (s.live) return;
    const target=typeof next==='boolean'?(next?'stats':'pitch'):next;
    const isPitch=target==='pitch', isStats=target==='stats', isReview=target==='review';
    hideMenus();
    editor.hidden=!isPitch;
    $('insights').hidden=!isStats;
    $('review').hidden=!isReview;
    $('pitchView').setAttribute('aria-pressed',isPitch);
    $('statsView').setAttribute('aria-pressed',isStats);
    if($('reviewView')) $('reviewView').setAttribute('aria-pressed',isReview);
    document.querySelector('[data-save=png]').hidden=!isPitch;
    if(isStats) insights.load(s.track,s.prefs);
    if(isReview) review.refresh();
    render();
  }
  function showPitch(){ setView('pitch') }
  $('pitchView').onclick=()=>{videoWorkspace.close();showPitch()};
  $('statsView').onclick=()=>{videoWorkspace.close();setView('stats')};
  if($('reviewView')) $('reviewView').onclick=()=>{videoWorkspace.close();setView('review')};

  function toast(message, delay=2600) {
    clearTimeout(toastTimeout);
    $('toast').textContent = message;
    $('toast').hidden = false;
    toastTimeout = setTimeout(() => $('toast').hidden=true,delay);
  }
  function slider(id,value) {
    const input = $(id);
    input.value = value;
    input.style.setProperty('--percent',input.value+'%');
    input.setAttribute('aria-valuetext', id !== 'zoom' ? input.value+'%' : '缩放 '+input.value+'%');
  }
  function showDialog(title,content) {
    dialog.querySelector('h2').textContent = title;
    const body=dialog.querySelector('.dialog-body');
    body.innerHTML = content;
    drawIcons(body);
    if (!dialog.open) dialog.showModal();
  }
  $('close').onclick = () => dialog.close();
  dialog.addEventListener('click', e => {
    if (e.target!==dialog) return;
    const rect=dialog.getBoundingClientRect();
    if(e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom) dialog.close();
  });
  function message(title,body) {
    showDialog(title,'<p></p><div class="dialog-buttons"><button class="btn primary" id="ok">知道了</button></div>');
    dialog.querySelector('p').textContent=body;
    $('ok').onclick=()=>dialog.close();
  }
  function hideMenus() {
    for (const id of ['exports','rates','metroPanel']) $(id).hidden = true;
    for (const id of ['export','speed','metro']) $(id).setAttribute('aria-expanded','false');
    gender?.closeMenu();
  }
  for (const [id,menu] of [['export','exports'],['speed','rates'],['metro','metroPanel']]) {
    $(id).onclick=()=>{
      const show=$(menu).hidden;
      hideMenus();
      $(menu).hidden = !show;
      $(id).setAttribute('aria-expanded',show);
    };
  }
  document.addEventListener('pointerdown', e => {if (!e.target.closest('.popover-host')) hideMenus()});
  document.addEventListener('focusin',e=>{if(!e.target.closest('.popover-host')) hideMenus()});

  function describe() {
    const track=s.track;
    $('movie').hidden=!track.video;
    audio.title=track.name;
    Theme.setCover(track.cover || (track.demo?'data:image/svg+xml,'+encodeURIComponent(cover):null));
    $('art').hidden=!!track.video;
    $('song').textContent=track.name;
    $('song').title=track.name;
    $('tag').hidden=!track.demo && !track.builtin && !s.live;
    $('tag').textContent=s.live?'录音中':'示例音频';
    const hue=track.demo||s.live?0:Array.from(track.name).reduce((h,c)=>(h*31+c.codePointAt(0))%360,0);
    $('art').classList.toggle('other',s.live);
    $('art').innerHTML=s.live?icon('mic'):art;
    const summary=document.querySelector('.summary');
    summary.style.setProperty('--shift',(track.cover?0:hue)+'deg');
    if(track.cover){
      const img=new Image();
      img.alt='';img.src=track.cover;
      img.style.cssText='width:100%;display:block';
      $('art').replaceChildren(img);
      summary.style.setProperty('--scape','url("'+track.cover+'")');
    }else summary.style.setProperty('--scape','url("data:image/svg+xml,'+encodeURIComponent(cover)+'")');
    let mdxLabel='AI 人声';
    if(track.mdxBackend?.startsWith('Core ML')) mdxLabel+=' · Core ML';
    else if(track.mdxBackend?.startsWith('DirectML')) mdxLabel+=' · GPU';
    else if(track.mdxBackend?.startsWith('CPU')) mdxLabel+=' · CPU';
    const fields=s.live?['麦克风输入','最长 5 分钟']:[track.format,time(track.duration,false),track.voice&&!track.demo?(track.mode==='mdx'?mdxLabel:'快速人声'):track.channels>1?'立体声':'单声道'];
    const parts=[];
    if(track.elapsed!=null) parts.push('Rust 本地分析耗时 '+(track.elapsed/1000).toFixed(2)+' 秒');
    if(track.mode==='mdx' && track.mdxBackend) parts.push(track.mdxBackend);
    $('meta').title=parts.join(' · ');
    $('meta').replaceChildren();
    fields.forEach((field,i)=>{
      if (i) $('meta').append(document.createElement('i'));
      $('meta').append(document.createTextNode(field));
    });
    $('end').textContent=time(track.duration);
    $('seek').setAttribute('aria-valuemax', track.duration);
    document.querySelector('[data-save=wav]').hidden=!!track.original && !track.video;
    pitchSummary();
  }
  function pitchSummary() {
    const {track,prefs}=s;
    $('minConfidence').title=track.retained==null ? '拖动实时过滤音高' :
      '按音符块平均置信度和低音过滤，保留 '+(100*track.retained).toFixed(1)+'% 的有音高帧';
    $('settings').classList.toggle('filtered',!!prefs.cutoff);
    $('settings').title=prefs.cutoff?'分析设置 · 最低 '+prefs.cutoff+' Hz':'分析设置';
    document.querySelector('[data-save=mid]').disabled=!track.notes.length;
    $('noPitch').hidden = s.live || isFinite(track.low);
    $('noPitch').textContent = track.analyzing?'正在后台分析，原片可播放':s.prefs.cutoff || s.prefs.minConfidence ? '未检测到稳定音高，请降低最低置信度或低音过滤门限' :
      '未检测到稳定音高，试试清晰的独唱或单音乐器';
    $('tip').hidden=true;
    updateRange();
  }
  function videoSize(large) {
    $('movie').classList.toggle('large',large);
    $('videoSize').innerHTML=icon(large?'shrink':'expand');
    $('videoSize').title=large?'收起视频':'展开视频';
  }
  $('videoSize').onclick=()=>videoSize(!$('movie').classList.contains('large'));
  audio.onloadedmetadata=()=>{
    if(!s.live && s.track?.original && s.track.format!=='MP3' && audio.videoWidth>0) {
      s.track.video=true;
      describe();
    }
  };
  function updateRange() {
    const {low,high}=s.track;
    $('compass').innerHTML=!isFinite(low)?'—':low===high?note(low,s.prefs):
      note(low,s.prefs)+'<i>–</i>'+note(high,s.prefs);
  }
  const confidenceText=f=>Music.percent(f.block?.confidence ?? f.confidence)+'%';
  function updatePitch(f) {
    $('confidence').textContent=f?.hz ? confidenceText(f) : '当前音高';
    $('confidence').classList.toggle('rejected',!!f?.hz && !f.value);
    const n=f?.value||0, cents=Math.round((n-Math.round(n))*100);
    $('note').textContent=note(n,s.prefs);
    $('hz').textContent=n?f.hz.toFixed(1):'—';
    $('midi').textContent=n?Math.round(n):'—';
    $('cent').textContent=n?(cents>0?'+':'')+cents:'—';
    editions.meter(n,cents);
    $('gauge').firstElementChild.hidden=!n;
  }
  function render() {
    if (!s.track) return;
    editions.frame();
    practice.tick();
    if(editor.hidden) {
      updatePitch(at(s.track,s.t));
      if(!$('insights').hidden) insights.tick(s.t);
    } else if(plot.clientWidth) updatePitch(Roll.draw(plot,s));
    if(!$('review').hidden || review.isFloatOpen?.()) review.tick();
    if (!s.live) {
      lyrics.tick(s.t);
      Roll.waveform(wave,s,editor.hidden);
      editions.draw();
      metronome.indicate(s.t);
      $('now').textContent=time(s.t);
      $('seek').setAttribute('aria-valuenow',s.t.toFixed(2));
      $('seek').setAttribute('aria-valuetext',time(s.t));
    }
  }
  new ResizeObserver(render).observe(plot);
  new ResizeObserver(render).observe(wave);

  function applyVoicePart(part) {
    const track=s.track;
    if(!track||s.live)return;
    const targetFrames=part==='male'&&track.duet?.maleFrames?.length?track.duet.maleFrames
      :part==='female'&&track.duet?.femaleFrames?.length?track.duet.femaleFrames
      :(track.baseFrames||track.frames);
    if(track.frames!==targetFrames){
      track.frames=targetFrames;
      prepareSong(track);
      const specAudio=part==='male'&&track.duet?.maleOut?track.duet.maleOut
        :part==='female'&&track.duet?.femaleOut?track.duet.femaleOut
        :(track.voice&&!track.demo?track.voice:track.samples);
      track.spec=createSpectrogram(specAudio,track.sampleRate);
      s.camera=null;
      practice.refresh();
      pitchSummary();
      if(!$('insights').hidden) insights.load(track,s.prefs);
      if(!$('review').hidden||review.isFloatOpen?.()) review.refresh();
      render();
    } else if(!$('review').hidden||review.isFloatOpen?.()) {
      review.refresh();
    }
  }
  function useTrack(track,pos=0) {
    studio.storePosition();
    wantsPlay=false;
    audio.pause();
    track.baseFrames=track.baseFrames||track.frames;
    track.frames=track.baseFrames;
    studio.monitor.load(track);
    videoSize(false);
    prepareSong(track);
    track.spec=createSpectrogram(track.voice&&!track.demo?track.voice:track.samples,track.sampleRate);
    s.track=track;
    s.t=pos; s.camera=null;
    resetAB();
    s.loop=audio.loop=false;
    $('loop').setAttribute('aria-pressed',false);
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl=URL.createObjectURL(track.original||Music.wave(track.samples,track.sampleRate));
    audio.src=currentUrl;
    audio.currentTime=pos;
    audio.playbackRate=audio.defaultPlaybackRate;
    lyrics.load(track);
    gender.load(track);
    practice.load(track);
    metronome.load(track);
    overview(false);
    showPitch();
    describe();
    videoWorkspace.load();
    render();
  }
  function analysisChanged(track){
    track.baseFrames=track.frames;
    prepareSong(track);
    track.spec=createSpectrogram(track.voice||track.samples,track.sampleRate);
    studio.monitor.load(track);
    gender.load(track);
    s.camera=null;
    describe();
    if(!$('insights').hidden)insights.load(track,s.prefs);
    if(!$('review').hidden||review.isFloatOpen?.())review.refresh();
    videoWorkspace.analysisChanged(track);
    render();
  }
  async function demo() {
    if(window.phonalyzeDesktop?.localDemo){
      const previous=s.track;
      try{
        const song=await studio.loadExample();
        if(s.track===previous && !s.live)useTrack(song,song.duration>69?68:0);
        return;
      }catch{
        if(s.track!==previous || s.live)return;
        toast('内置歌曲加载失败，已切换到练习曲');
      }
    }
    useTrack({...createDemo(),name:'暮色回声',demo:true,format:'WAV',channels:1},12.2);
  }
  function seek(to) {
    if(s.live) return;
    practice.finish();
    const t=clamp(to,0,s.track.duration);
    if (s.b!==null && (t<s.a || t>s.b)) resetAB();
    s.t=t;
    audio.currentTime=t;
    render();
  }
  function syncPosition() {
    if (s.b!==null && audio.currentTime>=s.b && !audio.paused) audio.currentTime=s.a;
    s.t=Math.min(audio.currentTime,s.track.duration);
  }
  function tick() {
    if (audio.paused || s.live) return;
    syncPosition();
    render();
    raf=requestAnimationFrame(tick);
  }
  function playing(on) {
    cancelAnimationFrame(raf);
    document.body.classList.toggle('playing',on);
    $('play').innerHTML=icon(on?'pause':'play');
    $('play').title=(on?'暂停':'播放')+' (空格)';
    if (on) {
      $('tip').hidden=true;
      tick();
    }
  }
  audio.onplay=()=>playing(true);
  // A hidden tab may suspend animation frames while media keeps playing.
  audio.ontimeupdate=()=>{
    if(!s.live && !audio.paused && s.b!=null && audio.currentTime>=s.b) syncPosition();
  };
  audio.onpause=()=>{
    playing(false);
    if(!audio.error) wantsPlay=false;
    if(!s.live && audio.readyState>=1 && !audio.seeking) {
      syncPosition(); render();
    }
  };
  audio.onended=()=>{
    if (s.b!=null || s.loop) {
      seek(s.a??0); play();
    } else {
      s.t=s.track.duration;
      render();
    }
  };
  audio.onerror=()=>{
    if(s.track?.original && !s.live) {
      const retry=wantsPlay;
      const track=s.track;
      Object.assign(track,{original:null,video:false,channels:1,format:'WAV'});
      URL.revokeObjectURL(currentUrl);
      currentUrl=URL.createObjectURL(Music.wave(track.samples,track.sampleRate));
      audio.src=currentUrl;
      audio.currentTime=s.t;
      videoSize(false);
      describe();
      toast('当前格式无法直接播放，已转为单声道 WAV');
      if (retry) play();
    }
  };
  async function play() {
    if (s.live) return;
    if(s.t>=s.track.duration-.005 || s.b!==null && s.t>=s.b) seek(s.b!==null?s.a:0);
    practice.beforePlay();
    wantsPlay=true;
    const url=currentUrl;
    try { await audio.play() }
    catch(e) {
      if (url!==currentUrl || e.name==='AbortError' || (audio.error && s.track.original)) return;
      wantsPlay=false;
      toast('无法播放该音频，请换一种格式重试');
    }
  }
  const toggle=()=>audio.paused?play():audio.pause();
  $('play').onclick=toggle;
  $('back').onclick=()=>seek(s.t-5);
  $('forward').onclick=()=>seek(s.t+5);
  function resetAB() {
    s.a=s.b=null;
    $('ab').title='设置 A–B 循环起点';
    $('ab').classList.remove('waiting');
    $('ab').setAttribute('aria-pressed','false');
    $('loopHint').hidden=true;
  }
  function selectAB(a,b) {
    if(Math.abs(a-b)+1e-9<.1) { toast('循环区间至少需要 0.1 秒'); return false; }
    s.a=Math.min(a,b); s.b=Math.max(a,b);
    audio.loop=s.loop=false;
    $('loop').setAttribute('aria-pressed',false);
    $('ab').classList.remove('waiting');
    $('ab').setAttribute('aria-pressed',true);
    $('ab').title='取消 A–B 循环';
    $('loopHint').hidden=false;
    $('loopHint').textContent='A  '+time(s.a)+'  —  B  '+time(s.b);
    seek(s.a);
    return true;
  }
  $('loop').onclick=()=>{
    resetAB();
    audio.loop=s.loop=!s.loop;
    $('loop').setAttribute('aria-pressed',s.loop);
    render();
  };
  $('ab').onclick=()=>{
    if (s.a==null) {
      s.a=s.t; s.loop=audio.loop=false;
      $('loop').setAttribute('aria-pressed',false);
      $('ab').classList.add('waiting');
      $('ab').title='设置 A–B 循环终点';
      $('loopHint').hidden=false;
      $('loopHint').textContent='A  '+time(s.a)+'  ·  再次点击 A–B 设置终点';
    } else if (s.b==null) selectAB(s.a,s.t);
    else resetAB();
    render();
  };
  function setVolume(v) {
    slider('volume',v);
    editions.syncVolume();
    studio.monitor.level();
    metronome.reset();
    $('mute').innerHTML=icon(v===0?'muted':'volume');
    $('mute').title=(v===0?'取消静音':'静音')+' (M)';
  }
  let restoreVol=75;
  $('volume').oninput=e=>setVolume(+e.target.value);
  $('mute').onclick=()=>{
    if (+$('volume').value) {restoreVol=+$('volume').value;setVolume(0)}
    else setVolume(restoreVol);
  };
  for(const rate of [.5,.75,1,1.25,1.5,2]) {
    const b=document.createElement('button');
    const label=rate.toFixed(rate%0.5===0?1:2)+'×';
    b.innerHTML=label+icon('tick');
    b.value=rate;
    b.onclick=()=>{
      audio.playbackRate=audio.defaultPlaybackRate=rate;
      audio.preservesPitch=true;
      $('speed').firstElementChild.textContent=label;
      for(const opt of $('rates').children) {
        opt.setAttribute('aria-pressed',opt===b);
        opt.firstElementChild.style.visibility=opt===b?'visible':'hidden';
      }
      hideMenus();
    };
    $('rates').append(b);
  }
  function setSpeed(rate) {
    const match=Array.from($('rates').children).find(opt=>Math.abs(Number(opt.value)-rate)<.01);
    if(match) { match.click(); return; }
    audio.playbackRate=audio.defaultPlaybackRate=rate;
    audio.preservesPitch=true;
    $('speed').firstElementChild.textContent=rate.toFixed(2).replace(/0$/,'')+'×';
  }
  $('rates').children[2].click();

  for(const id of ['curve','blocks','spectrum']) $(id).onclick=()=>{
    s[id]=!s[id];
    $(id).setAttribute(id==='spectrum'?'aria-checked':'aria-pressed',s[id]);
    render();
  };
  function overview(on) {
    s.overview=on;
    $('overview').setAttribute('aria-pressed',on);
    $('zoom').disabled=on;
    $('out').disabled=on||s.zoom===0;
    $('in').disabled=!on&&s.zoom===100;
  }
  $('overview').onclick=()=>{
    overview(!s.overview);
    render();
  };
  function zoom(z) {
    s.zoom=clamp(Math.round(z),0,100);
    overview(false);
    slider('zoom',s.zoom);
    $('tip').hidden=true;
    render();
  }
  $('in').onclick=()=>zoom(s.overview?s.zoom:s.zoom+10);
  $('out').onclick=()=>zoom(s.zoom-10);
  $('zoom').oninput=e=>zoom(+e.target.value);
  $('expand').onclick=()=>{
    showPitch();
    const focus=document.body.classList.toggle('focus');
    $('expand').innerHTML=icon(focus?'shrink':'expand');
    $('expand').title=focus?'退出专注模式 (Esc)':'专注模式 (F)';
    $('tip').hidden=true;
  };

  function soundContext() {
    context ||= new AudioContext();
    if (context.state==='suspended') context.resume();
    return context;
  }
  function preview(n) {
    const ctx=soundContext(), osc=ctx.createOscillator(), gain=ctx.createGain();
    const start=ctx.currentTime;
    osc.frequency.value=s.prefs.tuning*2**((n-69)/12);
    gain.gain.setValueAtTime(0,start);
    gain.gain.linearRampToValueAtTime(.23*+$('volume').value/100,start+.012);
    gain.gain.exponentialRampToValueAtTime(.0001,start+.85);
    osc.connect(gain).connect(ctx.destination);
    osc.start(); osc.stop(start+.86);
  }
  // Overlay only the struck key. The media clock and detected note stay intact.
  function pressKey(e,n){
    const g=s.camera,sharp=Roll.black(n),upper=Roll.black(n+1),lower=Roll.black(n-1);
    const top=sharp?g.y(n)-g.row*.48:Math.round(g.y(n)-g.row*(upper?1:.5));
    const bottom=sharp?top+g.row*.96:Math.round(g.y(n)+g.row*(lower?1:.5))-1;
    const y=Math.max(g.ruler,top),height=Math.max(1,Math.min(g.bottom,bottom)-y);
    const cap=v=>clamp(v-y,0,height)+'px';
    const a=upper?cap(g.y(n)-g.row*.52):'0px',b=lower?cap(g.y(n)+g.row*.52):height+'px';
    const flash=document.createElement('span'),paint=Theme.current;
    flash.className=sharp?'key-strike sharp':'key-strike';
    flash.style.setProperty('--strike',paint.style==='titanium'?paint.hot:paint.light?paint.notes[n%12]:paint.signal);
    const started=performance.now();
    flash.setAttribute('aria-hidden','true');
    Object.assign(flash.style,{top:y+'px',height:height+'px',width:g.keyboard*(sharp ? .64 : 1)+'px',
      clipPath:sharp?'none':'polygon(64% 0,100% 0,100% 100%,64% 100%,64% '+b+',0 '+b+',0 '+a+',64% '+a+')'});
    plot.after(flash);
    const release=event=>{
      if(event.pointerId!==e.pointerId)return;
      plot.removeEventListener('lostpointercapture',release);
      // Even a quick tap should reach the bottom of the key travel.
      setTimeout(()=>{
        flash.classList.add('released');
        setTimeout(()=>flash.remove(),225);
      },Math.max(0,80-(performance.now()-started)));
    };
    plot.addEventListener('lostpointercapture',release);
    plot.setPointerCapture(e.pointerId);
  }
  let drag;
  function point(e) {
    const g=s.camera,r=plot.getBoundingClientRect();
    const x=e.clientX-r.left,y=e.clientY-r.top;
    let key=Math.round(g.hi+.5-(y-g.ruler)/g.row);
    if (Roll.black(key)&&x>g.keyboard*.64) key+=y<g.y(key)?1:-1;
    const t=clamp(g.start+(x-g.left)/g.px,0,s.track.duration);
    return {x,y,t,key,keys:x<g.left && y>=g.ruler && y<g.bottom};
  }
  function begin(e,waveform) {
    if(e.button!==0 || s.live || drag) return;
    const p=waveform?{x:0,t:0,y:0}:point(e);
    if (!waveform && p.keys) {pressKey(e,p.key);preview(p.key);return}
    if (!waveform && p.x<s.camera.left) return;
    e.preventDefault();
    $('tip').hidden=true;
    drag={waveform, playing:!audio.paused, x:p.x, t:p.t, start:s.t, px:s.camera?.px,
          range:!waveform && e.shiftKey, ruler:!waveform && (s.overview||p.y<s.camera.ruler), moved:false};
    audio.pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (waveform) move(e);
  }
  function move(e) {
    if (!drag) return;
    if (drag.waveform) {
      const r=wave.getBoundingClientRect();
      seek((e.clientX-r.left)/r.width*s.track.duration);
    } else {
      const p=point(e), dx=p.x-drag.x;
      if (!drag.moved && Math.abs(dx)<3) return;
      drag.moved=true;
      if (drag.range) {
        s.a=Math.min(drag.t,p.t); s.b=Math.max(drag.t,p.t);
        render();
      } else seek(drag.ruler?drag.t+dx/drag.px:drag.start-dx/drag.px);
    }
  }
  function finish() {
    if (!drag) return;
    const d=drag;
    drag=null;
    if (!d.waveform) {
      if (!d.moved) seek(d.t);
      else if (d.range && !selectAB(s.a,s.b)) { resetAB(); render(); }
    }
    if (d.playing) play();
  }
  for (const el of [plot,wave]) {
    el.addEventListener('pointerdown',e=>begin(e,el===wave));
    el.addEventListener('pointermove',move);
    el.addEventListener('lostpointercapture',finish);
  }
  plot.onpointermove=e=>{
    const tip=$('tip');
    tip.hidden=true;
    if (s.live || e.pointerType==='touch' || drag) return;
    const p=point(e);
    plot.style.cursor=p.keys?'pointer':p.y<s.camera.ruler?'ew-resize':'crosshair';
    if(!audio.paused || (p.x<s.camera.left && !p.keys)) return;
    const f=at(s.track,p.t);
    const n=p.keys?p.key:f?.value;
    const hz=p.keys?s.prefs.tuning*2**((n-69)/12):f?.hz;
    const cents=Math.round((n-Math.round(n))*100);
    const detail='<b>'+note(n,s.prefs)+'</b> · '+(hz||0).toFixed(1)+' Hz';
    tip.innerHTML=p.keys?detail:time(p.t)+(n?' · '+detail+' · '+(cents>0?'+':'')+cents+' ct':' · 无音高');
    if(!p.keys && f?.hz) tip.innerHTML+=' · 帧 '+Music.percent(f.confidence)+'%'+(!f.block?'':' · 音符 '+confidenceText(f))+(n?'':'（已过滤）');
    if(!p.keys && s.prefs.energy && f) {
      const db=s.track.levels[Math.round(f.time/s.track.hop)];
      tip.innerHTML+=' · '+(db<=-120?'−∞':db.toFixed(1))+' dBFS';
    }
    if(!p.keys && s.take) {
      const voice=at(s.take,p.t-s.take.offset);
      if(voice?.value){
        const shift=s.take.shift||0;
        const diff=n?Math.round(Duet.signedErrorCents(voice.value,n+shift,s.prefs.ignoreOctave)):null;
        tip.innerHTML+='<br><span class="take-tip">演唱 '+note(voice.value,s.prefs)+' · '+voice.hz.toFixed(1)+' Hz'+
          (diff==null?'':' · 相差 '+(diff>0?'+':'')+diff+' ct')+'</span>';
      }
    }
    tip.hidden=false;
    tip.style.left=clamp(p.keys?s.camera.left+6:p.x+12,5,s.camera.w-tip.offsetWidth-6)+'px';
    tip.style.top=(p.y>tip.offsetHeight+12?p.y-tip.offsetHeight-9:p.y+19)+'px';
  };
  plot.onpointerleave=()=>$('tip').hidden=true;
  let wheelZoom=0;
  plot.addEventListener('wheel',e=>{
    if(e.ctrlKey || e.metaKey || drag) return;
    e.preventDefault();
    if(Math.abs(e.deltaX)>Math.abs(e.deltaY)) {
      wheelZoom=0;
      seek(s.t+e.deltaX/s.camera.px);
    } else if(!s.overview || e.deltaY<0) {
      if(window.phonalyzeDesktop?.platform==='macos' && e.deltaMode===0 && Math.abs(e.deltaY)<40){
        wheelZoom+=e.deltaY;
        if(Math.abs(wheelZoom)<24) return;
        const steps=Math.trunc(wheelZoom/24);
        wheelZoom-=steps*24;
        zoom(s.overview?s.zoom:s.zoom-steps*4);
      } else {
        wheelZoom=0;
        zoom(s.overview?s.zoom:s.zoom-Math.sign(e.deltaY)*5);
      }
    }
  },{passive:false});
// The detector has no external state, so it can run in a Blob worker on
  // both localhost and file://, without fetching an external worker script.
  function analyze(samples,rate,signal,onProgress) {
    const script='('+initPitchEngine.toString()+')();'+
      'onmessage=({data})=>postMessage(PitchEngine.analyze(data.samples,data.rate,f=>postMessage(f)));';
    const url=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));
    return new Promise((resolve,reject)=>{
      let worker;
      try { worker=new Worker(url) } finally { URL.revokeObjectURL(url); }
      worker.onmessage=({data})=>{
        if (typeof data==='number') onProgress(data);
        else { worker.terminate(); resolve(data); }
      };
      worker.onerror=err=>{worker.terminate();reject(err)};
      signal.addEventListener('abort',()=>{worker.terminate();reject(signal.reason)},{once:true});
      worker.postMessage({samples,rate});
    });
  }
  async function loadTrack(read) {
    audio.pause();
    showDialog('正在分析音频','<p id="status">读取音频数据…</p><progress max="1"></progress><div class="dialog-buttons"><button id="cancelJob" class="btn">取消</button></div>');
    const ctl=new AbortController();
    const cancel=()=>ctl.abort();
    dialog.addEventListener('close',cancel,{once:true});
    $('cancelJob').onclick=()=>dialog.close();
    try {
      const data=await read();
      if (ctl.signal.aborted || !dialog.open) return;
      if (!data.samples.length) throw new Error('空文件');
      const results=await studio.run(data,window.phonalyzeDesktop?'dry':'web',ctl.signal,n=>{
        if(!dialog.open) return;
        $('status').textContent='检测主旋律音高  '+Math.round(n*100)+'%';
        dialog.querySelector('progress').value=n;
      });
      if (ctl.signal.aborted || !dialog.open) return;
      const duration=data.samples.length/data.sampleRate;
      useTrack({...data,...results,duration});
      dialog.close();
    } catch(e) {
      if (!ctl.signal.aborted) {
        console.error(e);
        message('无法分析音频','请确认文件含有可播放的音轨，或尝试转换成 WAV、MP3 等浏览器支持的格式。');
      }
    } finally {
      dialog.removeEventListener('close',cancel);
    }
  }
  $('import').onclick=()=>$('file').click();
  $('file').onchange=e=>{ studio.enqueue(e.target.files); e.target.value=''; };
  const drop=document.querySelector('.dropzone');
  window.addEventListener('dragover',e=>{
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!s.live && !document.querySelector('dialog[open]')) drop.hidden=false;
  });
  window.addEventListener('dragleave',e=>{ if(!e.relatedTarget) drop.hidden=true; });
  window.addEventListener('drop',e=>{
    e.preventDefault();
    drop.hidden=true;
    if(!document.querySelector('dialog[open]'))studio.enqueue(e.dataTransfer.files);
  });
  async function download(blob,ext,name=s.track.name) {
    if(window.phonalyzeDesktop){
      toast('正在保存…');
      const filename=name+'.'+ext;
      const chunkBytes=4*1024*1024;
      const id=crypto.getRandomValues(new Uint32Array(1))[0]||1;
      const send=async (cmd,n,body)=>{
        const res=await fetch('/engine/export/'+id+'/'+cmd+'/'+n,{method:'POST',headers:{'X-Phonalyze':'1'},body});
        const text=await res.text();
        if(!res.ok)throw Error(text);
        return text;
      };
      try {
        await send('begin',0,new TextEncoder().encode(filename));
        let seq=0;
        for(let off=0;off<blob.size;off+=chunkBytes){
          const part=await blob.slice(off,off+chunkBytes).arrayBuffer();
          await send('append',seq++,new Uint8Array(part));
        }
        const path=await send('finish',seq);
        toast('已保存至 '+path,5500);
      }catch(error){
        await send('cancel',0).catch(()=>{});
        toast('保存失败 · '+error.message,5500);
      }
      return;
    }
    const a=document.createElement('a');
    a.download=name+'.'+ext;
    const url=URL.createObjectURL(blob);
    a.href=url; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function fetchExportDir() {
    const res=await fetch('/engine/export/dir',{headers:{'X-Phonalyze':'1'}});
    if(!res.ok) throw Error(await res.text());
    return res.json();
  }
  async function pickExportDir() {
    const res=await fetch('/engine/export/pick',{method:'POST',headers:{'X-Phonalyze':'1'}});
    const text=await res.text();
    if(!res.ok) throw Error(text);
    const info=JSON.parse(text);
    if(!info.cancelled && info.effective) toast('导出目录已设为 '+info.effective,4500);
    return info;
  }
  async function resetExportDir() {
    const res=await fetch('/engine/export/dir',{method:'POST',headers:{'X-Phonalyze':'1','Content-Type':'application/json'},body:JSON.stringify({path:null})});
    const text=await res.text();
    if(!res.ok) throw Error(text);
    const info=JSON.parse(text);
    toast('已恢复默认导出目录',3500);
    return info;
  }
  async function openExportDir() {
    const res=await fetch('/engine/export/open',{method:'POST',headers:{'X-Phonalyze':'1'}});
    if(!res.ok) toast('无法打开导出目录 · '+await res.text(),4500);
  }
  if(window.phonalyzeDesktop && $('exportLocation')){
    $('exportLocation').hidden=false;
    $('exportLocation').onclick=()=>{
      hideMenus();
      pickExportDir().catch(err=>toast('选择导出目录失败 · '+err.message,4500));
    };
  }
  $('exports').onclick=async e=>{
    const ext=e.target.closest('button')?.dataset.save;
    if(!ext) return;
    hideMenus();
    if (ext==='mp4')return videoExport.quick();
    if (ext==='png') plot.toBlob(blob=>{if(blob) download(blob,'png')});
    if (ext==='csv') download(Music.csv(s.track,s.prefs),ext);
    if (ext==='mid') download(Music.midiFile(s.track),ext);
    if (ext==='wav') download(Music.wave(s.track.samples,s.track.sampleRate),ext);
    if (['vocal','backing','stems','male','female','practice-male','practice-female'].includes(ext)) {
      const track=s.track,button=e.target.closest('button');
      if(!track.voice || button.disabled)return;
      if(['male','female','practice-male','practice-female'].includes(ext)&&!track.duet?.maleOut)return;
      button.disabled=true;
      try {
        if(ext==='stems'){
          toast('正在打包两个 WAV 音轨…');
          const zip=await Music.stemZip(studio.monitor.wav('vocal'),studio.monitor.wav('backing'),track.demo);
          await download(zip,'分轨.zip',track.name);
        }else{
          const suffix={backing:'伴奏.wav',vocal:track.demo?'主旋律.wav':'人声.wav',male:'纯男声.wav',female:'纯女声.wav','practice-male':'练男声伴奏(伴奏+女声).wav','practice-female':'练女声伴奏(伴奏+男声).wav'}[ext];
          await download(studio.monitor.wav(ext),suffix);
        }
      } catch {toast('无法生成分轨文件，请检查可用内存或分别导出')}
      finally {button.disabled=false}
    }
  };
  function savePrefs() {
    try {localStorage.setItem('phonalyze-prefs',JSON.stringify(s.prefs))} catch { /* optional */ }
  }
  function prepareSong(track) {
    // Keep the full-song vertical scale stable while filtering.
    prepare(track,{...s.prefs,minConfidence:0});
    track.fullLow=track.low;
    track.fullHigh=track.high;
    if(s.prefs.minConfidence) Music.filterBlocks(track,s.prefs.minConfidence);
  }
  function filterControls() {
    slider('minConfidence',s.prefs.minConfidence);
    $('threshold').textContent=s.prefs.minConfidence+'%';
    $('showConfidence').setAttribute('aria-pressed',s.prefs.showConfidence);
    if($('ktvPreset')) $('ktvPreset').setAttribute('aria-pressed',!!s.prefs.ktvPreset);
  }
  function applyKtvPreset(on) {
    if(on) {
      const prev={cutoff:s.prefs.cutoff,minConfidence:s.prefs.minConfidence};
      s.prefs={...s.prefs,ktvPreset:true,ktvPrev:prev,cutoff:80,minConfidence:35};
      if(window.phonalyzeDesktop && studio.modelReady()) studio.choose('mdx');
      toast('已开启 KTV 预设：80 Hz 低音过滤 + 35% 置信度');
    } else {
      const prev=s.prefs.ktvPrev||{cutoff:0,minConfidence:0};
      s.prefs={...s.prefs,ktvPreset:false,ktvPrev:null,cutoff:prev.cutoff,minConfidence:prev.minConfidence};
      toast('已关闭 KTV 预设并恢复原参数');
    }
    savePrefs();
    filterControls();
    if(!s.track)return;
    prepareSong(s.track);
    practice.refresh();
    s.camera=null;
    if(!$('insights').hidden) insights.load(s.track,s.prefs);
    if(!$('review').hidden || review.isFloatOpen?.()) review.refresh();
    pitchSummary();
    render();
    videoWorkspace.refresh();
  }
  filterControls();
  if($('ktvPreset')) $('ktvPreset').onclick=()=>applyKtvPreset(!s.prefs.ktvPreset);
  $('showConfidence').onclick=()=>{
    s.prefs={...s.prefs,showConfidence:!s.prefs.showConfidence};
    filterControls();
    savePrefs();
    render();
  };
  $('minConfidence').oninput=()=>{
    const next=+$('minConfidence').value;
    s.prefs={...s.prefs,minConfidence:next,ktvPreset:s.prefs.ktvPreset&&s.prefs.cutoff>=80&&next>0};
    filterControls();
    if(!s.track)return;
    Music.filterBlocks(s.track,s.prefs.minConfidence);
    practice.refresh();
    pitchSummary();
    render();
  };
  $('minConfidence').onchange=savePrefs;
  const mdxDeviceKey='phonalyze-mdx-device';
  const isWinDesktop=window.phonalyzeDesktop?.platform==='windows';
  const isMacDesktop=window.phonalyzeDesktop?.platform==='macos';
  let mdxDevicePref=-2;
  function configureMdx(pref){
    mdxDevicePref=pref;
    fetch('/engine/mdx/config',{method:'POST',headers:{'X-Phonalyze':'1','Content-Type':'application/json'},body:JSON.stringify({pref})}).catch(()=>toast('无法设置 AI 加速设备'));
  }
  if(isWinDesktop || isMacDesktop){
    try{
      const saved=parseInt(localStorage.getItem(mdxDeviceKey),10);
      if(Number.isFinite(saved)&&saved>=-2&&(!isMacDesktop||saved<=1)) mdxDevicePref=saved;
    }catch{}
    configureMdx(mdxDevicePref);
  }
  $('settings').onclick=()=>{
    showDialog('分析设置',$('preferences').innerHTML);
    let pendingDevice=mdxDevicePref;
    if(isMacDesktop){
      $('mdxDeviceRow').hidden=false;
      $('mdxDevice').replaceChildren(
        new Option('自动（Core ML）','-2'),
        new Option('CPU + GPU','0'),
        new Option('CPU + 神经网络引擎','1'),
        new Option('仅 CPU（兼容模式）','-1')
      );
    }
    function fill(p) {
      $('tuning').value=p.tuning+' Hz';
      $('notation').value=p.notation;
      $('smoothing').value=p.smoothing;
      $('cutoff').value=p.cutoff;
      $('labels').checked=p.labels;
      $('energy').checked=p.energy;
      $('remember').checked=p.remember;
      if($('tolerance')) $('tolerance').value=String(Number(p.tolerance)||50);
      if($('ignoreOctave')) $('ignoreOctave').checked=!!p.ignoreOctave;
      if($('autoKeyShift')) $('autoKeyShift').checked=!!p.autoKeyShift;
      if($('hideLyricCredits')) $('hideLyricCredits').checked=p.hideLyricCredits!==false;
      if($('sheetFormat')) $('sheetFormat').value=p.sheetFormat==='jianpu'?'jianpu':'note';
      if($('lyricSourceRow')) $('lyricSourceRow').hidden=!isWinDesktop;
      if($('biliLimitRow')) $('biliLimitRow').hidden=!isWinDesktop;
      if($('autoGenderSplitRow')) $('autoGenderSplitRow').hidden=!isWinDesktop;
      if($('duetDirRow')) $('duetDirRow').hidden=!isWinDesktop;
      if($('autoGenderSplit')) $('autoGenderSplit').checked=!!p.autoGenderSplit;
      if($('duetDir')) $('duetDir').value=p.duetDir||'';
      if($('lyricSource')) $('lyricSource').value=['netease','lrclib'].includes(p.lyricSource)?p.lyricSource:'both';
      if($('biliLimit')) $('biliLimit').value=String(Number(p.biliLimit)||20);
      if($('uiScaleRow')) $('uiScaleRow').hidden=!window.phonalyzeDesktop;
      if($('uiScale')) $('uiScale').value=p.uiScale==null?'auto':String(p.uiScale);
      if($('fontSize')) $('fontSize').value=['compact','normal','large','xlarge'].includes(p.fontSize)?p.fontSize:'normal';
      if($('mdxDevice')){
        const val=String(pendingDevice);
        if(Array.from($('mdxDevice').options).some(o=>o.value===val)) $('mdxDevice').value=val;
      }
    }
    fill(s.prefs);
    if(window.phonalyzeDesktop && $('exportDirRow')){
      $('exportDirRow').hidden=false;
      const paintExportDir=info=>{
        if(!$('exportDirPath') || !info) return;
        const shown=info.effective||info.default||'默认目录';
        $('exportDirPath').textContent=shown;
        $('exportDirPath').title=shown;
        const isCustom=!!info.custom;
        if($('exportDirBadge')){
          $('exportDirBadge').textContent=isCustom?'自定义':'默认';
          $('exportDirBadge').classList.toggle('custom',isCustom);
        }
        if($('exportReset')) $('exportReset').disabled=!isCustom;
      };
      fetchExportDir().then(paintExportDir).catch(()=>{
        if($('exportDirPath')) $('exportDirPath').textContent='无法读取导出目录';
      });
      $('exportPick').onclick=()=>{
        pickExportDir().then(paintExportDir).catch(err=>toast('选择导出目录失败 · '+err.message,4500));
      };
      $('exportOpen').onclick=()=>{ openExportDir().catch(()=>{}); };
      $('exportReset').onclick=()=>{
        resetExportDir().then(paintExportDir).catch(err=>toast('恢复默认失败 · '+err.message,4500));
      };
    }
    if(isWinDesktop && $('duetDirRow') && $('duetCheckBtn')){
      const runDuetCheck=()=>{
        const noteEl=$('duetStatusNote');
        if(noteEl) noteEl.textContent='正在检测…';
        fetch('/engine/duet/check',{method:'POST',headers:{'X-Phonalyze':'1','Content-Type':'application/json'},body:JSON.stringify({dir:$('duetDir')?.value||''})})
          .then(r=>r.ok?r.json():null)
          .then(info=>{
            if(!info||!document.body.contains(noteEl))return;
            noteEl.textContent=info.ready?('已就绪 · '+(info.model_name||info.dir)):info.message;
          }).catch(()=>{if(noteEl)noteEl.textContent='检测失败'});
      };
      $('duetCheckBtn').onclick=runDuetCheck;
      runDuetCheck();
    }
    if(isWinDesktop && $('mdxDeviceRow') && $('mdxDevice')){
      $('mdxDeviceRow').hidden=false;
      const sel=$('mdxDevice');
      fetch('/engine/mdx/devices',{headers:{'X-Phonalyze':'1'}}).then(r=>r.ok?r.json():null).then(info=>{
        if(!info || !document.body.contains(sel)) return;
        const keep=String(pendingDevice);
        sel.replaceChildren();
        sel.add(new Option('自动（独显优先）','-2'));
        for(const g of (info.gpus||[])){
          const mem=g.vram_mb>=1024?(g.vram_mb/1024).toFixed(1)+' GB':g.vram_mb+' MB';
          sel.add(new Option(g.name+' ('+mem+')',String(g.id)));
        }
        sel.add(new Option('仅 CPU（兼容模式）','-1'));
        sel.value=Array.from(sel.options).some(o=>o.value===keep)?keep:'-2';
      }).catch(()=>{});
    }
    $('reset').onclick=()=>{pendingDevice=-2;fill(defaults)};
    $('apply').onclick=()=>{
      const nextCutoff=+$('cutoff').value;
      s.prefs={...s.prefs,tuning:parseInt($('tuning').value),notation:$('notation').value,
               smoothing:+$('smoothing').value,labels:$('labels').checked,
               energy:$('energy').checked,cutoff:nextCutoff,remember:$('remember').checked,
               tolerance:$('tolerance')?+$('tolerance').value:50,
               ignoreOctave:$('ignoreOctave')?$('ignoreOctave').checked:false,
               autoKeyShift:$('autoKeyShift')?$('autoKeyShift').checked:false,
               hideLyricCredits:$('hideLyricCredits')?$('hideLyricCredits').checked:true,
               sheetFormat:$('sheetFormat')?$('sheetFormat').value:'note',
               lyricSource:$('lyricSource')?$('lyricSource').value:'both',
               biliLimit:$('biliLimit')?+$('biliLimit').value:20,
               autoGenderSplit:$('autoGenderSplit')?$('autoGenderSplit').checked:false,
               duetDir:$('duetDir')?$('duetDir').value.trim():'',
               ktvPreset:s.prefs.ktvPreset&&nextCutoff>=80&&s.prefs.minConfidence>0,
               uiScale:$('uiScale')?$('uiScale').value:'auto',
               fontSize:$('fontSize')?$('fontSize').value:'normal'};
      savePrefs();
      applyDisplayPrefs();
      filterControls();
      if((isWinDesktop || isMacDesktop) && $('mdxDevice')){
        const next=parseInt($('mdxDevice').value,10);
        if(Number.isFinite(next)){
          configureMdx(next);
          try{localStorage.setItem(mdxDeviceKey,String(next))}catch{}
        }
      }
      prepareSong(s.track);
      review.syncPrefs();
      practice.refresh();
      s.camera=null;
      if(!$('insights').hidden) insights.load(s.track,s.prefs);
      if(!$('review').hidden || review.isFloatOpen?.()) review.refresh();
      describe();render();videoWorkspace.refresh();dialog.close();
    };
  };
  $('help').onclick=()=>{
    showDialog('使用帮助',$('instructions').innerHTML);
    $('ok').onclick=()=>dialog.close();
    $('loadDemo').onclick=()=>{dialog.close();demo()};
  };

  let recording,previous;
  function frame(f) {
    if(!s.live) return;
    const track=s.track;
    track.duration=s.t=f.time;
    const i=track.frames.length;
    track.frames.push(f);
    f.rawY=f.rawValue=filteredMidi(f,s.prefs);
    f.value=f.y=0;
    if(f.rawValue) {
      const n=Math.round(f.rawValue);
      let block=track.blocks.at(-1);
      if(block && block.n===n && block.last===i-1 && s.t-block.end<.05) {
        block.end=s.t;
        block.last=i;
        block.confidence+=(f.confidence-block.confidence)/++block.count;
      } else {
        block={n,start:s.t-.02,end:s.t,count:1,confidence:f.confidence,first:i,last:i};
        track.blocks.push(block);
      }
      f.block=block;
      const visible=Music.percent(block.confidence)>=s.prefs.minConfidence;
      if(block.count===1) {
        block.visible=visible;
        if(visible) {
          track.notes.push(block);
          track.low=Math.min(track.low,n);
          track.high=Math.max(track.high,n);
        }
      } else if(visible!==block.visible) {
        Music.filterBlocks(track,s.prefs.minConfidence);
      }
      if(visible) f.value=f.y=f.rawValue;
    }
    updateRange();
    $('elapsed').textContent=time(s.t,false);
    $('level').value=Math.min(1,f.rms*6);
    render();
    if(s.t>=300) endMic(true);
  }
  function endMic(save) {
    if(!s.live) return;
    const samples=save?recording.finish():recording.cancel();
    recording=null;
    Object.assign(s,previous,{prefs:s.prefs});
    Music.filterBlocks(s.track,s.prefs.minConfidence);
    previous=null;
    document.body.classList.remove('listening');
    $('monitor').hidden=true;
    $('spectrum').disabled=false;
    overview(s.overview);
    $('spectrum').setAttribute('aria-checked',s.spectrum);
    describe();render();
    if(!save) return;
    if(samples.length<context.sampleRate*.1) return toast('录音过短，请录制至少 0.1 秒');
    loadTrack(async()=>({samples,sampleRate:context.sampleRate,format:'WAV',channels:1,name:'麦克风录音'}));
  }
  $('live').onclick=()=>{
    if(studio.isBusy())return toast('请等待当前队列完成，或先取消分析任务');
    showDialog('实时测音','<p>允许使用麦克风后，唱歌或演奏即可查看音高。录音只保存在当前页面，最长 5 分钟。点击「结束并分析」可以回放和导出，点击「取消」会丢弃这段录音。</p><div class="dialog-buttons"><button class="btn" id="noMic">取消</button><button class="btn primary" id="yesMic"><i data-i="mic"></i>开始测音</button></div>');
    $('noMic').onclick=()=>dialog.close();
    $('yesMic').onclick=async()=>{
      metronome.stopFree();
      audio.pause();
      const button=$('yesMic');
      button.disabled=true;
      button.textContent='等待麦克风授权…';
      try {
        const ctx=soundContext();
        await ctx.resume();
        const mic=await openMic(ctx,frame,()=>endMic(true));
        if(!dialog.open || $('yesMic')!==button) {mic.cancel();return}
        showPitch();
        recording=mic;
        previous={...s};
        overview(false);
        s.live=true; s.a=s.b=null; s.camera=null; s.t=0;
        s.track={name:'实时测音',blocks:[],notes:[],frames:[],low:Infinity,high:-Infinity,duration:0};
        document.body.classList.add('listening');
        $('monitor').hidden=false;
        $('spectrum').disabled=true;
        $('spectrum').setAttribute('aria-checked',false);
        describe();render();dialog.close();
      } catch(e) {
        if(dialog.open && $('yesMic')===button) {
          const mac=window.phonalyzeDesktop?.platform==='macos';
          message('未能开启麦克风',e.name==='NotAllowedError'?
            (mac?'麦克风权限未开启。请在「系统设置 → 隐私与安全性 → 麦克风」中允许 Phonalyze，然后重试。':
              '麦克风权限未开启。请在系统或浏览器的网站权限中允许麦克风，然后重试。'):
            '请检查录音设备是否可用，并确认当前环境支持麦克风访问。');
        }
      }
    };
  };
  $('discard').onclick=()=>endMic(false);
  $('stop').onclick=()=>endMic(true);
  window.addEventListener('pagehide',()=>{if(s.live) endMic(false)});

  document.addEventListener('keydown',e=>{
    if((e.ctrlKey || e.metaKey) && !e.altKey && window.phonalyzeDesktop){
      if(e.key==='-' || e.key==='=' || e.key==='+' || e.key==='0'){
        e.preventDefault();
        const cur=s.prefs.uiScale==='auto'?computeAutoScale():(Number(s.prefs.uiScale)||1);
        const next=e.key==='0'?'auto':String(clamp(Math.round((cur+(e.key==='-'?-0.05:0.05))*20)/20,0.75,1.2));
        s.prefs={...s.prefs,uiScale:next};
        savePrefs();
        applyDisplayPrefs();
        toast(next==='auto'?'界面缩放：自动适配（'+Math.round(computeAutoScale()*100)+'%）':'界面缩放：'+Math.round(Number(next)*100)+'%');
        return;
      }
    }
    if(document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if(e.target.closest('select'))return;
    if(videoWorkspace.visible)return videoWorkspace.keydown(e);
    const k=e.key.toLowerCase();
    if (k==='escape') {
      if (!$('metroPanel').hidden || !$('rates').hidden || !$('exports').hidden) hideMenus();
      else if (document.body.classList.contains('focus')) $('expand').click();
      else if (s.a!==null) {resetAB();render()}
      return;
    }
    if (e.target.matches('input,select') && k!==' ') return;
    if (k==='f') { $('expand').click(); return; }
    if (s.live || drag) return;
    if (k===' ') {e.preventDefault(); if (!e.repeat) toggle()}
    if (k==='arrowleft' || k==='arrowright') {
      e.preventDefault();
      seek(s.t+(k==='arrowright'?1:-1)*(e.shiftKey ? .1 : 5));
    }
    if(k==='m') $('mute').click();
    if(k==='l') lyrics.toggle();
    if(k==='r') $('loop').click();
    if(k==='?' && !document.body.classList.contains('focus')) $('help').click();
  });
  setVolume(75);
  zoom(45);
  demo().then(()=>window.ipc?.postMessage('workspace-ready'));
})();
