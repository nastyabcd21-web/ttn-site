const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { PDFDocument } = require('pdf-lib');

const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/lib/chromium/chromium') && existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : chromium.executablePath());

test('browser: login, order list, account add/edit/delete and multi-account print report', { skip: !existsSync(executablePath), timeout: 40000 }, async () => {
  const html = readFileSync(path.join(__dirname, '../public/index.html'));
  const js = readFileSync(path.join(__dirname, '../public/app.js'));
  const pdf = await PDFDocument.create(); pdf.addPage();
  const pdfBase64 = Buffer.from(await pdf.save()).toString('base64');
  let accounts = [{id:'old',name:'Основний',keyMasked:'••••1234'}], printRequest, rzToken='';
  const orders = [
    {sdId:'1',lastName:'Тест',firstName:'Клієнт',products:[{name:'<b>Товар</b>',qty:1}],sum:100,ttn:'20450000000001',carrier:'novaposhta',carrierLabel:'Нова пошта',status:'3'},
    {sdId:'2',lastName:'Другий',firstName:'Клієнт',products:[{name:'Килимок',qty:1}],sum:200,ttn:'20450000000002',carrier:'novaposhta',carrierLabel:'Нова пошта',status:'3'}
  ];
  const server = createServer(async (req,res) => {
    const url=new URL(req.url,'http://localhost');
    let raw=''; for await(const c of req) raw+=c;
    const data=raw?JSON.parse(raw):{};
    function json(value,status=200){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));}
    if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(html);}
    if(url.pathname==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(js);}
    if(url.pathname==='/api/auth/login')return json({name:'Тест',token:'test'});
    if(url.pathname==='/api/orders') return json(orders);
    if(url.pathname==='/api/orders/settings') return json({accounts});
    if(url.pathname==='/api/orders/settings/rozetka'){
      if(req.method==='PUT'){rzToken=data.apiKey;return json({configured:true,source:'site',message:'Ключ збережено.'});}
      if(req.method==='DELETE'){rzToken='';return json({configured:false,source:'none',message:'Ключ видалено.'});}
      return json({configured:!!rzToken,source:rzToken?'site':'none'});
    }
    if(url.pathname==='/api/orders/settings/novaposhta' && req.method==='POST'){
      const account={id:'new',name:data.name,keyMasked:'••••9876'};accounts.push(account);return json({account,message:'Кабінет додано.'},201);
    }
    if(url.pathname==='/api/orders/settings/novaposhta/new' && req.method==='PUT'){
      const account=accounts.find(a=>a.id==='new');account.name=data.name;return json({account,message:'Кабінет оновлено.'});
    }
    if(url.pathname==='/api/orders/settings/novaposhta/new' && req.method==='DELETE'){
      accounts=accounts.filter(a=>a.id!=='new');return json({message:'Кабінет видалено.'});
    }
    if(url.pathname==='/api/orders/print-ttn'){
      printRequest=data;return json({pdfBase64,npReport:[{ttn:orders[0].ttn,accountName:'Основний'},{ttn:orders[1].ttn,error:'Тестова помилка'}],promLinks:[]});
    }
    json({error:'not found'},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept());
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.locator('#loginInput').fill('test');
    await page.locator('#passwordInput').fill('test123');
    await page.locator('#loginForm button').click();
    await page.locator('#ordersBody tr').first().waitFor();
    assert.equal(await page.locator('#ordersBody tr').count(),2);
    assert.equal(await page.locator('#ordersBody b').count(),0);
    assert.ok((await page.locator('#ordersBody').textContent()).includes('<b>Товар</b>'));
    await page.locator('#settingsBtn').click();
    await page.locator('#npSaveBtn').waitFor();
    await page.locator('#npAccountName').fill('Другий');
    await page.locator('#npKeyInput').fill('x'.repeat(32));
    await page.locator('#npSaveBtn').click();
    await page.waitForFunction(()=>document.getElementById('settingsMsg').textContent==='Кабінет додано.');
    assert.equal(await page.locator('#npKeyInput').inputValue(),'');
    assert.equal(await page.locator('#npAccountEdit').inputValue(),'new');
    await page.locator('#npAccountName').fill('Другий кабінет');
    await page.locator('#npSaveBtn').click();
    await page.waitForFunction(()=>document.getElementById('settingsMsg').textContent==='Кабінет оновлено.');
    assert.ok((await page.locator('#npPrintAccount').textContent()).includes('Другий кабінет'));
    await page.waitForFunction(()=>document.getElementById('rozetkaKeyStatus').textContent==='Не встановлено');
    await page.locator('#rozetkaKeyInput').fill('fake-rozetka-token');
    await page.locator('#rozetkaSaveBtn').click();
    await page.waitForFunction(()=>document.getElementById('rozetkaKeyStatus').textContent==='Збережено на сайті');
    assert.equal(rzToken,'fake-rozetka-token');
    assert.equal(await page.locator('#rozetkaKeyInput').inputValue(),'');
    await page.getByRole('button',{name:'Закрити',exact:true}).click();
    await page.locator('#selectAllCheckbox').check();
    assert.ok((await page.locator('#orderStats').textContent()).includes('Відмічено: 2'));
    await page.locator('#printTtnBtn').click();
    await page.locator('#pdfDownload a').waitFor();
    assert.equal(printRequest.npAccountId,'');
    assert.equal(printRequest.format,'a4labels');
    assert.deepEqual(await page.locator('#printFormat option').evaluateAll(options=>options.map(o=>o.value)),['a4labels','label100','invoice']);
    assert.equal(printRequest.sdIds.length,2);
    assert.ok((await page.locator('#npPrintReport').textContent()).includes('Не надруковано: 1'));
    assert.ok((await page.locator('#npPrintReport').textContent()).includes('Тестова помилка'));
    await page.locator('#settingsBtn').click();
    await page.waitForFunction(()=>document.getElementById('rozetkaKeyStatus').textContent==='Збережено на сайті');
    await page.locator('#rozetkaDeleteBtn').click();
    await page.waitForFunction(()=>document.getElementById('rozetkaKeyStatus').textContent==='Не встановлено');
    assert.equal(rzToken,'');
    await page.locator('#npAccountEdit').selectOption('new');
    await page.locator('#npDeleteBtn').click();
    await page.waitForFunction(()=>document.getElementById('settingsMsg').textContent==='Кабінет видалено.');
    assert.equal(await page.locator('#npPrintAccount option').count(),2);
    assert.deepEqual(errors,[]);
  } finally {
    if(browser) await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
