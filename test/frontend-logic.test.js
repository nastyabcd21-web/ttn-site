const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const js = fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
test('frontend JavaScript is executable; filtering and sorting work without throwing',()=>{
  const fields = {sortBy:{value:'product'},filterText:{value:''},filterCarrier:{value:''}};
  const context = vm.createContext({
    sessionStorage:{getItem:()=>null},
    document:{getElementById:id=>fields[id]},
    console
  });
  vm.runInContext(js,context);
  vm.runInContext(`orders = [
    {sdId:'1',lastName:'Клієнт',firstName:'А',products:[{name:'Грілка'}],ttn:'20450000000001',sum:100,carrier:'novaposhta'},
    {sdId:'2',lastName:'Клієнт',firstName:'Б',products:[{name:'Килимок'}],ttn:'20450000000002',sum:200,carrier:'rozetkaDelivery'},
    {sdId:'3',lastName:'Клієнт',firstName:'В',products:[{name:'Грілка'}],ttn:'20450000000003',sum:300,carrier:'novaposhta'}
  ]`,context);
  assert.deepEqual(Array.from(vm.runInContext('sortedOrders().map(o=>o.sdId)',context)),['1','3','2']);
  fields.filterCarrier.value='novaposhta';
  assert.deepEqual(Array.from(vm.runInContext('sortedOrders().map(o=>o.sdId)',context)),['1','3']);
  fields.filterText.value='000003';
  assert.deepEqual(Array.from(vm.runInContext('sortedOrders().map(o=>o.sdId)',context)),['3']);
});
