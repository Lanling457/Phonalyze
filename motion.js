// Model only the physical indicators. Pitch, confidence, timestamps and audio
// remain on the original analysis and media clocks.
function advanceMeter(m,dt,style,playing){
  const reelTarget=playing&&style==='titanium'?155:0;
  // Bounded substeps keep the needle stable on slower displays.
  const steps=Math.max(1,Math.ceil(dt*120)),h=dt/steps;
  for(let i=0;i<steps;i++){
    if(style==='chromatic'){
      m.cents+=(m.target-m.cents)*(1-Math.exp(-12*h));
      m.v=0;
    }else{
      const [k,d]=style==='titanium'?[145,14]:[150,17];
      m.v+=((m.target-m.cents)*k-m.v*d)*h;
      m.cents+=m.v*h;
    }
  }
  if(Math.abs(m.cents-m.target)<.025&&Math.abs(m.v)<.25){
    m.cents=m.target;m.v=0;
  }
  const decay=Math.exp(-6*dt),residual=m.speed-reelTarget;
  m.wheel=(m.wheel+reelTarget*dt+residual*(1-decay)/6)%360;
  m.speed=reelTarget+residual*decay;
  if(Math.abs(m.speed)<.4)m.speed=0;
  if(playing)m.strobe=(m.strobe+(m.target*3.8+12)*dt)%360;
}

// Measure actual button widths, including localized stem names. A pseudo-element
// leaves the stem container's existing click handling and children intact.
function slidingSelection(host){
  let previous;
  function sync(){
    const selected=host.querySelector('button[aria-pressed=true]');
    if(!selected?.offsetWidth){
      host.removeAttribute('data-slide');
      host.setAttribute('data-empty','');
      host.style.setProperty('--pill-width','0px');
      previous=null;
      return;
    }
    host.removeAttribute('data-empty');
    const moving=previous&&previous!==selected;
    host.toggleAttribute('data-slide',!!moving);
    host.style.setProperty('--pill-x',selected.offsetLeft+'px');
    host.style.setProperty('--pill-width',selected.offsetWidth+'px');
    previous=selected;
  }
  const observer=new ResizeObserver(sync);
  for(const el of [host,...host.querySelectorAll('button')])observer.observe(el);
  new MutationObserver(sync).observe(host,{subtree:true,attributes:true,attributeFilter:['aria-pressed']});
  sync();
}

function createEditionMotion(s){
  const $=id=>document.getElementById(id);
  const audio=$('media'),gauge=$('gauge').firstElementChild;
  const pointer=document.querySelector('.coil div'),wheel=$('reel').querySelector('svg');
  const arc=$('centArc'),dot=$('centDot'),strobe=$('strobe');
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const state=s.motion={animated:false,jump:true,dt:0,now:0};
  const m={target:0,cents:0,v:0,speed:0,wheel:0,strobe:0};
  let lastTime,prevTheme,prevNotes,lastUpdate=0,settleId=0;
  slidingSelection(document.querySelector('.header-row nav'));
  slidingSelection($('stems'));
  for(const id of ['reel','vinyl'])$(id).onclick=()=>$('play').click();

  function frame(){
    const now=performance.now(),elapsed=(now-state.now)/1000;
    state.dt=Math.min(.06,elapsed);
    state.now=now;
    state.animated=!reduce.matches&&!document.hidden&&(s.live||(!audio.paused&&!audio.seeking));
    state.jump=prevTheme!==Theme.revision||prevNotes!==s.track.notes||elapsed>.25||
      s.t<lastTime||Math.abs(s.t-lastTime)>.24||audio.seeking;
    lastTime=s.t;prevTheme=Theme.revision;prevNotes=s.track.notes;
  }
  function update(now,reset=false){
    const style=Theme.current.style;
    const dt=Math.min(.06,Math.max(0,(now-lastUpdate)/1000));
    lastUpdate=now;
    if(reduce.matches||reset){
      m.cents=m.target;m.v=0;
      if(reduce.matches)m.speed=0;
    }
    const moving=!audio.paused&&!document.hidden;
    if(!reduce.matches)advanceMeter(m,dt,style,moving||s.live);
    const cents=Music.clamp(m.cents,-50,50);
    gauge.style.left=(50+cents)+'%';
    if(style==='aurora'){
      const angle=cents*.75*Math.PI/50;
      const x=(40+33*Math.sin(angle)).toFixed(2),y=(40-33*Math.cos(angle)).toFixed(2);
      dot.setAttribute('cx',x);dot.setAttribute('cy',y);
      arc.setAttribute('d','M40 7 A33 33 0 0 '+(angle>=0?1:0)+' '+x+' '+y);
      strobe.setAttribute('transform','rotate('+m.strobe.toFixed(2)+' 40 40)');
    }else if(style==='titanium'){
      pointer.style.transform='rotate('+(cents*1.04).toFixed(2)+'deg)';
      wheel.style.transform='rotate('+m.wheel.toFixed(2)+'deg)';
    }
    // The normal playback loop owns all other frames. Only request a short
    // coast after pause, without redrawing the plot or processing the audio.
    if(!moving&&!s.live&&!document.hidden&&!reduce.matches&&!settleId&&
        (m.speed||m.v||m.target!==m.cents)){
      settleId=requestAnimationFrame(t=>{settleId=0;update(t)});
    }
  }
  function tune(n,cents){
    m.target=n?cents:0;
    update(state.now,state.jump||(!s.live&&audio.paused&&!m.speed));
  }
  audio.addEventListener('pause',()=>update(performance.now()));
  reduce.addEventListener('change',()=>update(performance.now(),true));
  return {frame,tune,get reduced(){return reduce.matches}};
}
if(typeof module!=='undefined')module.exports={advanceMeter};
