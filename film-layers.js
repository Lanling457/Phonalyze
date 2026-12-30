// A separate decoder per export keeps the preview and background job independent.
function filmReader(file){
  const v=document.createElement('video'),url=URL.createObjectURL(file);
  v.muted=true;v.playsInline=true;v.preload='auto';
  let closed=false;
  function wait(event){
    return new Promise((resolve,reject)=>{
      const done=e=>{
        clearTimeout(timer);
        for(const key of [event,'error','emptied'])v.removeEventListener(key,done);
        if(e?.type===event)resolve();
        else reject(Error('原片解码失败，请使用 H.264 MP4 或 WebM'));
      };
      const timer=setTimeout(done,15000);
      for(const key of [event,'error','emptied'])v.addEventListener(key,done);
    });
  }
  const loaded=wait('loadeddata');
  v.src=url;
  const ready=loaded.then(()=>{if(!v.videoWidth)throw Error('没有可用的视频画面')});
  ready.catch(()=>{});
  function limit(t){return Math.max(0,Math.min(t,v.duration-.001))}
  async function frame(t){
    await ready;
    if(closed)throw Error('原片已关闭');
    if(Math.abs(v.currentTime-limit(t))>.00001||v.seeking){
      const done=wait('seeked');v.currentTime=limit(t);await done;
    }
    return createImageBitmap(v);
  }
  return {v,ready,frame,close(){
    closed=true;v.pause();v.onseeked=null;v.removeAttribute('src');v.load();URL.revokeObjectURL(url);
  }};
}

// Rectangles are stored in frame fractions. Fit in pixels so changing
// orientation or loading a legacy preset never stretches the artwork.
// Coordinates are normalized, but the capture radius stays constant in CSS pixels.
function snapFilmAxis(start,size,pixels,peers){
  let position=Math.max(0,Math.min(1-size,start)),line=null,best=6;
  for(const [edge,length] of [[0,1],...peers]){
    for(const [target,offset] of [[edge+length/2,size/2],[edge,0],[edge+length,size],[edge,size],[edge+length,0]]){
      const candidate=target-offset,distance=Math.abs(candidate-start)*pixels;
      if(candidate<0||candidate+size>1||distance>=best)continue;
      best=distance;position=candidate;line=target;
    }
  }
  return {position,line};
}
function fittedFilmLayer(layer,portrait){
  const {id,x,y,w,h}=layer;
  const aspect=id==='pitch'?(portrait?984/828:1360/606):
    id==='stats'?(portrait?425/322:418/350):
    id==='distribution'?520/280:
    id==='info'?(portrait?1080/300:1920/180):0;
  if(!aspect)return layer;
  const ratio=aspect*(portrait?16/9:9/16);
  const width=Math.min(w,h*ratio),height=width/ratio;
  return {...layer,x:x+(w-width)/2,y:y+(h-height)/2,w:width,h:height};
}

function resizeFilmLayer(l,dx,dy,W,H){
  if(fittedFilmLayer(l,H>W)===l){
    return {w:Math.min(1-l.x,Math.max(.05,l.w+dx)),h:Math.min(1-l.y,Math.max(.04,l.h+dy))};
  }
  // Project the pointer onto the diagonal, anchoring the top left corner.
  const u=l.w*W,v=l.h*H;
  const factor=1+(dx*W*u+dy*H*v)/(u*u+v*v);
  const scale=Math.min((1-l.x)/l.w,(1-l.y)/l.h,Math.max(.05/l.w,.02/l.h,factor));
  return {w:l.w*scale,h:l.h*scale};
}

function snapFilmResize({l,W,H,horizontal,vertical},size){
  const locked=fittedFilmLayer(l,H>W)!==l;
  const diagonal=Math.hypot(l.w*W,l.h*H);
  function nearest(origin,length,pixels,peers,min,max){
    let best=null;
    for(const [edge,span] of [[0,1],...peers]){
      for(const line of [edge,edge+span/2,edge+span]){
        const extent=line-origin,distance=Math.abs(extent-length)*pixels;
        if(extent<min||extent>max||distance>=(best?.distance??6))continue;
        best={extent,line,distance};
      }
    }
    return best;
  }
  // Measure locked resizing along the diagonal so a shallow edge cannot cause a large jump.
  const min=Math.max(.05/l.w,.02/l.h),max=Math.min((1-l.x)/l.w,(1-l.y)/l.h);
  const a=nearest(l.x,size.w,locked?diagonal/l.w:W,horizontal,locked?min*l.w:.05,locked?max*l.w:1-l.x);
  const b=nearest(l.y,size.h,locked?diagonal/l.h:H,vertical,locked?min*l.h:.04,locked?max*l.h:1-l.y);
  if(!locked)return {w:a?.extent??size.w,h:b?.extent??size.h,xLine:a?.line,yLine:b?.line};
  if(!a&&!b)return size;
  const factor=a&&(!b||a.distance<=b.distance)?a.extent/l.w:b.extent/l.h;
  const w=l.w*factor,h=l.h*factor;
  return {w,h,xLine:a&&Math.abs(w-a.extent)<1e-9?a.line:null,
    yLine:b&&Math.abs(h-b.extent)<1e-9?b.line:null};
}

