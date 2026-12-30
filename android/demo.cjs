require('../demo.js')
require('../music.js')
const fs=require('node:fs')
const d=createDemo()
for(const [name,a,minus] of [['mix',d.samples],['voice',d.voice],['back',d.samples,d.voice]]){
 Music.wave(a,d.sampleRate,null,minus).arrayBuffer().then(b=>fs.writeFileSync('build/assets/'+name+'.wav',Buffer.from(b)))
}
