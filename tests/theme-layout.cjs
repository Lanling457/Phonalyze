// Run separately from the dependency-free suite. Only this browser check uses Playwright.
const {chromium}=require(require.resolve('playwright-core',{paths:[__dirname+'/../.tools/qa']}));
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const output=path.resolve('.tools','theme-screens');
fs.mkdirSync(output,{recursive:true});
async function check(){
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
  try{
    const errors=[];
    for(const [width,height,scale] of [[1440,900,1],[860,640,1],[1280,720,1.5],[1100,660,1],[1920,1080,1]]){
      const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:scale,reducedMotion:'reduce'});
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>errors.push(e.message));
      const open=async()=>{
        await page.goto(pathToFileURL(path.resolve('Phonalyze.html')).href);
        await page.waitForFunction(()=>document.querySelector('#keyName').textContent!=='分析中…' && Theme.cover);
      };
      const snapshot=async(name,selectors)=>{
        await page.waitForTimeout(200);
        const hidden=await page.evaluate(selectors=>selectors.filter(selector=>{
          const el=document.querySelector(selector);
          const b=el.getBoundingClientRect();
          const x=b.left+b.width/2,y=b.top+b.height/2;
          return !b.width || !b.height || b.left<-.5 || b.right>innerWidth+.5 ||
            b.bottom>innerHeight+1 || !el.contains(document.elementFromPoint(x,y));
        }),selectors);
        await page.screenshot({path:path.join(output,width+'-'+name+'.png')});
        assert.deepEqual(hidden,[],width+' '+name+' inaccessible: '+hidden);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      };
      await open();
      const saved='phonalyze-appearance-v1';
      if(width===1440){
        for(const [mode,replacement] of [['glacier','chromatic'],['midnight','aurora'],['sakura','aurora'],['studio','titanium']]){
          await page.evaluate(([key,mode])=>localStorage.setItem(key,JSON.stringify({mode,pitchColor:'#75eabb'})),[saved,mode]);
          await open();
          assert.deepEqual(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),saved),{mode:replacement,pitchColor:'#75eabb'});
        }
      }
      if(width===1100){
        // Simulate the native caption and engine selector at the rail breakpoint.
        await page.evaluate(()=>{
          const bar=document.createElement('div');bar.id='desktopCaption';document.body.prepend(bar);
          document.querySelector('#engine').hidden=false;document.querySelector('#engine b').textContent='快速分离';
        });
      }
      const wave=await page.locator('#waveform').boundingBox();
      await page.mouse.click(wave.x+wave.width*.33,wave.y+10);
      const choose=async id=>{
        await page.click('#appearance');
        await page.click('[data-palette='+id+']');
        await page.click('#appearanceClose');
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),id);
      };
      const plotImages=new Set();
      for(const id of ['aurora','titanium','chromatic','album']){
        await choose(id);
        await snapshot(id,['#pitchView','#appearance','#settings','#plot','#play','#videoView','#reviewView','#export',
          '#keys','#curve','#blocks','#spectrum','#minConfidence','#expand','#zoom','#lyrics','#import','#sing',
          '#stems button','#help','#now','#seek','#note','#speed','#back','#forward',
          ...(id==='titanium'&&width>=1100?['#reel','#encoders input','#switches button']:[]),
          ...(id==='chromatic'&&width>=1100?['#vinyl']:[])]);
        const count=await page.locator('.theme-choices button').count();
        assert.equal(count,3);
        const raster=await page.evaluate(()=>{
          const c=document.getElementById('plot');
          const ctx=c.getContext('2d');
          return [...ctx.getImageData(c.width-10,c.height-2,1,1).data].join();
        });
        plotImages.add(raster);
        if(id==='album')continue;
        if(id==='titanium'||id==='chromatic'){
          await page.click('#scopeMode');
          assert.equal(await page.textContent('#scopeMode'),id==='titanium'?'峰值电平':'分层频带');
          await page.click('#scopeMode');
          assert.equal(await page.textContent('#scopeMode'),'精细频谱');
        }
        if(id==='titanium'&&width>=1100){
          await page.click('#mute');
          assert.equal(await page.locator('#encoders input').last().inputValue(),'0');
          await page.click('#mute');
          assert.equal(await page.locator('#encoders input').last().inputValue(),await page.inputValue('#volume'));
          await page.locator('#encoders input').first().focus();
          await page.keyboard.press('ArrowRight');
          assert.equal(await page.inputValue('#minConfidence'),'1');
          await page.keyboard.press('Home');
          assert.equal(await page.inputValue('#minConfidence'),'0');
        }
        if(id==='chromatic'&&width>=1100){
          await page.click('#folioLines button[aria-current] + button');
          assert.equal(await page.textContent('#now'),await page.textContent('#folioLines [aria-current] time'));
          await page.click('#lyrics');
          assert.equal(await page.isVisible('#folioLyrics'),false);
          await page.click('#lyrics');
          assert.equal(await page.isVisible('#folioLyrics'),true);
        }
        if(height>=700){
          const b=await page.locator('#scoreMap').boundingBox();
          await page.mouse.click(b.x+b.width*.35,b.y+b.height*.5);
          assert.match(await page.textContent('#now'),/^00:19/);
        }
        await page.click('#expand');
        await snapshot(id+'-focus',['#plot','#expand','#curve','#play']);
        await page.click('#expand');
        await page.click('#statsView');
        await snapshot(id+'-stats',['#insights','.is-held','#appearance','#play']);
        if(width>=1440){
          assert.equal(await page.locator('.is-wheel svg text').count(),12);
          assert.ok(await page.isVisible('.is-wheel'));
        }
        await page.click('#reviewView');
        await snapshot(id+'-review',['#review','#statsView','#play']);
        await page.click('#videoView');
        await snapshot(id+'-studio',['#filmStage','#filmStart','#videoClose','[data-panel=output]']);
        await page.click('[data-panel=output]');
        await page.selectOption('#filmTheme',id);
        assert.equal(await page.inputValue('#filmTheme'),id);
        await page.selectOption('#filmTheme','follow');
        await page.click('#videoClose');
        await page.click('#pitchView');
      }
      assert.equal(plotImages.size,4,'spectrum did not change with theme');
      if(width===1440){
        // A theme switch during playback must not reattach or reload the media.
        await page.click('#play');
        await page.waitForFunction(()=>document.querySelector('#media').currentTime>19.2);
        const start=await page.evaluate(()=>document.querySelector('#media').currentTime);
        for(const id of ['titanium','chromatic','aurora','album'])await choose(id);
        assert.equal(await page.evaluate(t=>{const m=document.querySelector('#media');return !m.paused&&m.currentTime>t},start),true);
        await page.click('#play');
      }
      await page.click('#appearance');
      await snapshot('picker',['#albumTheme','#themeDefault','#appearanceClose']);
      await page.locator('#pitchColor').fill('#ffeedd');
      await page.keyboard.press('Escape');
      await open();
      assert.deepEqual(await page.evaluate(()=>[Theme.mode,Theme.current.pitch]),['album','#ffeedd']);
      await choose('chromatic');
      await page.click('#statsView');
      await snapshot('stats',['#insights','#appearance']);
      await page.click('#videoView');
      await page.click('[data-panel=output]');
      await page.selectOption('#filmTheme','titanium');
      const preview=()=>page.evaluate(()=>document.querySelector('#filmPreview').toDataURL().slice(0,5000));
      const fixed=await preview();
      await choose('aurora');
      assert.equal(await preview(),fixed,'explicit video palette changed with workspace');
      await snapshot('video',['#filmStage','#filmStart','#videoClose']);
      await page.selectOption('#filmTheme','follow');
      assert.notEqual(await preview(),fixed);
      if(width===1440){
        // Verify theme switching on an actual editable composition, including
        // the independent spectrum, with the same playback time and geometry.
        await page.evaluate(()=>{
          for(const id of ['waveform','progress','liveNote','keyTempo','spectrum','distribution','stats']){
            const input=document.querySelector('#layerList [data-layer="'+id+'"]');
            if(!input.checked)input.click();
          }
          document.querySelector('#autoLayout').click();
          const build=window.createVideoScene;
          window.createVideoScene=(cv,project,...rest)=>{
            window.lastLayerLayout=JSON.stringify(project.layers);
            return build(cv,project,...rest);
          };
        });
        const layouts=new Set(),frames=new Set();
        for(const style of ['aurora','chromatic','titanium','follow']){
          await page.selectOption('#filmTheme',style);
          const shape=await page.evaluate(()=>window.lastLayerLayout);
          assert.ok(JSON.parse(shape).find(l=>l.id==='spectrum'&&l.visible));
          layouts.add(shape);
          const raster=await page.evaluate(()=>document.querySelector('#filmPreview').toDataURL());
          if(style==='follow')assert.equal(raster,[...frames][0]);
          frames.add(raster);
        }
        assert.equal(layouts.size,1);
        assert.equal(frames.size,3);
      }
      await page.click('[data-layout=tall]');
      await snapshot('portrait',['#filmStage','#filmStart']);
      await page.click('#videoClose');
      await page.click('#appearance');
      await page.click('#themeDefault');
      assert.equal(await page.evaluate(()=>Theme.mode),'aurora');
      console.log('Verified',width,height,'DPR',scale);
      await page.close();
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
