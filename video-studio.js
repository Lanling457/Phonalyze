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

// Copy only presentation preferences. Never retain media, cues or cuts.
function movieStyleSnapshot(edit,opts,safe){
  const {layout,size,fps,theme,source,lyrics,cover,spectrum,confidence}=opts;
  const layers=structuredClone(edit.layers);
  for(const l of layers)if(l.id==='translation')l.visible=false;
  return {mode:edit.mode,layers,labels:edit.labels,safe,
    options:{layout,size,fps,theme,source,lyrics,cover,spectrum,confidence}};
}

// Keep the small list separate so browsing drafts never reads the media blobs.
async function movieDraftStore(action,id,record){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('phonalyze-film-drafts',1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('list');
      req.result.createObjectStore('projects');
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  try{
    return await new Promise((resolve,reject)=>{
      const write=action==='save'||action==='delete';
      const tx=db.transaction(['list','projects'],write?'readwrite':'readonly');
      const list=tx.objectStore('list'),projects=tx.objectStore('projects');
      let req;
      tx.oncomplete=()=>resolve(req?.result);
      tx.onabort=()=>reject(tx.error);
      try{
        if(action==='list')req=list.getAll();
        if(action==='read')req=projects.get(id);
        if(action==='delete'){list.delete(id);projects.delete(id)}
        if(action==='save'){
          projects.put(record,id);
          list.put({id,name:record.name,updated:Date.now(),song:record.song.name},id);
        }
      }catch(error){tx.abort();reject(error)}
    });
  }finally{db.close()}
}

function createVideoWorkspace({s,lyrics,toast,hideMenus,soundContext,useTrack,studio,pauseReference,defaults,artwork,exportMovie}){
  const $=id=>document.getElementById(id);
  const {time,clamp}=Music;
  const view=$('videoSetup'),cv=$('filmPreview'),seek=$('filmSeek'),wave=$('filmWave');
  const range=$('filmRange'),source=$('filmAudio'),partSelect=$('filmPart'),partRow=$('filmPartRow'),volume=$('filmVolume');
  const duetSources=['male','female','practice-male','practice-female'];
  function syncAudioOptions(song){
    const hasDuet=!!song?.duet?.maleOut&&!!song?.duet?.femaleOut;
    source.options[1].textContent=song?.demo?'主旋律':'人声';
    for(const opt of source.options){
      const isDuet=duetSources.includes(opt.value);
      opt.hidden=isDuet&&!hasDuet;
      opt.disabled=isDuet?!hasDuet:(opt.value!=='original'&&!song?.voice);
    }
    if(partRow) partRow.hidden=!hasDuet;
    if(!hasDuet&&duetSources.includes(source.value)) source.value='original';
    if(!hasDuet&&partSelect) partSelect.value='auto';
  }
  const layouts=view.querySelectorAll('[data-layout]');
  const drafts=new WeakMap();
  let previous=null,continuous=false;
  const reuse=$('reuseBar');
  const reuseHome=reuse.parentElement,skipped=new WeakSet();
  function offerReuse(song){
    $('reuseAlways').checked=false;
    $('reuseName').textContent='沿用「'+previous.name+'」的配置？';
    $('reuseName').title='复制图层、构图、打码、文字和输出设置。保留新视频的音画、曲名和剪辑。';
    reuse.hidden=skipped.has(song);
  }
  function applyPrevious(){
    if(!item||!previous)return;
    pause();
    const {options,mode,layers,labels,safe}=previous.style;
    $('reuseStop').hidden=!continuous;
    const ed=item.edit;
    Object.assign(ed,{mode,layers:structuredClone(layers),labels,beforeAuto:null});
    item.layout=options.layout;
    $('filmSize').value=options.size;
    $('filmFps').value=options.fps;
    $('filmTheme').value=options.theme && options.theme!=='follow'?Theme.normalize(options.theme):'follow';
    $('filmSpec').checked=options.spectrum;
    $('filmConfidence').checked=options.confidence;
    $('filmCover').checked=!!item.song.cover&&options.cover;
    item.inheritLyrics=options.lyrics;
    $('filmLyrics').checked=!!item.lyric.lines.length&&options.lyrics;
    ed.layers.find(l=>l.id==='lyrics').visible=$('filmLyrics').checked;
    item.pendingSource=item.song.analyzing&&!item.song.voice?options.source:null;
    syncAudioOptions(item.song);
    const hasDuet=!!item.song.duet?.maleOut&&!!item.song.duet?.femaleOut;
    source.value=(duetSources.includes(options.source)?hasDuet:!!item.song.voice)?options.source:'original';
    if(partSelect) partSelect.value=hasDuet&&(options.part||'auto')||'auto';
    reuse.hidden=true;
    editor.applyStyle(safe);
    toast(ed.layers.some(l=>l.visible&&(l.id==='mask'||l.id.startsWith('mosaic')))?
      '已沿用配置，请复核新画面的打码和遮罩位置':'已沿用上个视频的图层、构图和输出设置');
  }
  $('reuseApply').onclick=()=>{
    continuous=$('reuseAlways').checked;
    if(view.hidden){
      open();
      if(continuous||!item)return;
    }
    applyPrevious();
  };
  $('reuseSkip').onclick=()=>{skipped.add(s.track);continuous=false;reuse.hidden=true};

  $('reuseStop').onclick=()=>{continuous=false;$('reuseStop').hidden=true;toast('下一次导入将询问是否沿用')};
  let item=null,playback=null,raf=0,muted=false;

  const editor=filmEditor({cv,get:()=>item,bounds,pause,draw,rebuild,lyrics,toast});
  const parts=()=>keptParts(bounds(),item.edit);
  function bounds(){
    if(range.value==='ab' && item.ab)return item.ab;
    return range.value==='clip'?item.custom:[0,item.song.duration];
  }
  function settings(){
    const opts={theme:$('filmTheme').value,title:$('filmName').value,artist:$('filmArtist').value,
      layout:item.layout,size:+$('filmSize').value,fps:+$('filmFps').value,
      source:source.value,part:partSelect?partSelect.value:'auto',
      lyrics:$('filmLyrics').checked,spectrum:$('filmSpec').checked,
      cover:$('filmCover').checked,confidence:$('filmConfidence').checked};
    if(range.value!=='all')opts.clip=bounds().slice();
    if(item.edit){
      if(item.edit.mode!=='classic'){
        opts.layers=item.edit.layers;
        opts.translation=item.edit.translation;
        opts.labels=item.edit.labels??true;
        if(opts.layers.some(l=>l.id==='spectrum'&&l.visible))opts.spectrum=false;
        opts.videoFile=item.edit.file;
      }
      if(item.edit.parts.some(p=>!p.keep))opts.segments=parts();
    }
    return opts;
  }
  function remember(){
    if(!item)return;
    const opts=settings(),safe=$('safe').checked;
    if(item.pendingSource)opts.source=item.pendingSource;
    drafts.set(item.song,{edit:item.edit,opts,choice:range.value,custom:item.custom.slice(),at:item.t,safe,inheritLyrics:item.inheritLyrics,ab:item.ab});
    if(item.edit.file){
      const style=movieStyleSnapshot(item.edit,opts,safe);
      if(!item.lyric.lines.length&&item.inheritLyrics!=null)style.options.lyrics=item.inheritLyrics;
      previous={name:item.song.name,style};
    }
  }
  const modal=$('filmDrafts'),status=$('draftStatus'),list=$('draftList'),nameInput=$('draftName');
  const dir=window.phonalyzeDesktop?.draftDir;
  if(dir){
    $('draftPath').textContent=dir;
    $('draftReveal').hidden=$('draftPathCopy').hidden=false;
    $('draftReveal').onclick=async()=>{
      try{
        const res=await fetch('/engine/movie/drafts-folder',{method:'POST',headers:{'X-Phonalyze':'1'}});
        if(!res.ok)status.textContent=await res.text();
      }catch{status.textContent='打开失败，请复制路径后在资源管理器中打开'}
    };
    $('draftPathCopy').onclick=async()=>{
      try{await navigator.clipboard.writeText(dir);status.textContent='已复制草稿目录'}
      catch{getSelection().selectAllChildren($('draftPath'));status.textContent='已选中路径，请按 Ctrl+C 复制'}
    };
  }else if(window.phonalyzeDesktop)$('draftPath').textContent='草稿保存在系统管理的应用本地数据库中';
  const savedProjects=new WeakMap();
  let busy=false;
  async function draftAction(task){
    if(busy)return;
    busy=true;
    modal.setAttribute('aria-busy','true');
    try{await task()}
    catch(error){
      status.textContent=error?.name==='QuotaExceededError'?'本地空间不足，请清理后重试':'草稿操作失败，请重试。'+(error?.message||'');
    }finally{busy=false;modal.removeAttribute('aria-busy')}
  }
  modal.oncancel=e=>{if(busy)e.preventDefault()};
  $('draftClose').onclick=()=>{if(!busy)modal.close()};
  function showDrafts(save){
    if(!item||modal.open)return;
    pause();
    const current=savedProjects.get(item.song);
    $('draftHeading').textContent=save?'保存草稿':'草稿箱';
    $('draftForm').hidden=!save;
    list.hidden=save;
    list.replaceChildren();
    modal.showModal();
    if(save){
      nameInput.value=(current?.name||$('filmName').value||item.song.name).slice(0,80);
      $('draftCopy').hidden=!current;
      $('draftSubmit').textContent=current?'更新草稿':'保存';
      status.textContent='草稿包含素材副本、剪辑、图层、歌词和输出设置。请勿单独移动数据库文件。';
      nameInput.select();
    }else draftAction(refreshDrafts);
  }
  $('saveDraft').onclick=()=>showDrafts(true);
  $('openDraft').onclick=()=>showDrafts(false);
  window.addEventListener('keydown',e=>{
    if(!view.hidden&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!document.querySelector('dialog[open]')){
      e.preventDefault();showDrafts(true);
    }
  });
  function saveDraft(copy){
    const name=nameInput.value.trim();
    if(!name){nameInput.focus();status.textContent='请输入草稿名称';return}
    draftAction(async()=>{
      status.textContent='正在保存素材和编辑进度…';
      remember();
      const track=item.song,id=(!copy&&savedProjects.get(track)?.id)||crypto.randomUUID();
      const song={draftLyrics:lyrics.draft(),pitchRevision:track.pitchRevision??studio.pitchRevision};
      // AudioBuffer and the live spectrogram cannot be structured-cloned.
      for(const key of ['name','original','video','format','channels','duration','sampleRate','mode','demo','builtin','embedded','title','artist','cover','frames','hop','chroma','voice','mdxBackend','analyzing'])song[key]=track[key];
      if(track.baseFrames)song.frames=track.baseFrames;
      if(track.duet?.maleAi&&track.duet?.femaleAi){
        const d=track.duet;
        song.duet={maleAi:d.maleAi,femaleAi:d.femaleAi,maleFrames:d.maleFrames,femaleFrames:d.femaleFrames,hop:d.hop,fidelity:d.fidelity,roles:d.roles,modelName:d.modelName,device:d.device,elapsedMs:d.elapsedMs};
      }
      if(!song.original)song.samples=track.samples;
      await movieDraftStore('save',id,{name,song,draft:drafts.get(track)});
      savedProjects.set(track,{id,name});
      modal.close();toast('草稿已保存 · '+name);
    });
  }
  $('draftForm').onsubmit=e=>{e.preventDefault();saveDraft(false)};
  $('draftCopy').onclick=()=>saveDraft(true);
  async function refreshDrafts(){
    status.textContent='正在读取草稿…';
    const rows=await movieDraftStore('list');
    list.replaceChildren();
    status.textContent=rows.length?'打开草稿会切换当前作品，请先保存正在编辑的内容。':'暂无草稿，点击「保存草稿」创建第一份。';
    for(const row of rows.sort((a,b)=>b.updated-a.updated)){
      const node=document.createElement('article'),label=document.createElement('div'),info=document.createElement('small');
      label.textContent=row.name;
      info.textContent=row.song+' · '+new Date(row.updated).toLocaleString();
      label.append(info);
      const loadButton=document.createElement('button'),remove=document.createElement('button');
      loadButton.textContent='打开';remove.textContent='删除';
      loadButton.onclick=()=>draftAction(async()=>{
        status.textContent='正在恢复素材…';
        const record=await movieDraftStore('read',row.id);
        if(!record)throw new Error('找不到该草稿');
        const {song,draft}=record;
        if(song.original){
          const {buffer,samples}=await studio.decode(song.original);
          Object.assign(song,{buffer,samples});
        }
        if(song.analyzing){
          status.textContent='上次保存时分析尚未完成，正在重新分析…';
          Object.assign(song,await studio.run(song,song.mode,new AbortController().signal,()=>{}),{analyzing:false});
          song.pitchRevision=studio.pitchRevision;
        }else if(studio.needsPitchUpdate(song)){
          status.textContent='正在用草稿中的人声更新音高轨迹…';
          try{
            const result=await studio.run(song,'stem',new AbortController().signal,()=>{});
            Object.assign(song,result,{pitchRevision:studio.pitchRevision,mdxBackend:song.mdxBackend});
          }catch{
            toast('音高更新失败，已沿用草稿中的轨迹');
          }
        }
        savedProjects.set(song,{id:row.id,name:record.name});
        drafts.set(song,draft);
        useTrack(song,draft.at);
        modal.close();toast('已打开草稿 · '+record.name);
      });
      remove.onclick=()=>{
        if(remove.textContent==='删除'){remove.textContent='确认删除';return}
        draftAction(async()=>{
          await movieDraftStore('delete',row.id);
          if(savedProjects.get(item.song)?.id===row.id)savedProjects.delete(item.song);
          await refreshDrafts();
        });
      };
      remove.onblur=()=>{remove.textContent='删除'};
      node.append(label,loadButton,remove);list.append(node);
    }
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
    const sv=source.value;
    const samples=sv==='voice'?song.voice
      :sv==='male'&&song.duet?.maleOut?song.duet.maleOut
      :sv==='female'&&song.duet?.femaleOut?song.duet.femaleOut
      :song.samples;
    const subtract=sv==='backing'?song.voice
      :sv==='practice-male'&&song.duet?.femaleOut?DuetGender.makeSubtract(song.voice,song.duet.femaleOut)
      :sv==='practice-female'&&song.duet?.maleOut?DuetGender.makeSubtract(song.voice,song.duet.maleOut)
      :null;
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
      if(item.edit?.file)c.fillRect(pos,h*.725-height*.25,2.4,height*.5);
      else c.fillRect(pos,(h-height)/2,2.4,height);
    }
    for(const key of song.keys||[]){
      if(!key.start)continue;
      c.fillStyle=paint.take;c.fillRect(x(key.start)-1,0,2,8);
    }
    if(item.edit)editor.timeline(c,w,h,x);
    c.fillStyle=paint.fg;c.fillRect(now-1,0,2,h);
    c.beginPath();c.moveTo(now-5,0);c.lineTo(now+5,0);c.lineTo(now,6);c.fill();
  }
  new ResizeObserver(drawWave).observe(wave);

  function scene(whole){
    const opts=settings();
    if(whole)delete opts.clip;
    if(editor.raw)opts.layers=[{...filmLayout('background')[0],fit:'contain'}];
    const data=filmProject(item.song,s.prefs,item.lyric,opts,true);
    return createVideoScene(cv,data,opts.cover?item.art:null,item.cache);
  }
  function draw(){
    if(!item)return;
    const {t}=item,[a,b]=bounds();
    // Users may scrub outside the selection to extend either edge.
    const image=editor.image(t);
    if(t<a||t>b)(item.outside??=scene(true))(t,image);
    else item.draw(t,image);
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
    $('filmStart').disabled=!!item.song.analyzing;
    $('filmFormat').textContent=item.song.analyzing?'后台分析中 · 可预览剪辑':width+' × '+height+'  ·  '+opts.fps+' FPS';
    $('filmSummary').textContent=time(parts().reduce((n,[x,y])=>n+y-x,0))+'   ·   H.264 + AAC';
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
    item.playing=false;playback=null;cancelAnimationFrame(raf);
    for(const node of sources){node.onended=null;node.stop();node.disconnect()}
    gain.disconnect();button(false);
    if(item.pendingSource&&item.song.voice){
      source.value=item.pendingSource;item.pendingSource=null;
      item.cache={};rebuild();return;
    }
    draw();
  }
  function play(){
    if(!item||playback)return;
    const song=item.song,segments=parts();
    if(!segments.length)return toast('所选范围没有保留片段');
    const index=Math.max(0,segments.findIndex(([,y])=>y>item.t+.005));
    const [a,b]=segments[index];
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
      const sv=source.value;
      if(sv==='male'&&song.duet?.maleOut){
        connect(mono(song.duet.maleOut,'maleBuffer'));
      }else if(sv==='female'&&song.duet?.femaleOut){
        connect(mono(song.duet.femaleOut,'femaleBuffer'));
      }else if(sv==='practice-male'&&song.duet?.femaleOut){
        connect(song.buffer||mono(song.samples,'mixBuffer'));
        connect(mono(song.voice,'voiceBuffer'),true);
        connect(mono(song.duet.femaleOut,'femaleBuffer'),false);
      }else if(sv==='practice-female'&&song.duet?.maleOut){
        connect(song.buffer||mono(song.samples,'mixBuffer'));
        connect(mono(song.voice,'voiceBuffer'),true);
        connect(mono(song.duet.maleOut,'maleBuffer'),false);
      }else{
        if(sv!=='voice')connect(song.buffer||mono(song.samples,'mixBuffer'));
        if(sv!=='original')connect(mono(song.voice,'voiceBuffer'),sv==='backing');
      }
      gain.gain.value=muted?0:+volume.value/100;
      gain.connect(ctx.destination);
      const when=ctx.currentTime+.015;
      item.playing=true;playback={ctx,gain,sources,when,from:item.t,end:b};
      const advance=()=>{
        if(playback?.sources!==sources)return;
        pause();item.t=segments[index+1]?.[0]??b;draw();
        if(index+1<segments.length)play();
      };
      sources[0].onended=advance;
      for(const node of sources)node.start(when,item.t,b-item.t);
      button(true);
      const tick=()=>{
        if(!playback)return;
        const t=position();
        if(t>=b){advance();return}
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
  let edge=null;
  function scrub(e){
    const rect=seek.getBoundingClientRect();
    return clamp((e.clientX-rect.left)/rect.width,0,1)*item.song.duration;
  }
  seek.addEventListener('pointerdown',e=>{
    const ts=scrub(e),i=bounds().findIndex(v=>Math.abs(v-ts)*seek.clientWidth/item.song.duration<9);
    if(i<0)return;
    e.preventDefault();e.stopImmediatePropagation();pause();edge=i;seek.setPointerCapture(e.pointerId);
  },true);
  seek.onpointermove=e=>{
    if(edge===null)return;
    const next=movieRange(item.song.duration,bounds(),edge,scrub(e));
    if(next){range.value='clip';item.custom=next;item.t=next[edge];rebuild()}
  };
  seek.onlostpointercapture=()=>edge=null;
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
    if(e.target===source)item.pendingSource=null;
    if(e.target===source||e.target===partSelect)item.cache={};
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
    $('filmTheme').value=opts.theme && opts.theme!=='follow'?Theme.normalize(opts.theme):'follow';
    $('filmSize').value=opts.size;$('filmFps').value=opts.fps;
    range.options[2].disabled=!ab;
    range.value=draft?.choice==='ab'&&!ab?'all':draft?.choice||'all';
    item.custom=draft?.custom||[0,song.duration];
    syncAudioOptions(song);
    item.inheritLyrics=draft?.inheritLyrics;
    item.pendingSource=song.analyzing&&!song.voice?opts.source:null;
    const hasDuet=!!song.duet?.maleOut&&!!song.duet?.femaleOut;
    source.value=(duetSources.includes(opts.source)?hasDuet:!!song.voice)?opts.source:'original';
    if(partSelect) partSelect.value=hasDuet?(opts.part||'auto'):'auto';
    $('filmLyrics').checked=!!lyric.lines.length&&opts.lyrics;
    $('filmLyrics').disabled=!lyric.lines.length;
    $('filmCover').checked=!!song.cover&&opts.cover;$('filmCover').disabled=!song.cover;
    $('filmSpec').checked=opts.spectrum;$('filmConfidence').checked=opts.confidence;
    item.t=clamp(draft?.at??s.t,...bounds());
    editor.reset(draft?.edit,draft?.safe);
  }
  $('filmReset').onclick=()=>{pause();reuse.hidden=true;restore()};
  $('filmStart').onclick=()=>{
    if(!item||s.track!==item.song)return;
    pause();
    const opts=settings();
    if(!parts().length)return toast('所选范围没有保留片段');
    if(opts.videoFile&&opts.layers.some(l=>l.id==='video'&&l.visible)&&!editor.ready)
      return toast('原片尚未就绪，请检查格式或替换视频');
    exportMovie(item.song,item.lyric,opts);
  };
  async function load(){
    reuse.hidden=true;
    if(view.hidden){
      const song=s.track;
      if(previous&&!continuous&&!drafts.has(song)&&song.original&&(song.video||/^(MP4|WEBM|MOV|M4V)$/i.test(song.format))){
        document.body.append(reuse);
        offerReuse(song);
      }
      return;
    }
    reuseHome.insertBefore(reuse,$('filmStage'));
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
    const draft=drafts.get(song);
    // A fresh A–B selection takes precedence over a prior export of this song.
    if(!ab&&draft?.ab)current.ab=draft.ab;
    restore(draft);
    reuse.hidden=true;
    $('reuseStop').hidden=!continuous;
    if(!draft&&current.edit.original&&previous){
      if(continuous)applyPrevious();
      else offerReuse(song);
    }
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
    pause();remember();editor.close();item=null;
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
    if(key==='delete'){
      if(e.defaultPrevented||e.repeat||e.isComposing||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||
        e.target.isContentEditable||e.target.matches('textarea,select,input:not([type=checkbox]):not([type=range])'))return;
      e.preventDefault();
      editor.hideSelected();
      return;
    }
    if(key==='escape'){
      if(document.body.classList.contains('film-expanded'))expand(false);
      else close();
      return;
    }
    if(e.target.matches('input:not([type]),input[type=text],#layerTools input[type=range]')||e.repeat||e.isComposing)return;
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
    if(!item.lyric.lines.length || !next.lines.length){
      $('filmLyrics').checked=!!next.lines.length&&(item.inheritLyrics??next.visible);
      item.edit.layers.find(l=>l.id==='lyrics').visible=$('filmLyrics').checked;
    }
    $('filmLyrics').disabled=!next.lines.length;
    item.lyric=next;
    editor.sync();rebuild();
  }
  function analysisChanged(song){
    if(item?.song!==song)return;
    // Preserve transport, chosen layers, edits and selection while enabling stems.
    syncAudioOptions(song);
    if(item.pendingSource&&song.voice&&item.pendingSource!=='original'){
      if(playback)toast('分轨已就绪，暂停后将沿用上个视频的音轨');
      else source.value=item.pendingSource;
    }
    if(!playback||!song.voice)item.pendingSource=null;
    item.cache={};item.wave=null;item.maleBuffer=null;item.femaleBuffer=null;
    rebuild();
  }
  function duetChanged(song){
    if(item?.song!==song)return;
    syncAudioOptions(song);
    item.cache={};item.wave=null;item.maleBuffer=null;item.femaleBuffer=null;
    rebuild();
  }
  return {load,close,keydown,lyricsChanged,analysisChanged,duetChanged,get visible(){return !view.hidden},refresh:rebuild};
}
if(typeof module!=='undefined')module.exports={readMovieTime,movieRange,movieStyleSnapshot};
