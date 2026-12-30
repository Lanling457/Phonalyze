// Positive energy changes in bass, mid and high bands at 200 frames/s.
function detectTempo(samples,rate){
  const step=rate/200,n=Math.floor(samples.length/step);
  if(n<600)return null;
  const env=new Float32Array(n),prev=[0,0,0];
  let low=0,mid=0,total=0;
  const a=1-Math.exp(-2*Math.PI*160/rate),b=1-Math.exp(-2*Math.PI*2200/rate);
  for(let i=0,p=0;i<n;i++){
    let bass=0,body=0,air=0;
    for(;p<Math.floor((i+1)*step);p++){
      const x=samples[p];
      low+=a*(x-low);mid+=b*(x-mid);
      bass+=low*low;body+=(mid-low)**2;air+=(x-mid)**2;
    }
    const bands=[bass,body,air];
    for(let j=0;j<3;j++){
      const v=Math.log1p(1000*bands[j]/step);
      env[i]+=Math.max(0,v-prev[j]);
      prev[j]=.65*prev[j]+.35*v;
    }
    total+=env[i];
  }
  const onset=new Float32Array(n);
  let power=0;
  for(let i=2;i<n-2;i++){
    const x=(env[i-2]+2*env[i-1]+3*env[i]+2*env[i+1]+env[i+2])/9;
    onset[i]=Math.max(0,x-1.6*total/n);
    power+=onset[i]**2;
  }
  if(power<.01)return null;
  const corr=new Float64Array(1002);
  for(let lag=48;lag<=1000 && lag<n;lag++){
    let sum=0;
    for(let i=lag;i<n;i++)sum+=onset[i]*onset[i-lag];
    corr[lag]=sum/power;
  }
  const at=x=>corr[Math.floor(x)]*(1-x%1)+corr[Math.ceil(x)]*(x%1);
  let best=.14,period=0;
  for(let k=240;k<=1000;k++){
    const p=k/5;
    const score=(at(p)+.6*at(2*p)+.45*at(3*p)+.3*at(4*p))*(p>185?.86:1);
    if(score>best && at(p)>.025){best=score;period=p}
  }
  if(!period)return null;
  let bpm=12000/period;
  if(Math.abs(bpm-Math.round(bpm))<.16)bpm=Math.round(bpm);
  bpm=Math.round(bpm*10)/10;
  const bins=new Float64Array(128);
  for(let i=0;i<n;i++)bins[Math.round(i*bpm/12000*128)%128]+=onset[i];
  let peak=-1,phase=0;
  for(let i=0;i<128;i++){
    let sum=0;
    for(let j=-6;j<=6;j++)sum+=bins[(128+i+j)%128]*(7-Math.abs(j));
    if(sum>peak){peak=sum;phase=i}
  }
  return {bpm,offset:phase/128*60/bpm};
}
globalThis.detectTempo=detectTempo;

