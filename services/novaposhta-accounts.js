const crypto = require('node:crypto');

const MIGRATION = 'NOVAPOSHTA_ACCOUNTS_MIGRATED_V1';
const LEGACY = 'NOVAPOSHTA_API_KEY';
const ROZETKA_TOKEN = 'ROZETKA_DELIVERY_API_TOKEN_CIPHER';
const ACCOUNT_SCHEMA = `
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS novaposhta_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  api_key_cipher TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

function cryptoKey(secret, purpose = 'novaposhta') {
  if (!secret || secret === 'change-me-in-env') throw new Error('На сервері не налаштовано секрет зберігання API-ключів.');
  return crypto.createHash('sha256').update(`ttn-site/${purpose}/v1\0`).update(secret).digest();
}
function seal(value, secret, purpose) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cryptoKey(secret, purpose), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}
function unseal(value, secret, purpose) {
  const [version, iv, tag, data] = value.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Невідомий формат ключа.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', cryptoKey(secret, purpose), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
function fingerprint(value, secret) {
  return crypto.createHmac('sha256', cryptoKey(secret)).update(value).digest('hex');
}
function maskKey(value) {
  return value ? (value.length <= 8 ? '••••' : '••••••••' + value.slice(-4)) : '';
}
function publicAccount(account) {
  return { id: account.id, name: account.name, keyMasked: maskKey(account.apiKey) };
}
function createAccountStore(pool, { secret, legacyKey = '' } = {}) {
  let initialization;
  async function initialize() {
    // Міграція і збереження першого ключа — атомарні, повторний запуск нічого не змінює.
    cryptoKey(secret);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(86322015)');
      await client.query(ACCOUNT_SCHEMA);
      const exists = await client.query('SELECT value FROM app_settings WHERE key = $1', [MIGRATION]);
      if (!exists.rows.length) {
        const stored = await client.query('SELECT value FROM app_settings WHERE key = $1', [LEGACY]);
        const oldKey = String(stored.rows[0]?.value || legacyKey || '').trim();
        if (oldKey) {
          await client.query(
            'INSERT INTO novaposhta_accounts (id, name, api_key_cipher, key_fingerprint) VALUES ($1,$2,$3,$4) ON CONFLICT (key_fingerprint) DO NOTHING',
            [crypto.randomUUID(), 'Основний кабінет', seal(oldKey, secret), fingerprint(oldKey, secret)]
          );
          // Старий ключ у БД більше не потрібний: залишаємо лише зашифровану копію.
          await client.query('DELETE FROM app_settings WHERE key = $1', [LEGACY]);
        }
        await client.query('INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [MIGRATION, '1']);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally { client.release(); }
  }
  async function ready() {
    if (!initialization) initialization = initialize().catch(err => { initialization = null; throw err; });
    return initialization;
  }
  async function list() {
    await ready();
    const result = await pool.query('SELECT id, name, api_key_cipher FROM novaposhta_accounts ORDER BY created_at ASC, id ASC');
    return result.rows.map(row => ({ id: row.id, name: row.name, apiKey: unseal(row.api_key_cipher, secret) }));
  }
  async function add(name, apiKey) {
    await ready();
    const id = crypto.randomUUID();
    await pool.query(
      'INSERT INTO novaposhta_accounts (id, name, api_key_cipher, key_fingerprint) VALUES ($1,$2,$3,$4)',
      [id, name, seal(apiKey, secret), fingerprint(apiKey, secret)]
    );
    return { id, name, apiKey };
  }
  async function update(id, name, apiKey) {
    await ready();
    const result = apiKey
      ? await pool.query('UPDATE novaposhta_accounts SET name=$2, api_key_cipher=$3, key_fingerprint=$4 WHERE id=$1 RETURNING id,name,api_key_cipher', [id, name, seal(apiKey, secret), fingerprint(apiKey, secret)])
      : await pool.query('UPDATE novaposhta_accounts SET name=$2 WHERE id=$1 RETURNING id,name,api_key_cipher', [id, name]);
    if (!result.rows.length) return null;
    const row = result.rows[0];
    return { id: row.id, name: row.name, apiKey: unseal(row.api_key_cipher, secret) };
  }
  async function remove(id) {
    await ready();
    const result = await pool.query('DELETE FROM novaposhta_accounts WHERE id=$1', [id]);
    return !!result.rowCount;
  }
  async function getRozetkaToken() {
    await ready();
    const result = await pool.query('SELECT value FROM app_settings WHERE key = $1', [ROZETKA_TOKEN]);
    return result.rows.length ? unseal(result.rows[0].value, secret, 'rozetka-delivery') : '';
  }
  async function setRozetkaToken(token) {
    await ready();
    await pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()',
      [ROZETKA_TOKEN, seal(token, secret, 'rozetka-delivery')]
    );
  }
  async function removeRozetkaToken() {
    await ready();
    await pool.query('DELETE FROM app_settings WHERE key = $1', [ROZETKA_TOKEN]);
  }
  return { list, add, update, remove, getRozetkaToken, setRozetkaToken, removeRozetkaToken };
}
module.exports = { createAccountStore, seal, unseal, fingerprint, publicAccount };
