// Use the same palette and pitch colours as the actual drawing surface.
function setupAppearance(){
  const $=id=>document.getElementById(id);
  const panel=$('appearancePanel'),picker=$('pitchColor');
  const choices=panel.querySelector('.theme-choices');
  for(const id of Theme.names){
    const p=Theme.palette(id);
    const button=document.createElement('button');
    button.dataset.palette=id;
    button.innerHTML=`<svg viewBox="0 0 150 58" aria-hidden="true" fill="none">
      <defs><linearGradient id="ink-${id}">${p.notes.map((c,i)=>`<stop offset="${i/11}" stop-color="${c}"/>`).join('')}</linearGradient></defs>
      <rect width="150" height="58" fill="${p.grid}"/>
      <path d="M0 14H150M0 29H150M0 44H150M45 0V58M105 0V58" stroke="${p.line}" opacity=".6"/>
      <path d="M10 39H38M47 28H68M77 18H104M113 32H140" stroke="${id==='titanium'?p.blue:p.accent}" stroke-width="8" stroke-linecap="round" opacity=".58"/>
      <path d="M7 41Q12 36 18 39T32 39Q40 41 45 29T55 28H66Q70 29 76 19T88 18H103Q107 18 112 31T120 32H142"
        stroke="url(#ink-${id})" stroke-width="2.5" stroke-linecap="round"/>
      <path d="M87 0V58" stroke="${p.cursor}" opacity=".8"/>
      <circle cx="87" cy="18" r="3" fill="${p.pitch}" stroke="${p.fg}"/>
      </svg><span>${p.name}<small>${p.title}</small></span><i class="theme-check" aria-hidden="true">✓</i>`;
    choices.append(button);
    $('filmTheme').add(new Option(p.name,id));
  }
  $('filmTheme').add(new Option('封面取色','album'));
  const buttons=panel.querySelectorAll('[data-palette]');
  for(const btn of buttons)btn.onclick=()=>{
    if(btn.dataset.palette!==Theme.mode)Theme.choose(btn.dataset.palette);
  };
  function update(){
    for(const btn of buttons)btn.setAttribute('aria-pressed',btn.dataset.palette===Theme.mode);
    const album=Theme.resolve('album');
    $('albumTheme').querySelector('.album-swatch').style.background=
      `linear-gradient(135deg,${album.accent},${album.bg} 65%,${album.signal})`;
    $('albumHint').textContent=Theme.cover?'随歌曲封面自动变化':'暂无可用封面，使用棱镜极光舱';
    picker.value=Theme.pitchColor||Theme.current.pitch;
    $('pitchHex').value=Theme.current.multi?'十二色':Theme.current.pitch.toUpperCase();
    $('pitchDefault').disabled=!Theme.pitchColor;
    $('colorHint').textContent=picker.value!==Theme.current.pitch?'已调整亮度，确保曲线清晰':'更改会自动保存';
  }
  picker.oninput=()=>Theme.choose(Theme.mode,picker.value);
  $('pitchDefault').onclick=()=>Theme.choose(Theme.mode);
  $('themeDefault').onclick=()=>Theme.choose('aurora');
  window.addEventListener('appearancechange',update);
  $('appearance').onclick=()=>{
    update();
    panel.classList.toggle('from-rail',document.body.classList.contains('gallery'));
    panel.showModal();
  };
  $('appearanceClose').onclick=()=>panel.close();
  panel.onclick=e=>{
    if(e.target!==panel)return;
    const r=panel.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)panel.close();
  };
}
