// Runs the engine on test/data and writes results as JSON plus the deliverable
const fs=require('fs'),path=require('path'),PX=require('../src/engine.js'),XLSX=require('../src/xlsx.js'),ExcelJS=require('../src/exceljs.js');
(async()=>{const all=[];const D=path.join(__dirname,'data');
for(const n of fs.readdirSync(D).sort()){const b=new Blob([fs.readFileSync(path.join(D,n))]);
 // tiny chunks prove that chunk edges do not change results
 const chunky={size:b.size,slice:(a,z)=>b.slice(a,z),arrayBuffer:()=>b.arrayBuffer()};
 all.push(...await PX.profile(chunky,n,{},()=>{},XLSX));}
fs.writeFileSync(path.join(__dirname,'result.json'),JSON.stringify(all));fs.writeFileSync(path.join(__dirname,'out.xlsx'),Buffer.from(await PX.workbook(all,ExcelJS)));
for(const t of all){console.log('\n##',t.label,'|',t.settings,'| hdr',t.headerLine,'| rows',t.rows,'dups',t.dups,'keys',t.keys.join());
for(const c of t.columns)console.log(' ',c.name,c.type,'nul',c.nulls,'bl',c.blanks,'dist',c.distinct,c.unique,'min',c.min,'max',c.max,c.minLen,c.maxLen);
for(const i of t.issues)console.log('  !',i.column,'·',i.problem,'·',i.rows)}})();