// A short body keeps the click audible over music without clipping the oscillator.
globalThis.scheduleMetroClick=function(ctx,t,accent,level){
  const osc=ctx.createOscillator(),gain=ctx.createGain();
  osc.frequency.value=accent?1568:988;
  const peak=level*(accent ? .96 : .82);
  gain.gain.setValueAtTime(0,t);
  gain.gain.linearRampToValueAtTime(peak,t+.001);
  gain.gain.exponentialRampToValueAtTime(peak*.62,t+.022);
  gain.gain.exponentialRampToValueAtTime(.000001,t+.068);
  osc.connect(gain).connect(ctx.destination);
  osc.onended=()=>{osc.disconnect();gain.disconnect()};
  osc.start(t);osc.stop(t+.07);
  return osc;
};
globalThis.createMetronome=function(audio,soundContext,toast){
  const $=id=>document.getElementById(id);
  let currentTrack,worker,auto,manual=false,origin=0,free=false,ctx,timer,next,taps=[];
  const pending=new Set();
  function update(){
    const bpm=+$('bpm').value;
    $('tempoLabel').textContent=bpm+' BPM';
    $('metro').title='节拍器 · '+bpm+' BPM';
    $('metro').classList.toggle('enabled',free||$('metroOn').checked);
    $('metroFree').textContent=free?'停止练习':'独立练习';
    $('tempoAuto').textContent=auto?('自动 '+auto.bpm):worker?'分析中…':'未识别';
    $('tempoAuto').disabled=!auto;
    $('tempoAuto').setAttribute('aria-pressed',!manual&&!!auto);
    $('clickVolume').style.setProperty('--percent',$('clickVolume').value+'%');
  }
  // Use the same origin, clock and grouping as the audio scheduler. A visual
  // downbeat does not require enabling the click or opening an AudioContext.
  const dots=$('beatDots');
  let lit=-1;
  function indicate(time){
    if(!dots)return;
    const count=+$('beats').value;
    if(dots.childElementCount!==count){
      dots.replaceChildren(...Array.from({length:count},()=>document.createElement('i')));
      lit=-1;
    }
    const elapsed=free?ctx.currentTime-freeStart:time-origin;
    const step=Math.floor(elapsed*Math.min(300,Math.max(30,+$('bpm').value||120))/60);
    const nextBeat=(step%count+count)%count;
    if(lit===nextBeat)return;
    if(lit>=0)dots.children[lit].classList.remove('lit');
    dots.children[nextBeat].classList.add('lit');
    lit=nextBeat;
  }
  function schedule(){
    const speed=free?1:audio.playbackRate;
    const now=ctx.currentTime,pos=free?now:audio.currentTime;
    const period=60/Math.min(300,Math.max(30,+$('bpm').value||120));
    const base=free?freeStart:origin;
    if(free)indicate(pos);
    const first=Math.ceil((pos-base-.016*speed)/period);
    next=Math.max(next??first,first);
    while(base+next*period<=pos+.095*speed){
      const t=Math.max(now,now+(base+next*period-pos)/speed);
      const accent=+$('beats').value>1 && next%(+$('beats').value)===0;
      next++;
      const amount=+$('clickVolume').value/100;
      const level=+$('volume').value/100*amount**1.6;
      if(!level)continue;
      const osc=scheduleMetroClick(ctx,t,accent,level);
      pending.add(osc);
      osc.addEventListener('ended',()=>pending.delete(osc));
    }
  }
  let freeStart=0,waiting=false;
  function reset(){
    clearInterval(timer);next=null;
    for(const osc of pending)osc.stop();
    pending.clear();
    update();
    if(!free)indicate(audio.currentTime);
    if(!free && (!$('metroOn').checked || audio.paused || audio.seeking || waiting))return;
    ctx=soundContext();
    schedule();timer=setInterval(schedule,24);
  }
  function stopFree(){free=false;reset()}
  $('metroFree').onclick=()=>{
    if(free)return stopFree();
    audio.pause();ctx=soundContext();freeStart=ctx.currentTime;free=true;reset();
  };
  $('metroOn').onchange=()=>{if($('metroOn').checked)soundContext();stopFree()};
  $('beats').onchange=$('clickVolume').oninput=reset;
  function setTempo(value,isManual){
    manual=isManual;
    $('bpm').value=Math.min(300,Math.max(30,Math.round(value*10)/10));
    if(!manual)origin=auto?.offset||0;
    if(currentTrack)currentTrack.bpm=manual||auto?+$('bpm').value:null;
    reset();
  }
  $('bpm').onchange=e=>setTempo(+e.target.value||120,true);
  $('tempoAuto').onclick=()=>setTempo(auto.bpm,false);
  $('tapTempo').onclick=()=>{
    const t=performance.now();
    if(t-taps.at(-1)>2100)taps=[];
    taps.push(t);if(taps.length>8)taps.shift();
    if(taps.length>1)setTempo(60000*(taps.length-1)/(t-taps[0]),true);
    else toast('请按节奏连续点击');
  };
  $('beatHere').onclick=()=>{
    origin=audio.currentTime;
    if(free)freeStart=ctx.currentTime;
    manual=true;reset();toast('已对齐第一拍');
  };
  audio.addEventListener('play',stopFree);
  for(const type of ['pause','waiting','seeking','playing','seeked','ratechange','ended']){
    audio.addEventListener(type,()=>{
      if(type==='waiting')waiting=true;
      if(type==='playing'||type==='seeked')waiting=false;
      if(!free)reset();
    });
  }
  function load(track){
    worker?.terminate();worker=null;
    currentTrack=track;track.tempoReady=false;free=false;auto=null;taps=[];waiting=false;
    setTempo(120,false);
    const url=URL.createObjectURL(new Blob(['const detect='+detectTempo.toString()+';onmessage=e=>postMessage(detect(e.data.samples,e.data.rate))'],{type:'text/javascript'}));
    try{
      const job=new Worker(url);
      worker=job;update();
      const finish=result=>{
        if(worker!==job)return;
        job.terminate();worker=null;auto=result;track.tempoReady=true;
        if(auto&&!manual)setTempo(auto.bpm,false);
        else update();
      };
      job.onmessage=e=>finish(e.data);
      job.onerror=()=>finish(null);
      job.postMessage({samples:track.samples,rate:track.sampleRate});
    }catch{worker?.terminate();worker=null;track.tempoReady=true;update()}
    finally{URL.revokeObjectURL(url)}
  }
  return {load,reset,stopFree,indicate};
};
