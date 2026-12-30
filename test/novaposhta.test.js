const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFDict, PDFName, degrees } = require('pdf-lib');
const { seal, unseal, fingerprint, publicAccount, createAccountStore } = require('../services/novaposhta-accounts');
const { printNovaPoshtaDocuments, printUrl, validateApiKey, loadPdf, composeA4Labels, a4LabelPlacement } = require('../services/novaposhta-print');

const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);
const accounts = [{id:'a',name:'Основний',apiKey:KEY_A},{id:'b',name:'Другий',apiKey:KEY_B}];
const TTN_A = '20450000000001', TTN_B = '20450000000002', TTN_UNKNOWN = '20450000000003';
async function pdf() {
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  return Buffer.from(await doc.save());
}
function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300, status,
    json: async () => data,
    buffer: async () => Buffer.isBuffer(data) ? data : Buffer.from(String(data))
  };
}

test('keys are encrypted, authenticated, randomized and never returned by publicAccount', () => {
  const secret='a-long-stable-secret-for-testing';
  const encrypted=seal(KEY_A,secret);
  assert.ok(!encrypted.includes(KEY_A));
  assert.notEqual(encrypted,seal(KEY_A,secret));
  assert.equal(unseal(encrypted,secret),KEY_A);
  assert.throws(()=>unseal(encrypted,'other-secret'));
  assert.throws(()=>seal(KEY_A,''));
  assert.equal(fingerprint(KEY_A,secret),fingerprint(KEY_A,secret));
  assert.notEqual(fingerprint(KEY_A,secret),fingerprint(KEY_B,secret));
  assert.deepEqual(publicAccount(accounts[0]),{id:'a',name:'Основний',keyMasked:'••••••••aaaa'});
});

test('migrates legacy database key once, reads it securely, and does not resurrect a deleted key from environment', async () => {
  const stored = new Map([['NOVAPOSHTA_API_KEY', KEY_A]]);
  const rows = [];
  async function query(sql, args = []) {
    if (sql.startsWith('SELECT value FROM app_settings')) return {rows:stored.has(args[0])?[{value:stored.get(args[0])}]:[]};
    if (sql.startsWith('INSERT INTO novaposhta_accounts')) {
      const [id,name,api_key_cipher,key_fingerprint]=args;
      rows.push({id,name,api_key_cipher,key_fingerprint}); return {rows:[]};
    }
    if (sql.startsWith('DELETE FROM app_settings')) { stored.delete(args[0]); return {rows:[]}; }
    if (sql.startsWith('INSERT INTO app_settings')) { stored.set(args[0],args[1]); return {rows:[]}; }
    if (sql.startsWith('SELECT id, name, api_key_cipher')) return {rows};
    if (sql.startsWith('DELETE FROM novaposhta_accounts')) {
      const i=rows.findIndex(row=>row.id===args[0]);
      if(i>=0) rows.splice(i,1);
      return {rows:[],rowCount:i>=0?1:0};
    }
    return {rows:[]};
  }
  const pool={query,connect:async()=>({query,release(){}})};
  const options={secret:'test-long-encryption-secret',legacyKey:KEY_B};
  const store=createAccountStore(pool,options);
  const list=await store.list();
  assert.equal(list.length,1);
  assert.equal(list[0].apiKey,KEY_A);
  assert.notEqual(rows[0].api_key_cipher,KEY_A);
  assert.ok(!stored.has('NOVAPOSHTA_API_KEY'));
  assert.equal((await store.list()).length,1);
  await store.remove(list[0].id);
  assert.deepEqual(await createAccountStore(pool,options).list(),[]);
});

test('mixed Nova Poshta accounts return successful PDF files in requested order and report failed TTN', async () => {
  const good=await pdf();
  const owners=new Map([[TTN_A,KEY_A],[TTN_B,KEY_B]]);
  const printCalls=[];
  const fetchImpl=async(url,options) => {
    if (options.method==='POST') {
      const body=JSON.parse(options.body);
      const ttn=body.methodProperties.IntDocNumber;
      return response({success:true,data:owners.get(ttn)===body.apiKey?[{IntDocNumber:ttn}]:[]});
    }
    const [,ttn,key] = url.match(/\/orders\/(\d+)\/type\/pdf.*\/apiKey\/(\w+)$/);
    printCalls.push({ttn,key,url});
    if(owners.get(ttn)===key) return response(good);
    // Wrong key returns a web page, not a label, even if status is 200.
    return response('<html>Unavailable</html>');
  };
  const result=await printNovaPoshtaDocuments([TTN_B,TTN_UNKNOWN,TTN_A],accounts,'label100',{fetchImpl});
  assert.deepEqual(result.map(r=>r.ttn),[TTN_B,TTN_UNKNOWN,TTN_A]);
  assert.equal(result[0].accountName,'Другий');
  assert.equal(result[2].accountName,'Основний');
  assert.ok(result[0].buffer && result[2].buffer);
  assert.ok(result[1].error && !result[1].buffer);
  assert.ok(!result[1].error.includes(KEY_A));
  assert.ok(printCalls.every(c=>c.url.includes('printMarking100x100') && c.url.includes('/zebra/zebra/')));
  assert.ok(!printCalls.some(c=>c.ttn===TTN_B && c.key===KEY_A));
});

