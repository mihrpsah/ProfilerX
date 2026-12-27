// node build.js : packs src/ into the single offline file ProfilerX.html
const fs = require('fs'), path = require('path'), at = f => path.join(__dirname, 'src', f);
// ExcelJS 4.4.0 writes a sheet's extLst (data bars) before legacyDrawing (cell notes).
// The format needs extLst last, and Excel shows a repair prompt otherwise.
function patch(f, code) {
  if (f !== 'exceljs.js') return code;
  const ext = 'this.map.extLst.render(e,t),', next = 't.rels&&t.rels.forEach(t=>{t.Type===o.VmlDrawing&&e.leafNode("legacyDrawing",{"r:id":t.Id})}),';
  if (code.split(ext + next).length !== 2) throw new Error('ExcelJS changed: check the extLst patch');
  return code.replace(ext + next, () => next + ext);
}
let page = fs.readFileSync(at('page.html'), 'utf8');
for (const [mark, f] of [['/*XLSX*/', 'xlsx.js'], ['/*EXCELJS*/', 'exceljs.js'], ['/*ENGINE*/', 'engine.js']]) {
  const code = patch(f, fs.readFileSync(at(f), 'utf8')).replace(/<!--/g, '<\\!--'); // same text to JavaScript, safe inside HTML
  if (/<\/script|<!--/i.test(code)) throw new Error(f + ' would end the script tag early');
  page = page.split(mark).join(code);
}
for (const [mark, f] of [['/*INTER*/', 'inter.woff2'], ['/*TIGHT*/', 'inter-tight.woff2']]) page = page.split(mark).join(fs.readFileSync(at(f)).toString('base64'));
fs.writeFileSync(path.join(__dirname, 'ProfilerX.html'), page);
console.log('ProfilerX.html', (page.length / 1048576).toFixed(1), 'MB');
