const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {PDFDocument} = require('pdf-lib');
const {composeA4Labels} = require('../services/novaposhta-print');
test('print route merges Nova Poshta PDFs in selected order, keeps good PDF when another TTN fails',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../routes/orders.js'),'utf8');
  const handlers=new Map(), router={use(){}};
  for(const verb of ['get','post','put','delete']) router[verb]=(p,fn)=>handlers.set(verb+' '+p,fn);
  const rows=[
    {sd_id:'1',ttn:'20450000000001',carrier:'novaposhta'},
    {sd_id:'2',ttn:'20450000000002',carrier:'novaposhta'},
    {sd_id:'3',ttn:'20450000000003',carrier:'novaposhta'},
    {sd_id:'4',ttn:'20450000000004',carrier:'rozetkaDelivery'}
  ];
  const first=await PDFDocument.create();first.addPage([100,100]).drawText('first');
  const second=await PDFDocument.create();second.addPage([200,200]).drawText('second');
  const docs=new Map([[rows[0].ttn,Buffer.from(await first.save())],[rows[1].ttn,Buffer.from(await second.save())]]);
  const accounts=[{id:'a',name:'A',apiKey:'test-only-a'}, {id:'b',name:'B',apiKey:'test-only-b'}];
  let requestedTtns, requestedAccounts, requestedFormat, storedToken = '', receivedAuthorization;
  const rozetkaPdf = await PDFDocument.create(); rozetkaPdf.addPage([300,300]);
  const rozetkaBase64 = Buffer.from(await rozetkaPdf.save()).toString('base64');
  const stubs={
    express:{Router:()=>router},
    'node-fetch':async (url, options)=>{
      assert.ok(url.startsWith('https://rz-delivery.rozetka.ua/api/track/label?'));
      receivedAuthorization = options.headers.Authorization;
      return {ok:true,text:async()=>JSON.stringify({data:{label:rozetkaBase64}})};
    },
    pdfkit:function(){},
    'pdf-lib':{PDFDocument},
    '../db/pool':{query:async()=>({rows})},
    './auth':{authMiddleware(){}},
    '../assets':{fontRegularBase64:'',fontBoldBase64:'',orderFooterImageBase64:''},
    '../promAuth':{getPromCookies:async()=>null},
    '../services/novaposhta-accounts':{createAccountStore:()=>({list:async()=>accounts,getRozetkaToken:async()=>storedToken,setRozetkaToken:async value=>{storedToken=value;},removeRozetkaToken:async()=>{storedToken='';}}),publicAccount:x=>x},
    '../services/novaposhta-print':{validateApiKey:async()=>({ok:true}),loadPdf:async b=>b,composeA4Labels,printNovaPoshtaDocuments:async(ttns,accts,format)=>{
      requestedTtns=ttns;requestedAccounts=accts;requestedFormat=format;
      return ttns.map(ttn=>docs.has(ttn)?{ttn,accountName:'A',buffer:docs.get(ttn)}:{ttn,error:'Не знайдено'});
    }}
  };
  const module={exports:{}};
  vm.runInNewContext(code,{require:name=>{if(Object.hasOwn(stubs,name)) return stubs[name];throw new Error(name);},module,exports:module.exports,process:{env:{}},Buffer,console,Map,Set,URLSearchParams,AbortController,setTimeout,clearTimeout});
  const res={code:200,status(n){this.code=n;return this;},json(data){this.data=data;}};
  await handlers.get('post /print-ttn')({body:{sdIds:['2','4','3','1','2'],format:'label100'}},res);
  assert.equal(res.code,200);
  assert.deepEqual(Array.from(requestedTtns),[rows[1].ttn,rows[2].ttn,rows[0].ttn]);
  assert.equal(requestedAccounts.length,2);
  assert.equal(res.data.npReport.length,3);
  assert.equal(res.data.npReport[1].error,'Не знайдено');
  assert.ok(res.data.manualMessage.includes('Rozetka Delivery'));
  const merged=await PDFDocument.load(Buffer.from(res.data.pdfBase64,'base64'));
  assert.deepEqual(merged.getPages().map(p=>p.getWidth()),[200,100]);

  const response=()=>({code:200,status(n){this.code=n;return this;},json(data){this.data=data;}});
  let settings=response();
  await handlers.get('get /settings/rozetka')({},settings);
  assert.equal(settings.data.configured,false);
  settings=response();
  await handlers.get('put /settings/rozetka')({body:{apiKey:'Bearer invalid token'}},settings);
  assert.equal(settings.code,400);
  assert.equal(storedToken,'');
  const testToken='synthetic-only-key';
  settings=response();
  await handlers.get('put /settings/rozetka')({body:{apiKey:testToken}},settings);
  assert.equal(settings.code,200);
  assert.equal(settings.data.configured,true);
  assert.equal(storedToken,testToken);
  assert.ok(!JSON.stringify(settings.data).includes(testToken));
  settings=response();
  await handlers.get('get /settings/rozetka')({},settings);
  assert.equal(settings.data.source,'site');
  assert.ok(!JSON.stringify(settings.data).includes(testToken));

  const packed=response();
  await handlers.get('post /print-ttn')({body:{sdIds:['2','1'],format:'a4labels'}},packed);
  assert.equal(packed.code,200);
  assert.equal(requestedFormat,'a4labels');
  const sheet=await PDFDocument.load(Buffer.from(packed.data.pdfBase64,'base64'));
  assert.equal(sheet.getPageCount(),1);
  assert.ok(Math.abs(sheet.getPage(0).getWidth()-210*72/25.4)<0.01);
  assert.ok(Math.abs(sheet.getPage(0).getHeight()-297*72/25.4)<0.01);

  const withKey=response();
  await handlers.get('post /print-ttn')({body:{sdIds:['2','4','3','1'],format:'label100'}},withKey);
  assert.equal(withKey.code,200);
  assert.equal(receivedAuthorization,'Bearer '+testToken);
  assert.equal(withKey.data.manualMessage,'');
  const combined=await PDFDocument.load(Buffer.from(withKey.data.pdfBase64,'base64'));
  assert.deepEqual(combined.getPages().map(p=>p.getWidth()),[200,300,100]);
  settings=response();
  await handlers.get('delete /settings/rozetka')({},settings);
  assert.equal(settings.data.configured,false);
  assert.equal(storedToken,'');
});
