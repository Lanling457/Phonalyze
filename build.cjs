// node build.cjs — create an offline, single-file copy without a bundler.
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const scripts = [];
const html = read('index.html')
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, file) => '<style>\n'+read(file)+'\n</style>')
  .replace(/  <script defer src="([^"]+)"><\/script>\s*\n/g, (_, file) => {
    scripts.push('<script>\n'+read(file).replace(/<\/script/gi,'<\\/script')+'\n</script>');
    return '';
  })
  .replace('</body>', () => scripts.join('\n')+'\n</body>');
fs.writeFileSync(path.join(__dirname,'Phonalyze.html'), html);
console.log('Phonalyze.html · '+Buffer.byteLength(html)+' bytes');
