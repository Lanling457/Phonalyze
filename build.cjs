// node build.cjs — create an offline, single-file copy without a bundler.
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const version=read('Cargo.toml').match(/^version = "([^"]+)"/m)[1];
const scripts = ['<script type="text/plain" id="pcmWorklet">\n'+read('worklet.js')+'</script>'];
const html = read('index.html')
  .replace(/(<small id="version">)v[^<]+/, (_, tag)=>tag+'v'+version)
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, file) => '<style>\n'+read(file)+'\n</style>')
  .replace(/  <script defer src="([^"]+)"><\/script>\s*\n/g, (_, file) => {
    scripts.push('<script>\n'+read(file).replace(/<\/script/gi,'<\\/script')+'\n</script>');
    return '';
  })
  .replace('</body>', () => scripts.join('\n')+'\n</body>');
fs.writeFileSync(path.join(__dirname,'Phonalyze.html'), html);
console.log('Phonalyze.html · '+Buffer.byteLength(html)+' bytes');
