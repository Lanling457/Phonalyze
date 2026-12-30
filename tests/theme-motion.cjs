// Use an actual media clock. Run after node build.cjs, with the same Playwright
// installation and BROWSER_CHANNEL as theme-layout.cjs.
const {chromium}=require(require.resolve('playwright-core',{paths:[__dirname+'/../.tools/qa']}));
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

async function check(){
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',args:['--mute-audio']});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
    const errors=[];
    page.setDefaultTimeout(6500);
    page.setDefaultNavigationTimeout(30000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve('Phonalyze.html')).href);
    await page.waitForFunction(()=>Theme.cover&&document.querySelector('#keyName').textContent!=='分析中…');
    const choose=id=>page.evaluate(id=>Theme.choose(id),id);
    const seek=t=>page.evaluate(t=>document.getElementById('lySeek').oninput({target:{value:t}}),t);
    const transform=selector=>page.$eval(selector,el=>getComputedStyle(el).transform);
    const waitOn=async button=>{
      await page.click(button);
      await page.waitForSelector('body.playing');
      await page.waitForFunction(()=>!document.querySelector('#media').seeking);
    };
    const waitOff=async button=>{
      await page.click(button);
      await page.waitForSelector('body:not(.playing)');
    };
    const slide=async(host,button)=>{
      const pill=()=>page.$eval(host,el=>[new DOMMatrix(getComputedStyle(el,'::before').transform).m41,
        el.querySelector('[aria-pressed=true]').offsetLeft]);
      const [start]=await pill();
      await page.click(button);
      await page.waitForTimeout(55);
      const [mid,end]=await pill();
      assert.ok(mid>start&&mid!==end,host+' should slide into place');
      await page.waitForTimeout(465);
      assert.equal((await pill())[0],end);
    };
    for(const id of ['aurora','titanium','chromatic']){
      await choose(id);
      await seek(16.15);
      await page.waitForTimeout(240);
      // Simulate a dense roll with B3 immediately below the C4 octave mark.
      const axis=await page.evaluate(()=>{
        const draw=Roll.draw,labels=[];
        Roll.draw=(canvas,s)=>{
          const ctx=canvas.getContext('2d'),text=ctx.fillText;
          const f=Music.at(s.track,s.t),value=f.value;
          ctx.fillText=function(str,x,y,...args){
            if(x<98&&/^[A-G][0-9]$/.test(str))labels.push([str,y]);
            text.call(this,str,x,y,...args);
          };
          try{
            f.value=59;
            return draw(canvas,{...s,track:{...s.track,fullLow:22,fullHigh:94}});
          }finally{ctx.fillText=text;f.value=value;Roll.draw=draw}
        };
        document.querySelector('#lySeek').oninput({target:{value:16.15}});
        return labels;
      });
      assert.ok(axis.some(([name])=>name==='B3'));
      assert.ok(axis.every(([,y],i)=>!i||Math.abs(y-axis[i-1][1])>=13));
      await seek(16.15);
      const box=await page.locator('#plot').boundingBox();
      const note=await page.textContent('#note');
      const position=await page.$eval('#media',el=>el.currentTime);
      for(const x of [10,44]){
        await page.mouse.move(box.x+x,box.y+90);
        await page.mouse.down();
        await page.waitForTimeout(100);
        const strike=page.locator('.key-strike');
        assert.ok(await strike.isVisible());
        assert.ok(await strike.evaluate(el=>el.offsetWidth>0&&getComputedStyle(el).boxShadow!=='none'));
        await page.mouse.move(box.x+150,box.y+100);
        await page.mouse.up();
        await strike.waitFor({state:'detached'});
        assert.equal(await page.textContent('#note'),note);
        assert.equal(await page.$eval('#media',el=>el.currentTime),position);
      }
    }
    await choose('aurora');
    await seek(16.15);
    await page.waitForSelector('#pitchAura');
    const ring=()=>page.$eval('#pitchAura',el=>{
      const r=el.getBoundingClientRect();
      return [r.x+r.width/2,r.y+r.height/2,r.width];
    });
    const [x,y]=await ring(),sizes=[];
    for(let i=0;i<6;i++){
      await page.waitForTimeout(75);
      const [cx,cy,w]=await ring();
      assert.ok(Math.abs(x-cx)<.5&&Math.abs(y-cy)<.5,'halo drifted away from the pitch marker');
      sizes.push(w);
    }
    assert.ok(Math.max(...sizes)-Math.min(...sizes)>4);
    await slide('.header-row nav','#statsView');
    await page.click('#pitchView');
    await slide('#stems','[data-stem=vocal]');
    await page.click('[data-stem=mix]');
    await seek(16.15);
    const read=()=>page.evaluate(()=>[
      getComputedStyle(document.querySelector('#art')).transform,
      document.querySelector('#strobe').getAttribute('transform'),
      document.querySelector('#lyCurrent').style.getPropertyValue('--sweep'),
      document.querySelector('#stems button').style.getPropertyValue('--level'),
      [...document.querySelectorAll('#beatDots i')].findIndex(el=>el.classList.contains('lit'))
    ]);
    const old=await read();
    await waitOn('#play');
    await page.waitForTimeout(890);
    const next=await read();
    for(let i=0;i<old.length;i++)assert.notEqual(old[i],next[i],'stationary indicator '+i);
    assert.ok((await page.textContent('#lyFollowing')).trim().length>4);
    await waitOff('#play');
    await page.waitForTimeout(110);
    const parked=await transform('#art');
    await page.waitForTimeout(240);
    assert.equal(parked,await transform('#art'));
    await seek(16.15);
    await page.click('#ab');
    await seek(16.85);
    await page.click('#ab');
    await waitOn('#play');
    await page.waitForFunction(()=>document.querySelector('#media').currentTime>16.62);
    await page.waitForFunction(()=>document.querySelector('#media').currentTime<16.5);
    await waitOff('#play');
    await page.click('#ab');
    console.log('Prism Aurora · halo, selection slides, lyric sweep, level, beat, disc and A/B playback');
    await choose('titanium');
    await seek(16.15);
    // Sample a short tone, pan the view slightly, then check that the caps
    // decay in their own columns and reset on a discontinuous seek.
    const caps=await page.evaluate(()=>{
      const rate=16000;
      const input=Float32Array.from({length:rate*2},(_,i)=>i<rate*.14?Math.sin(i*2*Math.PI*440/rate):0);
      const spec=createSpectrogram(input,rate);
      const ctx=document.createElement('canvas').getContext('2d');
      const fill=ctx.fillRect.bind(ctx);
      let positions,now=0;
      ctx.fillRect=(x,y,w,h)=>{if(h===2)positions.push([x,y]);fill(x,y,w,h)};
      function read(t,jump=false){
        positions=[]; now+=50;
        spec.scope(ctx,0,0,760,105,t,t+1,Theme.current,{animated:true,jump,now,dt:.05});
        return positions;
      }
      return [read(0),read(.19),read(.21),read(.23,true)];
    });
    assert.ok(caps[0].length>0&&caps[1].length>0);
    assert.equal(caps[0][0][0],caps[1][0][0]);
    assert.ok(caps[2][0][1]>caps[1][0][1]);
    assert.deepEqual(caps[3],[]);
    for(const id of ['statsView','reviewView','videoView','pitchView','library']){
      await page.click('#'+id);
      if(id==='library')await page.keyboard.press('Escape');
      await page.keyboard.press('Space');
      assert.equal(await page.$eval('#'+id,el=>getComputedStyle(el).outlineStyle),'none',id);
      await page.keyboard.press('Space');
    }
    await page.click('#pitchView');
    await page.keyboard.press('Tab');
    assert.ok(await page.$eval('#statsView',el=>el.matches(':focus-visible')&&getComputedStyle(el).outlineStyle==='solid'));
    for(const id of ['live','import','appearance','settings','help','play','reel','curve']){
      // Focus by mouse without triggering the microphone or file picker.
      const b=await page.locator('#'+id).boundingBox();
      await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
      await page.mouse.down();
      await page.mouse.move(1,1);
      await page.mouse.up();
      await page.keyboard.press('Space');
      assert.ok(await page.$eval('#'+id,el=>el===document.activeElement&&getComputedStyle(el).outlineStyle==='none'),id);
      await page.keyboard.press('Space');
    }
    await seek(16.15);
    const wheel=()=>transform('#reel svg');
    const start=await wheel(),coil=await transform('.coil div');
    await waitOn('#reel');
    await page.waitForTimeout(480);
    assert.notEqual(await wheel(),start);
    assert.notEqual(await transform('.coil div'),coil);
    await waitOff('#reel');
    const coasting=await wheel();
    await page.waitForTimeout(230);
    assert.notEqual(await wheel(),coasting);
    await page.waitForTimeout(1250);
    const stopped=await wheel();
    await page.waitForTimeout(180);
    assert.equal(await wheel(),stopped);
    for(let i=0;i<3;i++){
      const input=page.locator('#encoders input').nth(i);
      const bounds=await page.locator('#encoders i').nth(i).boundingBox();
      const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
      const value=Number(await input.inputValue());
      await page.mouse.move(x-16,y+5);
      await page.mouse.down();
      assert.equal(Number(await input.inputValue()),value);
      await page.mouse.move(x-16,y-5,{steps:5});
      assert.ok(Math.abs(Number(await input.inputValue())-value-13)<=1);
      await page.mouse.move(x-16,y+5,{steps:5});
      await page.mouse.up();
      assert.equal(Number(await input.inputValue()),value);
    }
    const knob=()=>page.$eval('#encoders i',el=>getComputedStyle(el,'::before').transform);
    const zero=await knob();
    await page.locator('#encoders input').first().press('End');
    await page.waitForTimeout(70);
    const turning=await knob();
    await page.waitForTimeout(320);
    assert.notEqual(zero,turning);
    assert.notEqual(turning,await knob());
    await page.keyboard.press('Home');
    console.log('VFD Titanium · coil, rotary control, tape acceleration, coast and stop');
    await choose('chromatic');
    await seek(16.15);
    const vinyl=()=>transform('#vinyl i');
    const origin=await vinyl();
    await waitOn('#vinyl');
    assert.equal(await page.isVisible('.summary .eq'),false,'the old cover badge must not cover metadata');
    await page.waitForTimeout(410);
    await waitOff('#vinyl');
    await page.waitForTimeout(120);
    const frozen=await vinyl();
    assert.notEqual(frozen,origin);
    await page.waitForTimeout(220);
    assert.equal(frozen,await vinyl());
    await waitOn('#vinyl');
    await page.waitForTimeout(220);
    assert.notEqual(frozen,await vinyl());
    await waitOff('#vinyl');
    const shifts=()=>page.evaluate(()=>document.getAnimations().filter(a=>a.id==='lyric-shift').length);
    await page.click('#folioLines button[aria-current] + button');
    assert.ok(await shifts()>0);
    await page.waitForTimeout(400);
    assert.equal(await shifts(),0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#folioLines button[aria-current] + button');
    assert.equal(await shifts(),0);
    await waitOn('#vinyl');
    await page.waitForTimeout(230);
    assert.equal(await vinyl(),'none');
    await choose('aurora');
    await page.waitForTimeout(190);
    assert.equal(await page.isVisible('#pitchAura'),false);
    assert.equal(await transform('#art'),'none');
    await waitOff('#play');
    assert.deepEqual(errors,[]);
    console.log('Chromatic Sculpture · record pause/resume, lyric slides and reduced motion');
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
