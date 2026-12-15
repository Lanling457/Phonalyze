// Injected exclusively by cargo run --release --features smoke.
// Exercise the same WebView, UI handlers, database and native API as the app.
(() => {
  const report = text => window.ipc.postMessage(text);
  const $ = id=>document.getElementById(id);
  const expect = (v,msg)=>{if(!v)throw new Error(msg)};
  const wait = async fn=>{
    for(let n=0;n<600;n++){
      if(fn())return;
      await new Promise(ok=>setTimeout(ok,100));
    }
    throw new Error('Timed out: '+fn+' '+$('toast')?.textContent+' '+$('jobStage')?.textContent);
  };
  const selectFiles = files=>{
    const list=new DataTransfer();
    for(const file of files)list.items.add(file);
    $('file').files=list.files;
    $('file').dispatchEvent(new Event('change'));
  };
  window.addEventListener('error',e=>report('FAIL '+e.message+' '+e.lineno));
  window.addEventListener('unhandledrejection',e=>report('FAIL '+e.reason));
  window.addEventListener('load',async()=>{
    report('WebView ready '+location.origin+' '+JSON.stringify(window.phonalyzeDesktop));
    expect($('hz').textContent==='443.0','initial dataset');
    $('mute').click();
    $('export').click();
    document.querySelector('[data-save=csv]').click();
    $('overview').click();
    expect($('zoom').disabled && $('overview').ariaPressed==='true','overview');
    $('overview').click();
    expect(!$('zoom').disabled,'local view');
    $('statsView').click();
    expect(!$('insights').hidden && $('insights').querySelector('.is-range').textContent.includes('D4'),'insights');
    $('insights').querySelector('.is-held').click();
    expect($('insights').hidden && $('now').textContent.startsWith('00:49'),'stats to pitch');
    $('help').click(); $('loadDemo').click();
    $('lyrics').click(); expect($('lyricStrip').hidden,'lyrics off');
    $('lyrics').click(); expect(!$('lyricStrip').hidden,'lyrics on');
    $('lyOpen').click(); expect($('lyricsPanel').open,'panel');
    $('lyClose').click();
    const wav=Music.wave(Float32Array.from({length:44100*6},(_,i)=>.3*Math.sin(i*2*Math.PI*440/44100)),44100);
    const lrc=new File(['[00:00.00]测试歌词一\n[00:04.00]测试歌词二'], 'tone.lrc');
    $('engine').click();document.querySelectorAll('.engine-option')[2].click();
    $('settings').click();$('remember').checked=false;$('apply').click();
    selectFiles([new File([wav],'tone.wav',{type:'audio/wav'}),lrc]);
    await wait(()=>$('jobs').hidden);
    expect($('lyCurrent').textContent.includes('一'),'temporary lyric');
    expect(!Object.keys(localStorage).some(k=>k.startsWith('phonalyze-lyrics:') && k!=='phonalyze-lyrics:demo'),'temporary privacy');
    $('settings').click();$('remember').checked=true;$('apply').click();
    $('help').click();$('loadDemo').click();
    let n=0;
    for(const id of ['dry','dsp','mdx']){
      if(id==='mdx'&&!window.phonalyzeDesktop.mdx)continue;
      $('engine').click();
      const choices=document.querySelectorAll('.engine-option');
      choices[['mdx','dsp','dry'].indexOf(id)].click();
      const file=new File([wav],'tone.wav',{type:'audio/wav'});
      selectFiles([file,lrc]);
      await wait(()=>$('jobs').hidden);
      expect($('song').textContent==='tone','import '+id+' '+$('toast').textContent);
      expect($('meta').title.includes('Rust'),'native engine');
      if(id==='dry')expect($('note').textContent==='A4','pitch '+$('note').textContent);
      expect($('stems').hidden===(id==='dry'),'stems '+id+' '+$('toast').textContent);
      expect($('lyCurrent').textContent.includes('一'),'external lyrics');
      if(id!=='dry'){
        document.querySelector('[data-stem=vocal]').click();
        expect(document.querySelector('[data-stem=vocal]').ariaPressed==='true','vocal monitor');
        document.querySelector('[data-stem=backing]').click();
        document.querySelector('[data-stem=mix]').click();
      }
      $('forward').click();
      expect($('lyCurrent').textContent.includes('二'),'lyric seek');
      $('play').click();
      await wait(()=>$('media').currentTime>5.1);
      if(id!=='dry') {
        document.querySelector('[data-stem=vocal]').click();
        await wait(()=>$('media').currentTime>5.3);
        expect(document.querySelector('[data-stem=vocal]').ariaPressed==='true','playing vocal');
        document.querySelector('[data-stem=backing]').click();
        await wait(()=>$('media').currentTime>5.5);
        expect(document.querySelector('[data-stem=backing]').ariaPressed==='true','playing backing');
      }
      $('play').click();
      report(id+' '+$('meta').title+' '+$('meta').textContent);
      $('help').click();$('loadDemo').click();
      $('library').click();await wait(()=>document.querySelectorAll('#tracks .lib-item').length===2);
      document.querySelector('#tracks .lib-open').click();
      await wait(()=>$('song').textContent==='tone');
      expect($('stems').hidden===(id==='dry'),'cache');
      $('help').click();$('loadDemo').click();
      n++;
    }
    report('Checked '+n+' import modes');report('OK');
  });
})();
