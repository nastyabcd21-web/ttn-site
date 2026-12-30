const test = require('node:test');
const assert = require('node:assert/strict');
const {createAccountStore, unseal} = require('../services/novaposhta-accounts');

test('Rozetka Delivery token is encrypted, persists across store instances, can be replaced and removed', async () => {
  const stored = new Map([['NOVAPOSHTA_ACCOUNTS_MIGRATED_V1','1']]);
  const query = async (sql,args=[]) => {
    if (sql.startsWith('SELECT value FROM app_settings')) return {rows:stored.has(args[0])?[{value:stored.get(args[0])}]:[]};
    if (sql.startsWith('INSERT INTO app_settings')) { stored.set(args[0],args[1]); return {rows:[]}; }
    if (sql.startsWith('DELETE FROM app_settings')) { stored.delete(args[0]); return {rows:[]}; }
    if (sql.startsWith('SELECT id, name, api_key_cipher')) return {rows:[]};
    return {rows:[]};
  };
  const pool={query,connect:async()=>({query,release(){}})};
  const options={secret:'synthetic-test-secret'};
  const store=createAccountStore(pool,options);
  assert.equal(await store.getRozetkaToken(),'');
  const token='synthetic-rozetka-token';
  await store.setRozetkaToken(token);
  const cipher=stored.get('ROZETKA_DELIVERY_API_TOKEN_CIPHER');
  assert.ok(cipher.startsWith('v1:'));
  assert.ok(!cipher.includes(token));
  assert.throws(()=>unseal(cipher,options.secret)); // НП та Rozetka мають різні контексти шифрування.
  const restarted=createAccountStore(pool,options);
  assert.equal(await restarted.getRozetkaToken(),token);
  await restarted.setRozetkaToken('replacement-token');
  assert.equal(await store.getRozetkaToken(),'replacement-token');
  assert.deepEqual(await store.list(),[]);
  await store.removeRozetkaToken();
  assert.equal(await restarted.getRozetkaToken(),'');
});
