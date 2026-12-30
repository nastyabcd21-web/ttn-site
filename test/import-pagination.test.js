const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../routes/orders.js'), 'utf8');

const order = (id, extra={}) => ({
  id, statusId:3, products:[{text:'Test item',amount:1,price:100}], ...extra
});

async function runImport(responses) {
  const handlers=new Map(), router={use(){}};
  for(const method of ['get','post','put','delete']) router[method]=(p,fn)=>handlers.set(method+' '+p,fn);
  let requests=[], inserts=[], existing=new Set();
  const pool={query:async(sql,args)=>{
    if(sql.startsWith('SELECT id FROM orders')) return {rows:existing.has(args[0])?[{id:1}]:[]};
    if(sql.includes('INSERT INTO orders')) { inserts.push(args[0]); existing.add(args[0]); return {rows:[]}; }
    if(sql.startsWith('DELETE FROM orders')) return {rowCount:0};
    throw Error('Unexpected DB query: '+sql);
  }};
  const stubs={
    express:{Router:()=>router}, 'node-fetch':async(url)=>{
      const params=new URL(url).searchParams;
      const page=Number(params.get('page')); requests.push(page);
      assert.equal(params.get('filter[statusId]'),'3');
      const response=responses[page-1];
      if(!response) return {ok:false,status:400,text:async()=>JSON.stringify({error:'Page does not exist'})};
      return {ok:response.statusCode===undefined,status:response.statusCode||200,text:async()=>JSON.stringify(response.body||response)};
    },
    pdfkit:function(){}, 'pdf-lib':{PDFDocument:{}}, '../db/pool':pool, './auth':{authMiddleware(){}},
    '../assets':{fontRegularBase64:'',fontBoldBase64:'',orderFooterImageBase64:''},
    '../promAuth':{getPromCookies:async()=>null},
    '../services/novaposhta-accounts':{createAccountStore:()=>({})},
    '../services/novaposhta-print':{}
  };
  const module={exports:{}};
  vm.runInNewContext(source,{
    require:name=>{if(Object.hasOwn(stubs,name))return stubs[name];throw Error(name);},
    module,exports:module.exports,process:{env:{SALESDRIVE_FORM_API_KEY:'test-only'}},
    Buffer,console:{info(){},warn(){},error(){}},Map,Set,URLSearchParams,AbortController,
    setTimeout:fn=>{fn();return 0;},clearTimeout() {}
  });
  const res={code:200,status(n){this.code=n;return this;},json(data){this.data=data;return this;}};
  await handlers.get('post /import')({body:{}},res);
  return {requests,inserts,code:res.code,message:res.data?.message,error:res.data?.error};
}
test('one full final page imports without requesting an out-of-range page',async()=>{
  const orders=Array.from({length:100},(_,i)=>order(i+1));
  const result=await runImport([{status:'success',data:orders,pagination:{currentPage:1,pageCount:1,perPage:100}}]);
  assert.equal(result.code,200);assert.deepEqual(result.requests,[1]);assert.equal(result.inserts.length,100);
});
test('multiple pages use declared pageCount and preserve drop exclusion',async()=>{
  const result=await runImport([
    {status:'success',data:[order(1),order(2,{dropsipping_2:'yes'})],pagination:{pageCount:2,currentPage:1}},
    {status:'success',data:[order(3)],pagination:{pageCount:2,currentPage:2}}
  ]);
  assert.equal(result.code,200);assert.deepEqual(result.requests,[1,2]);assert.deepEqual(result.inserts,['1','3']);
});
test('error on a required page does not import incomplete data',async()=>{
  const result=await runImport([{status:'success',data:[order(1)],pagination:{pageCount:2}},{statusCode:429,body:{error:'secret test data'}}]);
  assert.equal(result.code,502);assert.deepEqual(result.inserts,[]);assert.match(result.error,/429/);assert.doesNotMatch(result.error,/secret/);
});
test('short legacy response without pagination does not request an unnecessary page',async()=>{
  const result=await runImport([{data:[order(1)]}]);
  assert.equal(result.code,200);assert.deepEqual(result.requests,[1]);assert.deepEqual(result.inserts,['1']);
});
