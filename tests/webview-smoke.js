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
    expect($('version').textContent==='v'+window.phonalyzeDesktop.version && $('version').offsetWidth,'version badge');
    if(window.phonalyzeDesktop.localDemo){
      await wait(()=>$('song').textContent==='爱我还是他 - 陶喆');
      await wait(()=>document.querySelector('#art img')?.naturalWidth>0);
      expect(!$('stems').hidden && !$('lyricStrip').hidden,'demo voice and lyrics');
      expect($('end').textContent.startsWith('04:52'),'full duration');
      expect(+$('hz').textContent>0,'demo vocal pitch');
      $('mute').click();$('play').click();
      await wait(()=>$('media').currentTime>68.2);
      $('play').click();
      $('lySeek').oninput({target:{value:'156.66'}});
      expect($('note').textContent==='D♯4' && Math.abs(Number($('hz').textContent)-312)<1,'octave regression');
      report('02:36.66 '+$('note').textContent+' '+$('hz').textContent+' Hz');
      expect($('confidence').textContent==='99%','confidence readout');
      expect($('minConfidence').offsetWidth>0,'visible confidence control');
      const ctx=$('plot').getContext('2d'),fill=ctx.fillText,labels=[];
      ctx.fillText=function(str,...args){
        labels.push({str,x:args[0],y:args[1]});
        fill.call(this,str,...args);
      };
      $('showConfidence').click();
      ctx.fillText=fill;
      const percentages=labels.filter(l=>/^\d+%$/.test(l.str));
      expect(percentages.length && percentages.every(p=>labels.some(l=>
        l.x===p.x && l.y>p.y && l.y-p.y<=16 && /^[A-G]/.test(l.str))),'confidence above note');
      const score=$('confidence').getBoundingClientRect(),pitch=$('note').getBoundingClientRect();
      expect(score.bottom<=pitch.top && Math.abs(score.left+score.width/2-pitch.left-pitch.width/2)<1,'centered readout');
      $('statsView').click();
      const bars=document.querySelectorAll('.is-column .is-label');
      const bounds=bars[0].textContent+'–'+bars[bars.length-1].textContent;
      expect(bounds==='B2–B4' && bounds===$('compass').textContent,'distribution limits');
      report('Range '+bounds+', stacked labels '+percentages.length);
      $('pitchView').click();
      expect($('showConfidence').ariaPressed==='true','confidence labels');
      $('minConfidence').value=100;
      $('minConfidence').oninput();
      expect($('threshold').textContent==='100%' && $('hz').textContent==='—','live filter');
      $('minConfidence').onchange();
      $('settings').click();
      expect(!$('range') && !$('dialog').contains($('minConfidence')),'toolbar only');
      $('apply').click();
      expect($('minConfidence').value==='100','preserve threshold');
      $('minConfidence').value=0;
      $('minConfidence').oninput();
      $('minConfidence').onchange();
      expect($('note').textContent==='D♯4','restore filtered pitch');
      for(const t of [199.08,199.22,199.39,248.08,250.98]){
        $('lySeek').oninput({target:{value:String(t)}});
        expect($('note').textContent==='F♯4' && Math.abs(Number($('hz').textContent)-370)<8,'fifth regression at '+t);
        report(t+'s '+$('note').textContent+' '+$('hz').textContent+' Hz');
      }
      $('library').click();await wait(()=>document.querySelector('#tracks .lib-open b')?.textContent===$('song').textContent);
      document.querySelector('#tracks .lib-open').click();
      await wait(()=>$('now').textContent==='01:08.00');
      report('Local demo verified '+$('hz').textContent+' Hz, '+$('end').textContent);
      report('OK');return;
    }
    expect($('hz').textContent==='443.0','initial dataset');
    $('mute').click();
    const timer=$('now'),start=$('stems').getBoundingClientRect().left;
    for(const value of ['11:11.11','00:08.88','10:59.99']){
      timer.textContent=value;
      expect($('stems').getBoundingClientRect().left===start,'stem position');
    }
    $('export').click();
    document.querySelector('[data-save=csv]').click();
    await wait(()=>$('toast').textContent.endsWith('.csv'));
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
        for(const kind of ['vocal','backing','stems']){
          $('export').click();
          document.querySelector('[data-save='+kind+']').click();
          await wait(()=>$('toast').textContent.startsWith('已保存') && $('toast').textContent.endsWith(kind==='stems'?'.zip':'.wav'));
          report($('toast').textContent);
        }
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
    // MPEG-1 Layer III, 128 kbps, silent frames with an ID3v2.4 tag.
    $('engine').click();document.querySelectorAll('.engine-option')[2].click();
    const silent=new Uint8Array(417*96);
    for(let i=0;i<96;i++)silent.set([255,251,144,0],417*i);
    const enc=new TextEncoder();
    const size=n=>[n>>21,n>>14&127,n>>7&127,n&127];
    const id3Frame=(id,body)=>[...enc.encode(id),...size(body.length),0,0,...body];
    const cover=document.createElement('canvas');
    cover.width=cover.height=32;
    cover.getContext('2d').fillRect(0,0,32,32);
    const png=Uint8Array.from(atob(cover.toDataURL().split(',')[1]),c=>c.charCodeAt(0));
    const tags=[...id3Frame('USLT',[3,...enc.encode('zho\0[00:00.00]内嵌测试\n[00:01.00]下一句')]),
                ...id3Frame('APIC',[3,...enc.encode('image/png\0'),3,0,...png])];
    const header=new Uint8Array([73,68,51,4,0,0,...size(tags.length),...tags]);
    selectFiles([new File([header,silent],'embedded.mp3',{type:'audio/mpeg'})]);
    await wait(()=>$('jobs').hidden);
    expect($('song').textContent==='embedded','MP3 decode '+$('toast').textContent);
    expect($('lyCurrent').textContent==='内嵌测试','embedded lyrics');
    await wait(()=>document.querySelector('#art img')?.naturalWidth>0);
    $('library').click();
    await wait(()=>document.querySelector('.lib-open img')?.naturalWidth>0);
    $('shelfClose').click();
    report('MP3 lyrics and artwork OK');
    report('Checked '+n+' import modes');report('OK');
  });
})();
