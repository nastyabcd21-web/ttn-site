const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../routes/auth.js'), 'utf8');

async function register(env, hasUsers, registrationCode) {
  const routes = {};
  const router = {post(path, handler) { routes[path] = handler; }};
  let inserts = 0;
  const client = {
    async query(sql) {
      if (sql.includes('EXISTS')) return {rows:[{has_users:hasUsers}]};
      if (sql.startsWith('SELECT id FROM users')) return {rows:[]};
      if (sql.startsWith('INSERT')) { inserts++; return {rows:[{id:1, login:'test',display_name:'Test'}]}; }
      return {rows:[]};
    },
    release() {}
  };
  const stubs = {
    express: {Router:()=>router},
    bcryptjs: {hash: async()=> 'test-hash'},
    jsonwebtoken: {sign:()=> 'test-token'},
    'node:crypto': crypto,
    '../db/pool': {connect:async()=>client}
  };
  const module = {exports:{}};
  vm.runInNewContext(source, {require:name=>stubs[name], module, process:{env}, console});
  const res={code:200,status(n){this.code=n;return this;},json(value){this.body=value;return this;}};
  await routes['/register']({body:{login:'test',password:'test-pass',displayName:'Test',registrationCode}},res);
  return {code:res.code,inserts};
}
test('fresh deployment requires correct invite code even for the first user',async()=>{
  const env={REQUIRE_REGISTRATION_CODE:'true',REGISTRATION_CODE:'test-invite',JWT_SECRET:'test-only'};
  assert.deepEqual(await register(env,false,''),{code:403,inserts:0});
  assert.deepEqual(await register(env,false,'incorrect'),{code:403,inserts:0});
  assert.deepEqual(await register(env,true,'incorrect'),{code:403,inserts:0});
  assert.deepEqual(await register(env,false,'test-invite'),{code:200,inserts:1});
  assert.deepEqual(await register({REQUIRE_REGISTRATION_CODE:'true'},false,''),{code:403,inserts:0});
});
test('legacy deployments without an invite code preserve first-user registration only',async()=>{
  assert.deepEqual(await register({},false,''),{code:200,inserts:1});
  assert.deepEqual(await register({},true,''),{code:403,inserts:0});
});
