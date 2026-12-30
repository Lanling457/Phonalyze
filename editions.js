// Workspace-specific instruments. Keep a single set of controls and never
// detach the media element (doing so resets playback in WebView2).
function createEditions(s,lyrics,seek){
  const $=id=>document.getElementById(id);
  const editor=document.querySelector('.editor'),summary=document.querySelector('.summary');
  const motion=createEditionMotion(s);
  const root=document.documentElement;
  document.addEventListener('pointerdown',()=>root.removeAttribute('data-keyboard-nav'),true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Tab')root.setAttribute('data-keyboard-nav','');
  },true);
  const map=$('scoreMap'),bars=$('overtones'),lines=$('folioLines');
  const gallery=matchMedia('(min-width:1100px) and (min-height:620px)');
  const metrics=summary.querySelector('.metrics'),insights=$('insights');
  const wideFilm=matchMedia('(min-width:1440px) and (min-height:760px)');
  const wide=matchMedia('(min-width:1220px) and (min-height:700px)');
  const rack=matchMedia('(min-width:1080px) and (min-height:650px)');
  const homes=new Map();
  function dock(el,slot){
    if(!homes.has(el)){
      const marker=document.createComment('dock');
      el.before(marker);
      homes.set(el,marker);
    }
    if(slot){
      if(el.parentElement!==slot)slot.append(el);
    }else if(el.previousSibling!==homes.get(el))homes.get(el).after(el);
  }
  function layout(){
    const body=document.body,p=Theme.current;
    const regular=!body.matches('.filming,.focus,.listening');
    const ti=regular && rack.matches && !editor.hidden && p.style==='titanium';
    const folio=(regular||wideFilm.matches&&body.classList.contains('filming')) && gallery.matches && p.style==='chromatic';
    const glass=regular && wide.matches && !editor.hidden && p.style==='aurora';
    body.classList.toggle('aurora',glass);
    body.classList.toggle('rack',ti);
    body.classList.toggle('gallery',folio);
    dock($('stems'),ti?$('rackBus'):folio&&regular?$('folioBus'):null);
    dock($('practice'),glass?$('auroraPractice'):null);
    dock(metrics,glass?$('auroraReadout'):null);
    dock(bars,folio?$('folioHarmonics'):glass?$('auroraReadout'):null);
    for(const control of [document.querySelector('.legend'),$('spectrum'),$('overview')]){
      dock(control,ti?$('switches'):null);
    }
    if(s.track&&!s.live)draw();
  }
  const changes=new MutationObserver(layout);
  changes.observe(editor,{attributes:true,attributeFilter:['hidden']});
  changes.observe(document.body,{attributes:true,attributeFilter:['class']});
  changes.observe($('lyricStrip'),{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('appearancechange',layout);
  for(const mq of [gallery,rack,wide,wideFilm])mq.addEventListener('change',layout);

  // Auxiliary rotary controls delegate to the original sliders, including
  // keyboard accessibility, confidence filtering, persistence and mute logic.
  const knobs=[['minConfidence','置信度'],['zoom','缩放'],['volume','音量']].map(([id,name])=>{
    const source=$(id),label=document.createElement('label');
    label.innerHTML='<span>'+name+'</span><i></i><output></output><input type="range" min="0" max="100">';
    const knob=label.querySelector('input'),out=label.querySelector('output');
    knob.setAttribute('aria-label',name+'旋钮');
    label.title=name+' · 按住左键绕旋钮转动，顺时针增加，也可用方向键调节';
    const face=label.querySelector('i');
    let drag=null;
    function angle(e){
      const x=e.clientX-drag.x,y=e.clientY-drag.y;
      return x*x+y*y<16?null:Math.atan2(y,x);
    }
    knob.onpointerdown=e=>{
      if(e.button!==0||drag)return;
      e.preventDefault();
      knob.focus({preventScroll:true});
      const r=face.getBoundingClientRect();
      drag={id:e.pointerId,x:r.left+r.width/2,y:r.top+r.height/2,value:+knob.value,start:knob.value};
      drag.angle=angle(e);
      knob.setPointerCapture(e.pointerId);
      label.classList.add('turning');
    };
    knob.onpointermove=e=>{
      if(drag?.id!==e.pointerId)return;
      const prev=drag.angle,next=drag.angle=angle(e);
      if(prev===null||next===null)return;
      // Use the shortest arc across the -π / +π seam.
      const delta=Math.atan2(Math.sin(next-prev),Math.cos(next-prev));
      drag.value=Music.clamp(drag.value+delta*100/(1.5*Math.PI),0,100);
      if(Math.round(drag.value)!==+knob.value){
        knob.value=Math.round(drag.value);
        knob.dispatchEvent(new Event('input',{bubbles:true}));
      }
    };
    knob.onlostpointercapture=()=>{
      if(!drag)return;
      const changed=drag.start!==knob.value;
      drag=null;
      label.classList.remove('turning');
      if(changed)knob.dispatchEvent(new Event('change',{bubbles:true}));
    };
    $('encoders').append(label);
    function sync(){
      const v=source.value;
      if(out.value===v+'%')return;
      knob.value=v;out.value=v+'%';
      label.style.setProperty('--angle',(Number(v)*2.7-135)+'deg');
    }
    knob.oninput=()=>{source.value=knob.value;source.dispatchEvent(new Event('input'));sync()};
    knob.onchange=()=>source.dispatchEvent(new Event('change'));
    source.addEventListener('input',sync);
    sync();
    return sync;
  });
  let cache;
  function overview(){
    const w=map.clientWidth,h=map.clientHeight,t=s.track;
    if(!w||!h||!t.duration||!s.camera)return;
    const p=Theme.current,scale=Math.min(devicePixelRatio||1,2);
    const key=[Theme.revision,w,h,scale,t.notes.length,t.duration].join(':');
    if(cache?.key!==key||cache.notes!==t.notes){
      const layer=document.createElement('canvas');
      layer.width=map.width=Math.round(w*scale);
      layer.height=map.height=Math.round(h*scale);
      const c=layer.getContext('2d');
      c.scale(scale,scale);
      const low=t.low,range=Math.max(1,t.high-low);
      for(const b of t.notes){
        const x=b.start*w/t.duration,len=Math.max(1,(b.end-b.start)*w/t.duration-.8);
        const v=(b.n-low)/range;
        const size=p.multi?(h-8)*(.48+.52*v):2.3;
        const y=p.multi?(h-size)/2:4+(1-v)*(h-10);
        c.fillStyle=p.multi?p.notes[b.n%12]+'ac':p.accent+'ac';
        c.beginPath();c.roundRect(x,y,len,size,p.multi?2:1);c.fill();
      }
      cache={key,notes:t.notes,layer};
    }
    const c=map.getContext('2d');
    c.setTransform(scale,0,0,scale,0,0);
    c.clearRect(0,0,w,h);c.drawImage(cache.layer,0,0,w,h);
    const l=w*s.camera.start/t.duration,width=w*s.camera.span/t.duration;
    const block=Music.at(t,s.t)?.block;
    if(block&&s.t>=block.start&&s.t<=block.end){
      const x=block.start*w/t.duration,len=Math.max(2,(block.end-block.start)*w/t.duration);
      c.fillStyle=p.multi?p.notes[block.n%12]:p.signal;
      c.fillRect(x,3,len,h-6);
    }
    if(s.a!=null&&s.b!=null){
      const a=w*s.a/t.duration,b=w*s.b/t.duration;
      c.fillStyle=p.take+'22';c.fillRect(a,0,b-a,h);
      c.fillStyle=p.take;c.fillRect(a,0,1.5,h);c.fillRect(b-1.5,0,1.5,h);
    }
    c.fillStyle=p.cursor+'12';c.fillRect(l,1,width,h-2);
    c.strokeStyle=p.light?p.fg:p.style==='titanium'?p.gold:p.signal;
    c.strokeRect(l+.5,2.5,Math.max(1,width-1),h-5);
    c.fillStyle=p.cursor;c.fillRect(w*s.t/t.duration-1,0,2,h);
  }
  function locate(e){
    const r=map.getBoundingClientRect();
    if(!s.live&&r.width)seek((e.clientX-r.left)/r.width*s.track.duration);
  }
  map.onpointerdown=e=>{if(e.button===0){map.setPointerCapture(e.pointerId);locate(e)}};
  map.onpointermove=e=>{if(map.hasPointerCapture(e.pointerId))locate(e)};
  new ResizeObserver(()=>{if(s.track&&!s.live)overview()}).observe(map);

  const stems=Array.from($('stems').children);
  let lastMeterTick,lastVoice;
  function levels(){
    const {samples,voice,sampleRate}=s.track,tick=Math.round(s.t*25);
    if(lastVoice!==voice){lastMeterTick=null;lastVoice=voice}
    if(!voice||!samples||lastMeterTick===tick)return;
    lastMeterTick=tick;
    const start=Math.max(0,Math.round(s.t*sampleRate)-512),end=Math.min(start+1024,samples.length);
    const peaks=[0,0,0];
    for(let i=start;i<end;i++){
      const a=samples[i],b=voice[i]||0;
      peaks[0]=Math.max(peaks[0],Math.abs(a));
      peaks[1]=Math.max(peaks[1],Math.abs(b));
      peaks[2]=Math.max(peaks[2],Math.abs(a-b));
    }
    stems.forEach((el,i)=>{
      const db=20*Math.log10(peaks[i]||1e-6);
      const amount=Music.clamp(1+db/50,0,1);
      el.style.setProperty('--level',amount*100+'%');
      el.style.setProperty('--amplitude',Math.max(.12,amount));
    });
  }
  let lastSample,lastData,lastTheme;
  function harmonics(){
    if(!bars.clientWidth)return;
    const t=s.track,p=Theme.current;
    const tick=Math.round(s.t*24);
    if(lastData===t.notes&&lastSample===tick&&lastTheme===Theme.revision)return;
    lastSample=tick;lastData=t.notes;lastTheme=Theme.revision;
    const f=Music.at(t,s.t),data=t.voice||t.samples,rate=t.sampleRate;
    const start=Math.round(s.t*rate)-512;
    const levels=[];
    for(let k=1;k<=6;k++){
      let a=0,b=0,energy=0;
      if(f?.value&&data&&f.hz*k<rate/2){
        // Goertzel magnitude at the fundamental and its first five overtones.
        const coeff=2*Math.cos(2*Math.PI*f.hz*k/rate);
        for(let i=0;i<1024;i++){
          const x=(data[start+i]||0)*(1-Math.abs(i-512)/512);
          const v=x+coeff*a-b;b=a;a=v;
        }
        energy=Math.max(0,a*a+b*b-coeff*a*b);
      }
      levels.push(energy);
    }
    const max=Math.max(.01,...levels);
    bars.querySelectorAll('i').forEach((bar,i)=>{
      bar.style.height=(5+95*(levels[i]/max)**.25)+'%';
      bar.style.backgroundColor=p.multi?p.notes[i*2]:'';
    });
  }
  let lastLines,lastIndex,lastDelay,lastAnchor;
  function lyricRail(){
    if(!lines.clientWidth)return;
    const {lines:all,delay,index,anchor}=lyrics.snapshot();
    if(all!==lastLines||lastIndex!==index||lastDelay!==delay||anchor!==lastAnchor){
      // Retain overlapping rows, measure only on a line change and move each
      // row from its previous screen position to the new one.
      const same=all===lastLines&&lastDelay===delay;
      const slide=same&&Math.abs(anchor-lastAnchor)<=1&&!motion.reduced;
      const before=new Map(),rows=new Map();
      if(same)for(const row of lines.children){
        rows.set(+row.dataset.index,row);
        if(slide)before.set(row,row.getBoundingClientRect());
      }
      lastLines=all;lastIndex=index;lastDelay=delay;lastAnchor=anchor;
      const first=Math.max(0,anchor-3),end=Math.min(all.length,anchor+5);
      for(const el of [...lines.children]){
        if(!same||+el.dataset.index<first||+el.dataset.index>=end)el.remove();
      }
      let at=0;
      for(let i=first;i<end;i++){
        const l=all[i];
        if(!l.text.trim())continue;
        let btn=rows.get(i);
        if(!btn){
          btn=document.createElement('button');
          btn.dataset.index=i;
          const stamp=document.createElement('time');
          stamp.textContent=Music.time((l.start+delay)/1000);
          btn.append(stamp,document.createTextNode(l.text));
          btn.onclick=()=>seek((l.start+delay)/1000);
          lines.insertBefore(btn,lines.children[at]||null);
        }
        at++;
        if(i===index)btn.setAttribute('aria-current','true');
        else btn.removeAttribute('aria-current');
        btn.getAnimations().filter(a=>a.id==='lyric-shift').forEach(a=>a.cancel());
      }
      const current=lines.querySelector('[aria-current]')||lines.querySelector('[data-index="'+anchor+'"]');
      lines.scrollTop=current?current.offsetTop-(lines.clientHeight-current.offsetHeight)/2:0;
      if(slide){
        for(const el of lines.children){
          const from=before.get(el),to=el.getBoundingClientRect();
          const initial=from?{translate:(from.x-to.x)+'px '+(from.y-to.y)+'px'}:{opacity:0};
          el.animate([initial,{translate:'0 0',opacity:1}],{id:'lyric-shift',duration:320,easing:'cubic-bezier(.22,1,.36,1)'});
        }
      }
    }
    const l=all[index];
    if(l){
      const end=Math.min(l.end,all[index+1]?.start??Infinity,s.track.duration*1000-delay);
      lines.style.setProperty('--progress',Music.clamp((s.t*1000-delay-l.start)/Math.max(1,end-l.start),0,1));
    }
  }
  $('folioEdit').onclick=()=>$('lyOpen').click();
  const clock=$('deckClock').querySelector('time'),range=document.querySelector('.folio-range strong');
  function draw(){
    overview();harmonics();
    const rackVisible=document.body.classList.contains('rack');
    if(rackVisible||Theme.current.style==='aurora')levels();
    else lastVoice=null;
    if(rackVisible){
      for(const sync of knobs)sync();
      clock.textContent=Music.time(s.t);
    }
    if(document.body.classList.contains('gallery')){
      const key=$('keyName').textContent;
      if($('folioTitle').textContent!==s.track.name)$('folioTitle').textContent=s.track.name;
      if($('folioKey').textContent!==key)$('folioKey').textContent=key;
      if(range.textContent!==$('compass').textContent)range.textContent=$('compass').textContent;
      lyricRail();
    }
  }
  function meter(n,cents){
    const p=Theme.current;
    motion.tune(n,cents);
    summary.classList.toggle('unvoiced',!n);
    const color=n?p.labels[Math.round(n)%12]:p.muted;
    $('note').style.color=color;
    if(!insights.hidden)insights.style.setProperty('--signal',n?color:p.signal);
  }
  layout();
  return {draw,meter,frame:motion.frame,syncVolume:knobs[2]};
}