test('fallback printing works even if lookup fails; invalid PDF or keys are rejected safely', async () => {
  const good=await pdf();
  const fetchImpl=async(url,options) => {
    if(options.method==='POST') throw new Error('simulated unavailable');
    if(url.endsWith(KEY_B)) return response(good);
    return response('%PDF-1.7 corrupted');
  };
  const result=await printNovaPoshtaDocuments([TTN_A],accounts,'invoice',{fetchImpl});
  assert.equal(result[0].accountId,'b');
  assert.ok(printUrl(TTN_A,KEY_A,'invoice').includes('/printDocument/'));
  assert.equal((await printNovaPoshtaDocuments(['invalid'],accounts,'invoice',{fetchImpl}))[0].error.includes('Некоректний'),true);
  assert.ok((await printNovaPoshtaDocuments([TTN_A],[],'invoice',{fetchImpl}))[0].error.includes('Не додано'));
  assert.ok((await printNovaPoshtaDocuments([TTN_A],[accounts[0]],'invoice',{fetchImpl}))[0].error);
  await assert.rejects(()=>loadPdf(Buffer.from('<html>not pdf</html>')));
});

test('validation requires a positive API response and does not disclose keys', async () => {
  assert.deepEqual(await validateApiKey(KEY_A,async()=>response({success:true,data:[]})),{ok:true});
  assert.deepEqual(await validateApiKey(KEY_A,async()=>response({success:false,errors:[KEY_A]})),{ok:false,unavailable:false});
  assert.deepEqual(await validateApiKey(KEY_A,async()=>{throw new Error(KEY_A)}),{ok:false,unavailable:true});
});

test('A4 grid uses six 85×85 mm cells, with intact aspect ratio and correct row-major order', async () => {
  const mm = n => n * 72 / 25.4;
  const source = await PDFDocument.create();
  for (let i=1;i<=7;i++) {
    const page=source.addPage([mm(100),mm(100)]);
    page.drawText('Test label '+i,{x:10,y:20,size:12});
    if(i===2)page.setRotation(degrees(90));
  }
  const output=await PDFDocument.load(await composeA4Labels([{buffer:Buffer.from(await source.save()),npLabel:true}]));
  assert.equal(output.getPageCount(),2);
  for(const [index,page] of output.getPages().entries()){
    const xObjects=page.node.Resources().lookup(PDFName.of('XObject'),PDFDict);
    assert.equal(xObjects.keys().length,index===0?6:1);
    assert.ok(Math.abs(page.getWidth()-mm(210))<0.01);
    assert.ok(Math.abs(page.getHeight()-mm(297))<0.01);
  }
  for(let i=0;i<6;i++){
    const p=a4LabelPlacement(i,mm(100),mm(100));
    assert.ok(Math.abs(p.width-mm(85))<0.01);
    assert.ok(Math.abs(p.height-mm(85))<0.01);
    assert.ok(Math.abs(p.x-mm(i%2*105+10))<0.01);
    assert.ok(Math.abs(p.y-mm(297-(Math.floor(i/2)+1)*99+7))<0.01);
  }
  const p=a4LabelPlacement(0,mm(100),mm(70));
  assert.ok(Math.abs(p.width/p.height-100/70)<1e-9);
  assert.ok(printUrl(TTN_A,KEY_A,'a4labels').includes('/printMarking100x100/'));
});

test('A4 grid preserves native carrier pages and all parcel labels without reordering',async()=>{
  const mm=n=>n*72/25.4;
  async function doc(w,h,n=1){
    const file=await PDFDocument.create();
    for(let i=0;i<n;i++){const p=file.addPage([mm(w),mm(h)]);p.drawText('Label '+i,{x:10,y:20,size:12});}
    return Buffer.from(await file.save());
  }
  const np=await doc(100,100,2), other=await doc(110,120), unusual=await doc(210,297);
  const out=await PDFDocument.load(await composeA4Labels([
    {buffer:np,npLabel:true},{buffer:other,npLabel:false},{buffer:np,npLabel:true},{buffer:unusual,npLabel:true},{buffer:np,npLabel:true}
  ]));
  const dims=out.getPages().map(p=>[Math.round(p.getWidth()/mm(1)),Math.round(p.getHeight()/mm(1))]);
  assert.deepEqual(dims,[[210,297],[110,120],[210,297],[210,297],[210,297]]);
});
