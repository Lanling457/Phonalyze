// Run separately from the dependency-free suite. Only this browser check uses Playwright.
const {chromium}=require(require.resolve('playwright-core',{paths:[__dirname+'/../.tools/qa']}));
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const output=path.resolve('.tools','theme-screens');
fs.mkdirSync(output,{recursive:true});
async function check(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const errors=[];
    for(const [width,height,scale] of [[1440,900,1],[860,640,1],[1280,720,1.5]]){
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
      const wave=await page.locator('#waveform').boundingBox();
      await page.mouse.click(wave.x+wave.width*.33,wave.y+10);
      const choose=async id=>{
        await page.click('#appearance');
        await page.click('[data-palette='+id+']');
        await page.click('#appearanceClose');
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),id);
      };
      const plotImages=new Set();
      for(const id of ['midnight','glacier','studio','sakura','album']){
        await choose(id);
        await snapshot(id,['#pitchView','#appearance','#settings','#plot','#play','#videoView']);
        const raster=await page.evaluate(()=>{
          const c=document.getElementById('plot');
          const ctx=c.getContext('2d');
          return [...ctx.getImageData(c.width-10,c.height-2,1,1).data].join();
        });
        plotImages.add(raster);
      }
      assert.equal(plotImages.size,5,'spectrum did not change with theme');
      await page.click('#appearance');
      await snapshot('picker',['#albumTheme','#themeDefault','#appearanceClose']);
      await page.locator('#pitchColor').fill('#ffeedd');
      await page.keyboard.press('Escape');
      await open();
      assert.deepEqual(await page.evaluate(()=>[Theme.mode,Theme.current.pitch]),['album','#ffeedd']);
      await choose('glacier');
      await page.click('#statsView');
      await snapshot('stats',['#insights','#appearance']);
      await page.click('#videoView');
      await page.selectOption('#filmTheme','studio');
      const preview=()=>page.evaluate(()=>document.querySelector('#filmPreview').toDataURL().slice(0,5000));
      const fixed=await preview();
      await choose('sakura');
      assert.equal(await preview(),fixed,'explicit video palette changed with workspace');
      await snapshot('video',['#filmStage','#filmStart','#videoClose']);
      await page.selectOption('#filmTheme','follow');
      assert.notEqual(await preview(),fixed);
      await page.click('[data-layout=tall]');
      await snapshot('portrait',['#filmStage','#filmStart']);
      await page.click('#videoClose');
      await page.click('#appearance');
      await page.click('#themeDefault');
      assert.equal(await page.evaluate(()=>Theme.mode),'midnight');
      console.log('Verified',width,height,'DPR',scale);
      await page.close();
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
