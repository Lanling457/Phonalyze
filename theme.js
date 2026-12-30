// One palette for CSS, Canvas and the structured-cloned movie project.
// Keep values as six-digit sRGB so renderers can append an alpha channel.
const Theme = (() => {
  const presets={
    aurora:{
      name:'棱镜极光舱',title:'Prism Aurora',style:'aurora',
      bg:'#05060d',card:'#0e111d',raised:'#171b2c',fg:'#f5f7ff',muted:'#a6b0cf',
      accent:'#b198ff',signal:'#48f5d6',take:'#ffb85c',wave:'#494d65',cursor:'#f7f4ff',
      hot:'#f452b8',gold:'#ffbf65',blue:'#4f8cff',rail:'#101324',screen:'#090a16',
      spectrum:['#060614','#100a29','#21164e','#3c2994','#3d66cb','#35bfde','#56ecd9','#f69cce','#fff4ef']
    },
    titanium:{
      name:'荧光真空示波台',title:'VFD Titanium',style:'titanium',
      bg:'#17191f',card:'#1e2129',raised:'#262a34',fg:'#eceef4',muted:'#a9b7cc',
      accent:'#00f5d4',signal:'#00f5d4',take:'#ffad58',wave:'#21524e',cursor:'#ff641f',
      hot:'#ff641f',gold:'#ffb703',blue:'#3a86ff',rail:'#262b35',screen:'#080b10',
      spectrum:['#080b10','#0d1a22','#123236','#00635f','#009e87','#00ebc6','#cce63a','#ffb703','#ff5a1f']
    },
    chromatic:{
      name:'联觉流体画廊',title:'Chromatic Sculpture',style:'chromatic',light:true,
      bg:'#f4f1ea',card:'#faf8f3',raised:'#fffefa',fg:'#161514',muted:'#635e56',
      accent:'#7030d2',signal:'#006f60',take:'#b53748',wave:'#cbc7be',cursor:'#e13948',
      hot:'#e54862',gold:'#ef941c',blue:'#336ffd',rail:'#ece7dc',screen:'#fcfbf8',
      spectrum:['#f4f1ea','#e5dfee','#dcbdee','#aba6f4','#639adf','#08a9ac','#d1824d','#de4462','#761944']
    }
  };
  // The four retired presets may also occur in locally saved film layouts.
  const legacy={midnight:'aurora',sakura:'aurora',studio:'titanium',glacier:'chromatic'};
  function normalize(id){
    return Object.hasOwn(legacy,id)?legacy[id]:names.includes(id)||id==='album'?id:'aurora';
  }
  const hues=['#ee4062','#ef6646','#eb9310','#ceac06','#00b579','#00aeca',
    '#1481ef','#5048ed','#8245ed','#a44af3','#d733ab','#ec4176'];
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
    const p=presets.aurora;
    const bg=mix('#0d0d12',base,.08),card=mix('#16161c',base,.11),raised=mix('#1f1f26',base,.13);
    const accent=readable(base,raised,'#ffffff',6);
    const signal=rgb(accent)[1]>rgb(accent)[0]?'#ffdc91':p.signal;
    return {...p,name:'封面取色',bg,card,raised,accent,signal,wave:mix(card,accent,.38),
      take:signal===p.signal?p.take:'#a9caff',
      spectrum:[bg,mix(bg,base,.18),mix(bg,base,.42),mix(bg,accent,.58),accent,mix(accent,'#ffffff',.78)]};
  }
  function palette(id,cover,custom){
    id=normalize(id);
    const p=id==='album' && valid(cover)?album(cover):names.includes(id)?presets[id]:presets.aurora;
    const {accent,signal,fg,bg,card,take,light=false}=p;
    const pitch=valid(custom)?readable(custom,card,fg,4.5):signal;
    const onAccent=light?'#ffffff':'#191524';
    const keyBlack=mix('#0a0b11',accent,.08);
    const multi=light&&!valid(custom);
    const notes=multi?hues.slice():Array(12).fill(pitch);
    const labels=notes.map(c=>readable(c,card,fg,4.5));
    return {...p,light,pitch,notes,labels,multi,onAccent,black:'#000000',white:'#ffffff',
      line:mix(card,fg,.2),border:mix(card,fg,.13),secondary:mix(fg,card,.2),
      hover:mix(card,fg,.09),selected:mix(card,accent,.19),
      accentHover:mix(accent,fg,.1),accentSoft:mix(accent,light?'#000000':fg,.18),
      accentDeep:mix(accent,light?'#00103c':bg,.32),
      danger:light?'#b32c48':'#ffa1b0',takeBg:mix(card,take,.14),signalBg:mix(card,signal,.12),
      grid:p.screen,gridAlt:mix(p.screen,fg,light ? .035 : .025),
      keyWhite:mix('#ffffff',accent,.1),keyEdge:mix('#b9c2cf',accent,.14),keyBlack,
      keyShade:mix(keyBlack,accent,.13),movieGlow:mix(bg,accent,.16),movieFade:mix(bg,signal,.12),
      block:mix(card,accent,light ? .26 : .55),blockActive:mix(card,accent,light ? .42 : .72)};
  }

  const key='phonalyze-appearance-v1';
  let mode='aurora',pitchColor=null,cover=null,coverSource,current,revision=0;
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
    current.notes.forEach((color,i)=>root.style.setProperty('--tone-'+i,color));
    root.style.colorScheme=current.light?'light':'dark';
    root.dataset.theme=mode;
    root.dataset.style=current.style;
    root.toggleAttribute('data-multi',current.multi);
    if(window.phonalyzeDesktop)window.ipc?.postMessage(['window-theme',root.style.colorScheme,current.card,current.fg].join(':'));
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
    }catch{/* Retain Aurora when artwork is missing or unreadable. */}
  }
  function init(){
    let migrate=false;
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      mode=normalize(saved?.mode);
      migrate=Object.hasOwn(legacy,saved?.mode);
      if(valid(saved?.pitchColor))pitchColor=saved.pitchColor;
    }catch{/* defaults */}
    apply(migrate);
  }
  function choose(id,color=null){
    mode=normalize(id);
    pitchColor=valid(color)?color:null;apply(true);
  }
  current=palette(mode);
  if(typeof document!=='undefined')init();
  return {normalize,palette,resolve,dominant,ratio,setCover,choose,names,
    get current(){return current},get mode(){return mode},get revision(){return revision},
    get pitchColor(){return pitchColor},get cover(){return cover}};
})();
if(typeof module!=='undefined')module.exports=Theme;
