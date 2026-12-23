const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const theme=require('../theme.js');
const root=path.resolve(__dirname,'..');
const files=fs.readdirSync(root);
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const palettes=[...theme.names.map(id=>theme.palette(id)),
  ...['#ffff00','#ff0066','#70ffaa','#222266','#34aeff'].map(seed=>theme.palette('album',seed))];

test('theme roles are complete, readable on panels and safe for video workers',()=>{
  for(const p of palettes){
    assert.deepEqual(structuredClone(p),p);
    assert.deepEqual(Object.keys(p).sort(),Object.keys(theme.current).sort());
    assert.ok(p.spectrum.length>=3 && p.spectrum.every(c=>/^#[\da-f]{6}$/i.test(c)));
    for(const bg of ['card','raised','bg']){
      for(const role of ['fg','secondary','muted','accent','signal','take','danger']){
        assert.ok(theme.ratio(p[role],p[bg])>=4.5,p.name+' '+role+' on '+bg);
      }
    }
    for(const bg of ['accent','accentSoft','accentHover']){
      assert.ok(theme.ratio(p.onAccent,p[bg])>=4.5,p.name+' on '+bg);
    }
    assert.ok(theme.ratio(p.accentSoft,p.selected)>=4.5,p.name);
  }
});
test('cover analysis ignores neutral pixels and falls back to Midnight',()=>{
  assert.equal(theme.dominant([1,1,1,255,255,255,255,255,255,12,2,0]),null);
  assert.equal(theme.dominant([255,80,60,255,255,80,60,255,10,50,240,255]),'#ff503c');
  for(const id of ['album','invalid','constructor']){
    assert.deepEqual(theme.palette(id,null),theme.palette('midnight'));
  }
});
test('low contrast user colours are adjusted without changing text or other palettes',()=>{
  for(const id of theme.names){
    const original=theme.palette(id);
    const changed=theme.palette(id,null,original.card);
    assert.ok(theme.ratio(changed.pitch,changed.grid)>=4);
    assert.equal(changed.signal,original.signal);
    assert.equal(theme.palette(id).pitch,original.pitch);
    assert.equal(theme.palette(id,null,'not a colour').pitch,original.pitch);
  }
});
test('UI styles and renderers reference defined theme roles rather than literal colours',()=>{
  const vars=new Set(['percent','shift','scape']);
  for(const [key,value] of Object.entries(theme.current)){
    if(typeof value==='string' && value.startsWith('#'))vars.add(key.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()));
  }
  const css=files.filter(f=>f.endsWith('.css')).map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g,'');
  const literal=/#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(\s*[\d.]/i;
  for(const [,declarations] of css.matchAll(/\{([^{}]*)\}/g)){
    assert.doesNotMatch(declarations,literal);
    for(const [,key] of declarations.matchAll(/--([\w-]+)\s*:/g))vars.add(key);
  }
  for(const [,key] of css.matchAll(/var\(--([\w-]+)/g))assert.ok(vars.has(key),'missing --'+key);
  for(const file of files.filter(f=>f.endsWith('.js') && f!=='theme.js')){
    // The original demo illustration has fixed colours, like imported cover art.
    const source=file==='icons.js'?read(file).split('const stars')[0].split('let stars')[0]:read(file);
    assert.doesNotMatch(source.match(/['"\x60]#[a-f\d]{3,8}['"\x60]/i)?.[0]||'',literal,file);
    for(const [,key] of source.matchAll(/\bpaint\.(\w+)/g)){
      assert.ok(Object.hasOwn(theme.current,key),file+' missing '+key);
    }
  }
});