function filmLayout(mode){
  const layer=(id,x,y,w,h,visible=true,alpha=1)=>({id,x,y,w,h,visible,alpha});
  const side=mode==='side',stack=mode==='stack',pip=mode==='pip';
  const video=pip?layer('video',.57,.03,.4,.3):side?layer('video',0,0,.51,1):
    stack?layer('video',0,0,1,.56):layer('video',0,0,1,1);
  Object.assign(video,{fit:stack||side?'contain':'cover',light:1,zoom:1,panX:.5,panY:.5});
  return [video,layer('mask',0,.78,1,.12,false,.85),
    layer('info',.02,.01,.96,.14,false),
    side?layer('pitch',.52,.17,.47,.65):layer('pitch',.025,mode==='top'?.03:pip?.38:stack?.59:.615,.95,pip?.57:stack?.38:.36,true,.91),
    layer('spectrum',.03,.49,.94,.105,false),
    layer('stats',.04,.025,.21,.31,pip),
    layer('distribution',.265,.035,.285,.29,pip),
    layer('lyrics',.04,mode==='top'?.8:.45,.92,.14,true),
    layer('translation',.05,.32,.9,.085,false),
    {...layer('text',.1,.18,.8,.08,false),content:'音乐分析'},
    layer('liveNote',.035,.16,.22,.105,false),
    layer('keyTempo',.68,.16,.29,.105,false),
    layer('waveform',.04,.84,.92,.085,false),
    layer('progress',.04,.93,.92,.055,false),
    {...layer('mosaic',.68,.08,.24,.15,false),block:32,drawn:false}];
}
// Allocate the content band to the largest balanced row or column.
function isMosaic(id){return id==='mosaic'||/^mosaic-[0-9]+$/.test(id)}
function addMosaic(layers,box){
  const first=layers.find(l=>l.id==='mosaic');
  let id='mosaic';
  if(first.visible||first.drawn||layers.some(l=>l.id.startsWith('mosaic-'))){
    let n=2;
    while(layers.some(l=>l.id==='mosaic-'+n))n++;
    id='mosaic-'+n;
  }else layers.splice(layers.indexOf(first),1);
  layers.push({...box,id,drawn:true,visible:true,alpha:1,block:32});
  return id;
}
function autoFilmLayout(layers,portrait,videoAspect){
  const byId=Object.fromEntries(layers.map(l=>[l.id,l]));
  const on=id=>byId[id].visible;
  const frame=portrait?9/16:16/9;
  const hasVideo=videoAspect>0&&on('video');
  const pinned=hasVideo&&(on('mask')||layers.some(l=>isMosaic(l.id)&&l.visible));
  let gap=.014;
  let top=.02,bottom=.98,left=.02,right=.98;
  function put(id,x,y,w,h){
    Object.assign(byId[id],{x,y,w,h});
  }
  // Moving a masked source could expose the very thing being obscured.
  if(pinned){
    const v=byId.video;
    const spaces=[
      [left,top,right,v.y-gap],[left,v.y+v.h+gap,right,bottom],
      [left,top,v.x-gap,bottom],[v.x+v.w+gap,top,right,bottom]
    ].filter(([x,y,r,b])=>r-x>.29&&b-y>.28);
    if(spaces.length){
      const area=([x,y,r,b])=>(r-x)*(b-y);
      [left,top,right,bottom]=spaces.sort((a,b)=>area(b)-area(a))[0];
    }
  }
  const height=bottom-top,width=right-left;
  gap*=height;
  const badges=['liveNote','keyTempo'].filter(on);
  if(badges.length){
    const h=.09*height,w=Math.min(portrait?.46:.25,(width-gap)/badges.length);
    badges.forEach((id,i)=>put(id,i?right-w:left,top,w,h));
    top+=h+gap;
  }
  if(on('info')){
    const h=Math.min(height*.16,portrait?.15:.16);
    put('info',left,top,width,h);top+=h+gap;
  }
  for(const [id,size] of [['progress',.045],['waveform',.06],['translation',.063],['lyrics',.116],['text',.066],['spectrum',.105]]){
    if(!on(id))continue;
    const h=size*height;
    bottom-=h;put(id,left,bottom,width,h);bottom-=gap;
  }
  const ids=[];
  if(hasVideo&&!pinned){
    ids.push('video');
    Object.assign(byId.video,{fit:'contain',zoom:1,panX:.5,panY:.5});
  }
  if(on('pitch'))ids.push('pitch');
  if(on('stats'))ids.push('stats');
  if(on('distribution'))ids.push('distribution');
  if(!ids.length)return;
  const ratios={video:videoAspect/frame};
  for(const id of ['pitch','stats','distribution']){
    const box=fittedFilmLayer({id,x:0,y:0,w:1,h:1},portrait);
    ratios[id]=box.w/box.h;
  }
  const free=bottom-top;
  function candidate(row){
    const space=(row?width:free)-(ids.length-1)*gap;
    const weights=ids.map(id=>Math.min(3,Math.max(.34,row?ratios[id]:1/ratios[id])));
    const sum=weights.reduce((a,b)=>a+b,0);
    let cursor=row?left:top,score=0;
    const boxes=ids.map((id,i)=>{
      const length=space*weights[i]/sum;
      const w=row?length:width,h=row?free:length;
      const box=[id,row?cursor:left,row?top:cursor,w,h];
      cursor+=length+gap;
      const area=Math.min(w,h*ratios[id])*Math.min(h,w/ratios[id]);
      score+=Math.sqrt(area)*(id==='stats'?.55:1);
      return box;
    });
    return {score,boxes};
  }
  const row=candidate(true),column=candidate(false);
  for(const box of (row.score>column.score?row:column).boxes)put(...box);
}
function keptParts([a,b],editing){
  return editing.parts.filter(p=>p.keep).map(p=>[Math.max(a,p.a),Math.min(b,p.b)]).filter(([x,y])=>y>x);
}
function filmEditor({cv,get,bounds,pause,draw,rebuild,lyrics,toast}){
  const $=id=>document.getElementById(id),tools=$('layerTools'),stage=$('filmStage');
  const names={liveNote:'实时音高卡',keyTempo:'调性与 BPM',waveform:'音频波形',progress:'播放进度',mosaic:'固定区域打码',video:'原视频',pitch:'音高轨迹',stats:'当前音高',distribution:'音高分布',spectrum:'独立频谱',info:'歌曲信息',lyrics:'同步歌词',translation:'翻译字幕',mask:'字幕遮罩',text:'自定义文字'};
  tools.innerHTML=`
  <div id="layoutPanel">
  <h3>画面布局</h3>
  <div class="editRow"><button id="autoLayout">一键自动布局</button><button id="undoLayout" disabled>撤销布局</button></div>
  <select id="composition" aria-label="构图"><option value="arranged" disabled>自动布局 · 可微调</option><option value="classic">经典分析 · 无原片</option><option value="background">原片背景 · 下方音高</option><option value="top">顶部音高 · 避开原字幕</option><option value="stack">上下分区 · 完整原片</option><option value="side">左右分屏</option><option value="pip">画中画</option></select>
  <div class="editRow"><button id="attach">替换画面</button><button id="useOriginal">恢复原片</button><input id="pictureFile" type="file" hidden accept="video/*"></div>
  <small id="footage"></small>
  <label><input id="safe" type="checkbox"> 原字幕安全区 · 仅预览</label>
  <div class="editRow"><button id="saveStyle">保存布局</button><button id="loadStyle">应用布局</button></div>
  </div>
  <div id="layerPanel">
    <div class="editRow"><h3 id="layerCount"></h3><button id="quickUndo" hidden title="撤销自动布局">撤销</button><button id="quickArrange">自动布局</button></div>
    <small id="layerHelp">勾选显示，点击名称编辑</small>
    <button id="drawMosaic">＋ 新增打码区域</button>
    <div id="layerList"></div>
    <div id="controls">
    <div class="editRow"><h3 id="propTitle"></h3><button id="toList">↑ 图层列表</button></div>
    <button id="deleteMosaic">删除此打码区域</button>
    <label id="mosaicSize" class="editRow">颗粒大小<input type="range" id="blockSize" min="8" max="96" step="4"><output id="blockValue"></output></label>

    <div class="editRow"><button id="raiseLayer">置顶</button><button id="lowerLayer">置底</button><button id="resetLayer">复位</button></div>
    <label><input type="checkbox" id="snapLayers" checked> 自动对齐吸附 · 按住 Alt 暂停</label>
    <small>拖动移动，拖右下角缩放<span id="ratioHint"> · 锁定比例</span> · Delete 取消勾选</small>
    <div id="layerNumbers"></div>
    <div class="editRow" id="cornerControls">边角<div><button id="roundLayer">圆角</button> <button id="squareLayer">直角</button></div></div>
    <select id="maskStyle"><option value="solid">纯色遮罩</option><option value="blur">局部模糊</option></select>
    <div id="translationSettings"><button id="loadTranslation">导入翻译 LRC / SRT</button><input hidden type="file" accept=".srt,.lrc" id="translationFile"><small id="translationLabel"></small></div>
    <input id="layerText"  maxlength="80" placeholder="输入文字">
    <div id="pictureSettings">
      <select id="fitVideo"><option value="contain">完整显示</option><option value="cover">铺满裁切</option></select>
    </div>
    <label><input id="layerNotes" type="checkbox" checked> 音高块标注音名</label>
    </div>
  </div>`;
  stage.insertAdjacentHTML('beforeend','<div id="subtitleGuide" hidden>原字幕安全区</div><div id="layerOutline" hidden><i></i></div>');
  const outline=$('layerOutline'),guide=$('subtitleGuide'),mode=$('composition');
  const snapLines=['x','y'].map(axis=>{
    const line=document.createElement('div');
    line.className='filmSnapLine '+axis;
    line.hidden=true;
    stage.append(line);
    return line;
  });
  function showAlignment(x,y){
    const [vertical,horizontal]=snapLines;
    vertical.hidden=x==null;horizontal.hidden=y==null;
    if(x!=null)layoutBox(vertical,x,0,0,1);
    if(y!=null)layoutBox(horizontal,0,y,1,0);
  }
  let activeId='pitch';
  const form=tools.parentElement;
  const tabs=document.querySelectorAll('#filmTabs button');
  function panel(id){
    for(const b of tabs)b.setAttribute('aria-pressed',String(b.dataset.panel===id));
    tools.hidden=id==='output';
    for(const section of form.children)if(section!==tools)section.hidden=id!=='output';
    $('layoutPanel').hidden=id!=='layout';
    $('layerPanel').hidden=id!=='layers';
    form.scrollTop=0;
  }
  for(const b of tabs)b.onclick=()=>panel(b.dataset.panel);
  $('toList').onclick=()=>form.scrollTop=0;
  $('quickUndo').onclick=()=>$('undoLayout').click();
  $('quickArrange').onclick=()=>$('autoLayout').click();
  const rows=new Map();
  const labelFor=id=>isMosaic(id)?'打码区域 '+(id.split('-')[1]||1):names[id];
  for(const [title,ids] of [
    ['画面与遮挡',['video','mosaic','mask','text']],
    ['音高与数据',['pitch','stats','distribution','liveNote','keyTempo','spectrum','info']],
    ['字幕与进度',['lyrics','translation','waveform','progress']]
  ]){
    const group=document.createElement('div');
    group.className='layerGroup';
    group.innerHTML='<small>'+title+'</small>';
    for(const id of ids)addRow(group,id);
    $('layerList').append(group);
  }
  function addRow(group,id){
      const row=document.createElement('div');
      row.className='layerRow';
      row.innerHTML='<input type="checkbox" aria-label="显示'+labelFor(id)+'"><button type="button">'+labelFor(id)+'</button>';
      const [check,button]=row.children;
      check.dataset.layer=id;
      check.onchange=()=>toggleLayer(id,check.checked);
      button.onclick=()=>{
        if(id==='video'&&!edit().file){$('pictureFile').click();return}
        marking(false);
        if(edit().mode==='classic')$('autoLayout').click();
        activeId=id;sync();
        form.scrollTop+=$('controls').getBoundingClientRect().top-form.getBoundingClientRect().top-10;
      };
      rows.set(id,{row,check,button});
      group.append(row);
  }
  panel('layers');
  const edit=()=>get().edit,selected=()=>edit().layers.find(l=>l.id===activeId);
  let reader=null,raw=false,thumbs=[],ready=false,drag=null;
  function layoutBox(el,x,y,w,h){
    const r=cv.getBoundingClientRect(),s=stage.getBoundingClientRect();
    const scale=Math.min(r.width/cv.width,r.height/cv.height),W=cv.width*scale,H=cv.height*scale;
    Object.assign(el.style,{left:r.left-s.left+(r.width-W)/2+x*W+'px',top:r.top-s.top+(r.height-H)/2+y*H+'px',width:w*W+'px',height:h*H+'px'});
    return {W,H};
  }
  const fitted=l=>fittedFilmLayer(l,cv.height>cv.width);
  function outlineBox(){
    if(!get()?.edit)return;
    const l=fitted(selected());
    outline.hidden=raw||mode.value==='classic'||!l?.visible||get().playing;
    guide.hidden=raw||mode.value==='classic'||!$('safe').checked;
    if(!guide.hidden)layoutBox(guide,.06,.76,.88,.17);
    if(!outline.hidden)return layoutBox(outline,l.x,l.y,l.w,l.h);
  }
  new ResizeObserver(outlineBox).observe(cv);
  let anchor=null;
  function marking(on){
    anchor=null;
    stage.classList.toggle('marking',on);
    $('drawMosaic').textContent=on?'取消框选 · 请在预览中拖动':'＋ 新增打码区域';
  }
  $('drawMosaic').onclick=()=>{
    pause();
    if(edit().mode==='classic')$('autoLayout').click();
    if(raw){raw=false;sync();rebuild()}
    marking(!stage.classList.contains('marking'));
  };
  function point(e){
    const r=cv.getBoundingClientRect(),k=Math.min(r.width/cv.width,r.height/cv.height);
    return {x:.5+(e.clientX-r.left-r.width/2)/(cv.width*k),
      y:.5+(e.clientY-r.top-r.height/2)/(cv.height*k)};
  }
  stage.addEventListener('pointermove',e=>{
    if(!anchor||anchor.pointer!==e.pointerId)return;
    const p=point(e),x=Music.clamp(p.x,0,1),y=Music.clamp(p.y,0,1);
    anchor.box={x:Math.min(x,anchor.x),y:Math.min(y,anchor.y),w:Math.abs(x-anchor.x),h:Math.abs(y-anchor.y)};
    const b=anchor.box;
    outline.hidden=false;layoutBox(outline,b.x,b.y,b.w,b.h);
  });
  stage.addEventListener('pointercancel',()=>{marking(false);outlineBox()});
  stage.addEventListener('pointerup',e=>{
    if(!anchor||anchor.pointer!==e.pointerId)return;
    const box=anchor.box;
    marking(false);
    if(!box||box.w<.01||box.h<.01){outlineBox();toast('请拖动框选更大的区域');return}
    edit().beforeAuto=null;
    choose(addMosaic(edit().layers,box));
  });
  stage.addEventListener('pointerdown',e=>{
    if(stage.classList.contains('marking')){
      const p=point(e);
      if(p.x<0||p.y<0||p.x>1||p.y>1)return;
      anchor={...p,pointer:e.pointerId};
      stage.setPointerCapture(e.pointerId);return;
    }
    if(raw||!get()||get().playing||mode.value==='classic'||outline.contains(e.target))return;
    const {x,y}=point(e);
    const hit=edit().layers.slice().reverse().map(fitted).find(l=>l.visible&&x>=l.x&&x<=l.x+l.w&&y>=l.y&&y<=l.y+l.h
      &&(l.id!=='lyrics'||$('filmLyrics').checked));
    if(hit){activeId=hit.id;sync()}
  });
  outline.onpointerdown=e=>{
    const {W,H}=outlineBox();
    drag={W,H,x:e.clientX,y:e.clientY,l:{...fitted(selected())},resize:e.target!==outline};
    const peers=edit().layers.filter(l=>l.visible&&l.id!==activeId).map(fitted);
    drag.horizontal=peers.map(l=>[l.x,l.w]);
    drag.vertical=peers.map(l=>[l.y,l.h]);
    outline.setPointerCapture(e.pointerId);
  };
  outline.onpointermove=e=>{
    if(!drag)return;
    const {W,H,x,y,l,resize}=drag,L=selected(),dx=(e.clientX-x)/W,dy=(e.clientY-y)/H;
    const snap=$('snapLayers').checked&&!e.altKey;
    if(resize){
      const size=resizeFilmLayer(l,dx,dy,W,H);
      const {w,h,xLine,yLine}=snap?snapFilmResize(drag,size):size;
      Object.assign(L,{x:l.x,y:l.y,w,h});
      showAlignment(xLine,yLine);
    }else{
      L.w=l.w;L.h=l.h;
      if(snap){
        const a=snapFilmAxis(l.x+dx,l.w,W,drag.horizontal);
        const b=snapFilmAxis(l.y+dy,l.h,H,drag.vertical);
        L.x=a.position;L.y=b.position;
        showAlignment(a.line,b.line);
      }else{
        L.x=Music.clamp(l.x+dx,0,1-l.w);L.y=Music.clamp(l.y+dy,0,1-l.h);
        showAlignment();
      }
    }
    sync();draw();
  };
  outline.onlostpointercapture=()=>{drag=null;showAlignment()};
  function sync(){
    const ed=edit(),l=selected();
    $('ratioHint').hidden=fitted(l)===l;
    mode.value=ed.mode;
    $('undoLayout').disabled=!ed.beforeAuto;
    $('autoLayout').disabled=!!ed.file&&!ready;
    $('controls').hidden=ed.mode==='classic';
    const classic=ed.mode==='classic';
    for(const [id,{row}] of rows){
      if(!ed.layers.some(l=>l.id===id)){row.remove();rows.delete(id)}
    }
    for(const {id} of ed.layers){
      if(isMosaic(id)&&!rows.has(id))addRow(rows.get('mosaic').row.parentElement,id);
    }
    let count=0;
    for(const layer of ed.layers){
      const {id}=layer,{row,check,button}=rows.get(id);
      const unavailable=(id==='video'&&!ed.file)||(id==='lyrics'&&!get().lyric.lines.length);
      check.disabled=unavailable;
      check.checked=!unavailable&&(id!=='translation'||!!ed.translation)&&(classic?['info','pitch','stats','distribution'].includes(id)||(id==='lyrics'&&$('filmLyrics').checked):layer.visible);
      if(check.checked)count++;
      button.setAttribute('aria-pressed',String(!classic&&id===activeId));
      row.title=unavailable?(id==='video'?'在构图中添加原片':'请先导入歌词'):labelFor(id)+' · 点击名称编辑';
    }
    $('layerCount').textContent='已启用 '+count+' / '+rows.size;
    $('layerHelp').textContent=classic?'经典模式 · 勾选或编辑将切换到自由布局':'勾选显示，点击名称编辑';
    $('propTitle').textContent=labelFor(l.id)+(l.visible?'':' · 已隐藏');
    $('quickUndo').hidden=!ed.beforeAuto;
    $('quickArrange').disabled=$('autoLayout').disabled;
    $('drawMosaic').disabled=classic&&$('autoLayout').disabled;
    $('deleteMosaic').hidden=!isMosaic(l.id);
    $('layerNotes').parentElement.hidden=l.id!=='pitch';
    const round=l.rounded??['pitch','stats','distribution','info','liveNote','keyTempo'].includes(l.id);
    $('roundLayer').setAttribute('aria-pressed',round);
    $('squareLayer').setAttribute('aria-pressed',!round);
    $('translationSettings').hidden=l.id!=='translation';
    $('translationLabel').textContent=ed.translationName||'';
    $('mosaicSize').hidden=!isMosaic(l.id);
    $('layerNumbers').hidden=isMosaic(l.id);
    $('blockSize').value=l.block||32;
    paintSlider($('blockSize'));
    $('maskStyle').hidden=l.id!=='mask';$('maskStyle').value=l.effect||'solid';
    $('layerText').hidden=l.id!=='text';$('layerText').value=l.content||'';
    $('pictureSettings').hidden=l.id!=='video';$('fitVideo').value=l.fit||'contain';
    for(const input of tools.querySelectorAll('[data-param]')){
      if(l[input.dataset.param]==null)continue;
      input.value=Math.round(l[input.dataset.param]*100);
      paintSlider(input);
    }
    $('layerRaw').hidden=!reader;
    $('layerRaw').textContent=raw?'返回合成':'对照原片';
    $('undoClip').disabled=!ed.history.length;
    $('cutsHint').textContent=ed.parts.filter(p=>p.keep).length+' 段保留';
    outlineBox();
  }
  for(const [key,label,max] of [['alpha','不透明度',100],['light','亮度',100],['zoom','缩放',300],['panX','水平取景',100],['panY','垂直取景',100]]){
    $(key==='alpha'?'layerNumbers':'pictureSettings').insertAdjacentHTML('beforeend','<label class="editRow">'+label+'<input type="range" data-param="'+key+'" min="'+(key==='zoom'?100:0)+'" max="'+max+'"><output></output></label>');
  }
  function paintSlider(input){
    const amount=(input.valueAsNumber-Number(input.min))/(Number(input.max)-Number(input.min));
    input.style.setProperty('--percent',(amount*100)+'%');
    const label=input.value+(input.dataset.param?'%':'');
    input.nextElementSibling.textContent=label;
    input.setAttribute('aria-valuetext',label);
  }
  tools.oninput=e=>{
    e.stopPropagation();
    const key=e.target.dataset.param;
    if(key){paintSlider(e.target);selected()[key]=+e.target.value/100;draw()}
  };
  $('blockSize').oninput=e=>{
    selected().block=+e.target.value;
    paintSlider(e.target);draw();
  };
  $('maskStyle').onchange=e=>{selected().effect=e.target.value;draw()};
  $('loadTranslation').onclick=()=>$('translationFile').click();
  $('translationFile').onchange=async e=>{
    const file=e.target.files[0],item=get(),ed=edit();e.target.value='';
    if(!file)return;
    try{
      const lines=await lyrics.readTimed(file);
      if(!lines.length)throw Error('未识别到带时间的字幕');
      if(get()!==item||ed!==item.edit)return;
      ed.translation=lines;ed.translationName=file.name;
      ed.layers.find(l=>l.id==='translation').visible=true;
      sync();rebuild();
    }catch(err){toast(err.message)}
  };
  $('layerText').oninput=e=>{selected().content=e.target.value;draw()};
  $('fitVideo').onchange=e=>{selected().fit=e.target.value;draw()};
  $('safe').onchange=outlineBox;
  $('layerNotes').onchange=()=>{edit().labels=$('layerNotes').checked;rebuild()};
  for(const rounded of [true,false]){
    $(rounded?'roundLayer':'squareLayer').onclick=()=>{
      const layer=selected();
      layer.rounded=rounded;
      if(rounded&&(isMosaic(layer.id)||layer.id==='mask'))toast('圆角会露出四角，请检查遮挡范围');
      sync();rebuild();
    };
  }
  function choose(id='pitch'){

    activeId=id;sync();rebuild();
  }

  $('autoLayout').onclick=()=>{
    pause();marking(false);raw=false;
    const ed=edit(),aspect=ready?reader.v.videoWidth/reader.v.videoHeight:0;
    const layers=structuredClone(ed.layers);
    if(ed.mode==='classic'){
      for(const l of layers)l.visible=['info','pitch','stats','distribution'].includes(l.id)||
        (l.id==='lyrics'&&$('filmLyrics').checked);
    }
    autoFilmLayout(layers,get().layout==='tall',aspect);
    if(ed.mode!=='arranged'||JSON.stringify(ed.layers)!==JSON.stringify(layers))
      ed.beforeAuto={mode:ed.mode,layers:ed.layers,selected:activeId};
    ed.layers=layers;ed.mode='arranged';
    choose(layers.find(l=>l.id==='pitch'&&l.visible)?.id||activeId);
    toast(layers.some(l=>l.visible&&(isMosaic(l.id)||l.id==='mask'))?
      '已保留遮挡区域和原片位置，请复核画面':'已自动排版，可拖动微调');
  };
  $('undoLayout').onclick=()=>{
    const ed=edit(),old=ed.beforeAuto;
    if(!old)return;
    pause();marking(false);raw=false;
    ed.layers=old.layers;ed.mode=old.mode;ed.beforeAuto=null;
    choose(old.selected);
  };
  $('filmSpec').addEventListener('input',()=>{
    if($('filmSpec').checked){edit().layers.find(l=>l.id==='spectrum').visible=false;sync()}
  });
  $('filmLyrics').addEventListener('input',()=>{if(get()?.edit)edit().layers.find(l=>l.id==='lyrics').visible=$('filmLyrics').checked;sync()});
  mode.onchange=()=>{
    marking(false);
    const old=edit().layers;
    const classic=edit().mode==='classic';
    raw=false;edit().beforeAuto=null;edit().mode=mode.value;
    edit().layers=filmLayout(mode.value).map(l=>{
      const prior=old.find(p=>p.id===l.id);
      if(l.id==='mosaic'||l.id==='mask')return prior;
      if(classic)return l;
      return {...prior,x:l.x,y:l.y,w:l.w,h:l.h,...(l.id==='video'?{fit:l.fit}:{})};
    });
    edit().layers.push(...old.filter(l=>l.id.startsWith('mosaic-')));
    edit().layers.find(l=>l.id==='lyrics').visible=$('filmLyrics').checked;
    choose();
  };
  function toggleLayer(id,visible){
    if(edit().mode==='classic')$('autoLayout').click();
    if(raw)raw=false;
    activeId=id;
    const l=selected();
    if(visible&&id==='translation'&&!edit().translation){
      sync();$('translationFile').click();return;
    }
    if(visible&&id==='mosaic'&&!l.drawn){
      pause();sync();marking(true);return;
    }
    l.visible=visible;
    if(l.id==='spectrum'&&l.visible)$('filmSpec').checked=false;
    if(l.id==='lyrics')$('filmLyrics').checked=l.visible;
    sync();rebuild();
    if(visible&&id==='text')$('layerText').select();
    marking(false);
  }
  $('deleteMosaic').onclick=()=>{
    marking(false);
    const ed=edit(),ls=ed.layers;
    ed.beforeAuto=null;
    ls.splice(ls.indexOf(selected()),1);
    const remaining=ls.filter(l=>isMosaic(l.id));
    if(!remaining.length)ls.push(filmLayout('stack').find(l=>l.id==='mosaic'));
    remaining.forEach((l,i)=>l.id=i?'mosaic-'+(i+1):'mosaic');
    choose(remaining.length?'mosaic':'pitch');
  };
  $('resetLayer').onclick=()=>{
    const layer=selected(),{x,y,w,h,alpha}=filmLayout(mode.value).find(l=>l.id===(isMosaic(activeId)?'mosaic':activeId));
    Object.assign(layer,{x,y,w,h,alpha});sync();draw();
  };
  for(const id of ['raiseLayer','lowerLayer'])$(id).onclick=()=>{
    const l=selected(),ls=edit().layers;ls.splice(ls.indexOf(l),1);
    if(id==='raiseLayer')ls.push(l);else ls.unshift(l);
    choose(l.id);
  };
  const styleKey=()=>'phonalyze-layout-v1-'+get().layout;
  $('saveStyle').onclick=()=>{
    try{localStorage.setItem(styleKey(),JSON.stringify({mode:mode.value,layers:edit().layers,labels:$('layerNotes').checked}));toast('已保存当前画幅的布局')}catch{toast('布局保存失败')}
  };
  $('loadStyle').onclick=()=>{
    try{
      const data=JSON.parse(localStorage.getItem(styleKey()));
      if(data?.layers&&!data.layers.some(l=>l.id==='mosaic'))
        data.layers.push(filmLayout(data.mode).find(l=>l.id==='mosaic'));
      // Split the former combined meter in older saved layouts.
      const meter=data?.layers?.find(l=>l.id==='stats');
      if(meter&&!data.layers.some(l=>l.id==='distribution')){
        const chart={...meter,id:'distribution'};
        if(get().layout==='tall'){
          meter.w*=425/984;chart.x+=meter.w;chart.w-=meter.w;
        }else{
          meter.h*=350/606;chart.y+=meter.h;chart.h-=meter.h;
        }
        data.layers.splice(data.layers.indexOf(meter)+1,0,chart);
      }
      for(const l of filmLayout('stack')){
        if(data?.layers&&!data.layers.some(old=>old.id===l.id))data.layers.push({...l,visible:false});
      }
      if(!data||!Object.keys(names).every(id=>data.layers.some(l=>l.id===id)))throw Error();
      $('layerNotes').checked=edit().labels=data.labels??true;
      for(const l of data.layers)if(isMosaic(l.id)&&l.drawn==null)l.drawn=true;
      edit().beforeAuto=null;edit().layers=data.layers;edit().mode=data.mode;
      $('filmLyrics').checked=!!get().lyric.lines.length&&data.layers.find(l=>l.id==='lyrics').visible;
      choose();
    }catch{toast('当前画幅没有可用布局')}
  };
  function current(){
    const t=get().t;
    return edit().parts.find(p=>p.a<=t&&t<p.b)||edit().parts.at(-1);
  }
  function change(fn){
    pause();const ed=edit(),before=structuredClone(ed.parts);
    fn(ed.parts,current());
    if(!keptParts(bounds(),ed).length){ed.parts=before;toast('至少保留一个片段');return}
    if(JSON.stringify(ed.parts)!==JSON.stringify(before))ed.history.push(before);
    sync();rebuild();
  }
  $('splitClip').onclick=()=>change((ps,p)=>{
    const t=get().t;
    if(!p.keep||Math.min(t-p.a,p.b-t)<.1)return toast('请在保留片段内部切分');
    ps.splice(ps.indexOf(p),1,{...p,b:t},{...p,a:t});
  });
  $('cutClip').onclick=()=>change((ps,p)=>p.keep=false);
  $('undoClip').onclick=()=>{pause();edit().parts=edit().history.pop();sync();rebuild()};
  function close(){
    marking(false);reader?.close();reader=null;ready=false;raw=false;
    thumbs=[];
  }
  async function attach(file){
    close();
    $('footage').textContent=file?file.name+' · 使用当前歌曲音轨，短片末帧延续':'可关联本地视频，使用当前歌曲音轨';
    if(!file)return;
    if(file===edit().original)$('footage').textContent=file.name+' · 跟随原片音轨';
    const r=reader=filmReader(file);
    try{
      await r.ready;
      if(reader!==r)return;
      ready=true;
      r.v.onseeked=()=>{if(get()&&!get().playing)draw()};
      sync();draw();
      const strip=filmReader(file);
      try{
        for(let i=0;i<14&&reader===r;i++){
          const im=await strip.frame(get().song.duration*(i+.5)/14);
          if(reader!==r){im.close();break}
          const tile=document.createElement('canvas');tile.width=160;tile.height=90;
          tile.getContext('2d').drawImage(im,0,0,160,90);im.close();
          thumbs.push(tile);draw();
        }
      }finally{strip.close()}
    }catch(e){if(reader===r){toast(e.message);if(!ready){close();sync()}}}
  }
  function reset(saved,safe=false){
    close();panel('layers');
    const item=get(),song=item.song;
    const file=song.video||/^(MP4|WEBM|MOV|M4V)$/i.test(song.format)?song.original:null;
    const initial=file?'stack':'classic';
    item.edit=saved||{file,original:file,mode:initial,layers:filmLayout(initial),history:[],parts:[{a:0,b:song.duration,keep:true}]};
    if(!saved&&file)$('filmLyrics').checked=false;
    item.edit.layers.find(l=>l.id==='lyrics').visible=$('filmLyrics').checked;
    $('layerNotes').checked=item.edit.labels??true;
    $('safe').checked=safe;
    attach(item.edit.file);choose();
  }
  $('layerImport').onclick=()=>$('file').click();
  $('attach').onclick=()=>$('pictureFile').click();
  function replace(file){
    pause();edit().file=file;
    edit().layers.find(l=>l.id==='video').visible=!!file;
    if(file&&edit().mode==='classic'){mode.value='stack';mode.onchange()}
    attach(file);sync();rebuild();
  }
  $('pictureFile').onchange=e=>{if(e.target.files[0])replace(e.target.files[0]);e.target.value=''};
  $('useOriginal').onclick=()=>replace(edit().original);
  $('layerRaw').onclick=()=>{marking(false);raw=!raw;sync();rebuild()};
  function image(t){
    outlineBox();
    if(!ready)return null;
    const v=reader.v,target=Math.min(t,Math.max(0,v.duration-.001));
    if(!v.seeking&&Math.abs(v.currentTime-target)>(get().playing?.095:.003))v.currentTime=target;
    if(get().playing&&v.paused&&target<v.duration-.04)v.play().catch(()=>{});
    if(!get().playing&&!v.paused)v.pause();
    return v.readyState>=2?v:null;
  }
  function timeline(c,w,h,x){
    for(let i=0;i<thumbs.length;i++)c.drawImage(thumbs[i],i*w/14,0,w/14+1,h*.45);
    const [a,b]=bounds().map(x);
    for(const p of edit().parts){
      if(!p.keep){c.fillStyle=Theme.current.bg+'db';c.fillRect(x(p.a),0,x(p.b)-x(p.a),h)}
      if(p.a){c.fillStyle=Theme.current.take;c.fillRect(x(p.a)-1,0,2,h)}
    }
    c.fillStyle=Theme.current.accent;
    for(const edge of [a,b])c.fillRect(Music.clamp(edge-3,0,w-6),0,6,h);
  }
  function applyStyle(safe){
    raw=false;marking(false);
    $('safe').checked=safe;
    $('layerNotes').checked=edit().labels??true;
    choose();
  }
  function hideSelected(){
    if(!get()?.edit||raw||mode.value==='classic'||drag||stage.classList.contains('marking')||!selected()?.visible)return;
    toggleLayer(activeId,false);
  }
  return {reset,close,image,timeline,sync,applyStyle,hideSelected,get raw(){return raw},get ready(){return ready}};
}
if(typeof module!=='undefined')module.exports={addMosaic,autoFilmLayout,filmLayout,keptParts,fittedFilmLayer,resizeFilmLayer,snapFilmAxis,snapFilmResize};
