const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const pool = require('../db/pool');

const router = express.Router();
// Не використовуємо загальновідомий JWT-секрет навіть при помилці конфігурації.
const JWT_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET !== 'change-me-in-env'
  ? process.env.JWT_SECRET : crypto.randomBytes(32).toString('hex');
const REGISTRATION_CODE = process.env.REGISTRATION_CODE || '';
function registrationCodeMatches(value) {
  if (!REGISTRATION_CODE || typeof value !== 'string') return false;
  return crypto.timingSafeEqual(
    crypto.createHash('sha256').update(value).digest(),
    crypto.createHash('sha256').update(REGISTRATION_CODE).digest()
  );
}

function sign(user) {
  return jwt.sign({ id: user.id, login: user.login, name: user.display_name }, JWT_SECRET, { expiresIn: '12h' });
}

router.post('/register', async (req, res) => {
  let client;
  try {
    const { login, password, displayName, registrationCode } = req.body || {};
    if (typeof login !== 'string' || !login.trim() || typeof password !== 'string' ||
        typeof displayName !== 'string' || !displayName.trim()) {
      return res.status(400).json({ error: 'Заповніть усі поля.' });
    }
    if (password.length < 6) return res.status(400).json({ error: 'Пароль має містити щонайменше 6 символів.' });
    // Робочий сайт містить дані клієнтів і ключі перевізників. Після першої
    // реєстрації стороння особа не повинна мати змоги створити акаунт без запрошення.
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(86322016)');
    const users = await client.query('SELECT EXISTS (SELECT 1 FROM users) AS has_users');
    if ((process.env.REQUIRE_REGISTRATION_CODE === 'true' || REGISTRATION_CODE || users.rows[0].has_users) && !registrationCodeMatches(registrationCode)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Реєстрація лише за кодом запрошення. Зверніться до адміністратора.' });
    }
    const existing = await client.query('SELECT id FROM users WHERE login = $1', [login.trim()]);
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Такий логін вже зайнято.' });
    }
    const hash = await bcrypt.hash(password, 10);
    const result = await client.query(
      'INSERT INTO users (login, password_hash, display_name) VALUES ($1, $2, $3) RETURNING id, login, display_name',
      [login.trim(), hash, displayName.trim()]
    );
    await client.query('COMMIT');
    const user = result.rows[0];
    res.json({ token: sign(user), name: user.display_name });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Помилка реєстрації:', err.code || err.name);
    res.status(500).json({ error: 'Помилка сервера при реєстрації.' });
  } finally { if (client) client.release(); }
});

router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body || {};
    if (typeof login !== 'string' || typeof password !== 'string') return res.status(400).json({ error: 'Введіть логін та пароль.' });
    const result = await pool.query('SELECT * FROM users WHERE login = $1', [login]);
    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'Невірний логін або пароль.' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Невірний логін або пароль.' });
    res.json({ token: sign(user), name: user.display_name });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при вході.' });
  }
});

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Сесія недійсна або закінчилась. Увійдіть знову.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    res.status(401).json({ error: 'Сесія недійсна або закінчилась. Увійдіть знову.' });
  }
}

module.exports = { router, authMiddleware };
