// One palette for CSS, Canvas and the structured-cloned movie project.
// Keep values as six-digit sRGB so renderers can append an alpha channel.
const Theme = (() => {
  const presets={
    midnight:{
      name:'星夜紫',bg:'#101116',card:'#191a24',raised:'#222330',fg:'#f2f2f8',muted:'#a9abbd',
      accent:'#b99fff',signal:'#5cead7',take:'#ffb77e',wave:'#56596e',
      spectrum:['#100f1a','#17122a','#221843','#3b236d','#673aae','#a164e3','#d78fe8','#fc9daf','#ffe8c5']
    },
    glacier:{
      name:'冰川白',light:true,bg:'#edf3fa',card:'#ffffff',raised:'#f3f7fd',fg:'#122340',muted:'#50617a',
      accent:'#2057cd',signal:'#007470',take:'#aa4706',wave:'#9aafcc',
      spectrum:['#f1f7ff','#e2efff','#c1e3ff','#89cef7','#56a2ea','#2165dc','#2449be','#153679','#0c193b']
    },
    studio:{
      name:'专业黑',bg:'#101110',card:'#1b1c1b',raised:'#252623',fg:'#f6f5ed',muted:'#b4b4ab',
      accent:'#ffb351',signal:'#ffdf8f',take:'#72dfdc',wave:'#605e56',
      spectrum:['#12120f','#241b12','#3e2811','#75410e','#b36717','#f29e32','#ffc461','#ffe0a5','#fff8d9']
    },
    sakura:{
      name:'霓虹樱',bg:'#191320',card:'#251c2e',raised:'#302438',fg:'#fff4fa',muted:'#c3afcf',
      accent:'#ff99bc',signal:'#d4beff',take:'#78ead9',wave:'#735c7c',
      spectrum:['#1b1323','#301a36','#492049','#7c3264','#ba497b','#f0749e','#f7a7bf','#f9c8dd','#fff0e1']
    }
  };
  const names=Object.keys(presets);
  const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  const hex=values=>'#'+values.map(x=>Math.round(x).toString(16).padStart(2,'0')).join('');
  function mix(a,b,f){
    const target=rgb(b);
    return hex(rgb(a).map((x,i)=>x+(target[i]-x)*f));
  }
  function luminance(color){
    const [r,g,b]=rgb(color).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  }
  function ratio(a,b){
    const x=luminance(a)+.05,y=luminance(b)+.05;
    return Math.max(x,y)/Math.min(x,y);
  }
  const valid=value=>typeof value==='string' && /^#[0-9a-f]{6}$/i.test(value);
  function readable(color,bg,fg,min){
    for(let i=0;i<=20;i++){
      const candidate=mix(color,fg,i/20);
      if(ratio(candidate,bg)>=min)return candidate;
    }
    return fg;
  }
  // Cluster a tiny local cover by hue. Ignore transparent pixels, shadows
  // and near-neutral colours rather than averaging them to grey.
  function dominant(pixels){
    const bins=Array.from({length:24},()=>[0,0,0,0]);
    for(let i=0;i<pixels.length;i+=4){
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2],max=Math.max(r,g,b),d=max-Math.min(r,g,b);
      if(pixels[i+3]<160||d<28||max<55)continue;
      const h=max===r?(g-b)/d:max===g?2+(b-r)/d:4+(r-g)/d;
      const bin=bins[Math.round((h+6)*4)%24];
      bin[0]+=d;bin[1]+=d*r;bin[2]+=d*g;bin[3]+=d*b;
    }
    const [weight,...sum]=bins.sort((a,b)=>b[0]-a[0])[0];
    return weight?hex(sum.map(x=>x/weight)):null;
  }
  function album(base){
    const p=presets.midnight;
    const bg=mix('#0d0d12',base,.08),card=mix('#16161c',base,.11),raised=mix('#1f1f26',base,.13);
    const accent=readable(base,raised,'#ffffff',6);
    const signal=rgb(accent)[1]>rgb(accent)[0]?'#ffdc91':p.signal;
    return {...p,name:'封面取色',bg,card,raised,accent,signal,wave:mix(card,accent,.38),
      take:signal===p.signal?p.take:'#a9caff',
      spectrum:[bg,mix(bg,base,.18),mix(bg,base,.42),mix(bg,accent,.58),accent,mix(accent,'#ffffff',.78)]};
  }
  function palette(id,cover,custom){
    const p=id==='album' && valid(cover)?album(cover):names.includes(id)?presets[id]:presets.midnight;
    const {accent,signal,fg,bg,card,take,light=false}=p;
    const pitch=valid(custom)?readable(custom,card,fg,4.5):signal;
    const onAccent=light?'#ffffff':'#191524';
    const keyBlack=mix('#0a0b11',accent,.08);
    return {...p,light,pitch,onAccent,black:'#000000',white:'#ffffff',
      line:mix(card,fg,.2),border:mix(card,fg,.13),secondary:mix(fg,card,.2),
      hover:mix(card,fg,.09),selected:mix(card,accent,.19),
      accentHover:mix(accent,fg,.1),accentSoft:mix(accent,light?'#000000':fg,.18),
      accentDeep:mix(accent,light?'#00103c':bg,.32),
      danger:light?'#b32c48':'#ffa1b0',takeBg:mix(card,take,.14),signalBg:mix(card,signal,.12),
      grid:light?'#f8faff':mix(card,bg,.1),gridAlt:light?'#edf3fb':mix(card,bg,.75),
      keyWhite:mix('#ffffff',accent,.1),keyEdge:mix('#b9c2cf',accent,.14),keyBlack,
      keyShade:mix(keyBlack,accent,.13),movieGlow:mix(bg,accent,.16),movieFade:mix(bg,signal,.12),
      block:mix(card,accent,light ? .26 : .55),blockActive:mix(card,accent,light ? .42 : .72)};
  }

  const key='phonalyze-appearance-v1';
  let mode='midnight',pitchColor=null,cover=null,coverSource,current,revision=0;
  function resolve(choice){
    return !choice||choice==='follow'?current:palette(choice,cover);
  }
  function apply(save=false){
    current=palette(mode,cover,pitchColor);
    revision++;
    const root=document.documentElement;
    for(const [name,value] of Object.entries(current)){
      if(valid(value))root.style.setProperty('--'+name.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()),value);
    }
    root.style.colorScheme=current.light?'light':'dark';
    root.dataset.theme=mode;
    document.querySelector('meta[name="theme-color"]').content=current.bg;
    if(save)try{localStorage.setItem(key,JSON.stringify({mode,pitchColor}))}catch{/* private mode */}
    window.dispatchEvent(new Event('appearancechange'));
  }
  async function setCover(src){
    if(coverSource===src)return;
    coverSource=src;
    if(cover){cover=null;apply()}
    if(!src || !src.startsWith('data:image/'))return;
    try{
      const img=new Image();
      img.src=src;
      await img.decode();
      if(src!==coverSource)return;
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=40;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0,40,40);
      cover=dominant(ctx.getImageData(0,0,40,40).data);
      if(cover)apply();
    }catch{/* Retain Midnight when artwork is missing or unreadable. */}
  }
  function init(){
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      if([...names,'album'].includes(saved?.mode))mode=saved.mode;
      if(valid(saved?.pitchColor))pitchColor=saved.pitchColor;
    }catch{/* defaults */}
    apply();
  }
  function choose(id,color=null){
    mode=names.includes(id)||id==='album'?id:'midnight';
    pitchColor=valid(color)?color:null;apply(true);
  }
  current=palette(mode);
  if(typeof document!=='undefined')init();
  return {palette,resolve,dominant,ratio,setCover,choose,names,
    get current(){return current},get mode(){return mode},get revision(){return revision},
    get pitchColor(){return pitchColor},get cover(){return cover}};
})();
if(typeof module!=='undefined')module.exports=Theme;
