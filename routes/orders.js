const express = require('express');
const fetch = require('node-fetch');
const PDFDocument = require('pdfkit');
const { PDFDocument: PDFLibDocument } = require('pdf-lib');
const pool = require('../db/pool');
const { authMiddleware } = require('./auth');
const assets = require('../assets');
const { getPromCookies } = require('../promAuth');
const { createAccountStore, publicAccount } = require('../services/novaposhta-accounts');
const { printNovaPoshtaDocuments, validateApiKey, loadPdf, composeA4Labels } = require('../services/novaposhta-print');
const npAccounts = createAccountStore(pool, {
  secret: process.env.NP_KEYS_ENCRYPTION_SECRET || process.env.JWT_SECRET,
  legacyKey: process.env.NOVAPOSHTA_API_KEY
});

const router = express.Router();

// ===== Етикетки Rozetka Delivery для замовлень з Prom.ua (ТТН виду PRM-...) =====
// Внутрішній ендпоінт my.prom.ua працює лише з cookie-сесією користувача, тому сервер
// заходить на prom.ua під логіном/паролем (promAuth.js) і качає PDF. Якщо не вдалось —
// віддаємо запасні посилання, які відкриваються в браузері користувача.
function promStickerUrl(promOrderId, ttn) {
  return `https://my.prom.ua/remote/delivery/rozetka_delivery/get_sticker?order_id=${encodeURIComponent(promOrderId)}&declaration_id=${encodeURIComponent(ttn)}`;
}

// Укрпошта, ТТН створена на Prom.ua: ярлик віддає my.prom.ua як shipments.pdf.
// delivery_option_id — спосіб доставки "Укрпошта" в магазині на prom (можна змінити змінною PROM_UKRPOSHTA_OPTION_ID на Render).
function promUkrposhtaUrl(promOrderId) {
  const optionId = process.env.PROM_UKRPOSHTA_OPTION_ID || '11371802';
  return `https://my.prom.ua/cabinet/delivery/print_shipment_pdf?order_id=${encodeURIComponent(promOrderId)}&delivery_option_id=${encodeURIComponent(optionId)}`;
}

function fetchPromSticker(promOrderId, ttn, cookies) {
  return fetch(promStickerUrl(promOrderId, ttn), {
    headers: {
      Cookie: cookies,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    }
  });
}

function isPdfResponse(response) {
  const contentType = response.headers.get('content-type') || '';
  return response.ok && (contentType.includes('pdf') || contentType.includes('octet-stream'));
}

// ======================= ШРИФТИ ТА ТЕКСТИ ДЛЯ ГАРАНТІЙНИХ ТАЛОНІВ =======================
// Шрифти (DejaVu Sans, підтримують кирилицю) та картинка зберігаються в assets.js
// у вигляді тексту (base64), щоб їх можна було завантажити на GitHub як звичайний .js файл.

const FONT_REGULAR = Buffer.from(assets.fontRegularBase64, 'base64');
const FONT_BOLD = Buffer.from(assets.fontBoldBase64, 'base64');
const ORDER_FOOTER_IMAGE = Buffer.from(assets.orderFooterImageBase64, 'base64');

// --- Текст гарантійного талону (взято з інструкції з експлуатації, наданої користувачем) ---
const WARRANTY_TITLE = 'ІНСТРУКЦІЯ З ЕКСПЛУАТАЦІЇ ТА БЕЗПЕКИ';
const WARRANTY_SUBTITLE = 'Електронагрівальні вироби (електропростирадла, електрогрілки)';
const WARRANTY_INTRO = 'Дякуємо, що обрали наш виріб! Ця інструкція створена для того, щоб ваш прилад служив довго, даруючи тепло та затишок. Будь ласка, ознайомтеся з цими рекомендаціями для комфортного та безпечного користування.';

// Кожен "буліт" — або звичайний рядок, або { lead, text } з жирним вступним словом.
const WARRANTY_SECTIONS = [
  {
    title: '1. ПІДГОТОВКА ДО РОБОТИ',
    bullets: [
      'Перевірте цілісність шнура, вилки та терморегулятора перед першим увімкненням.',
      'Виріб призначений виключно для побутового використання всередині приміщень.',
      'Підключайте прилад лише до справної електромережі з відповідною напругою.'
    ]
  },
  {
    title: '2. КОМФОРТНЕ ВИКОРИСТАННЯ',
    bullets: [
      'Використовуйте виріб у рівному, розправленому вигляді без зламів чи згортань.',
      'Не встромляйте голки, шпильки чи інші гострі предмети.',
      'Захищайте виріб від вологи та не використовуйте у мокрому стані.',
      'Не накривайте важкими недихаючими матеріалами під час активної роботи.'
    ]
  },
  {
    title: '3. РЕЖИМИ ТА ДОГЛЯД',
    bullets: [
      { lead: 'Прогрів і сон: ', text: 'Перед сном прогрійте ліжко на вищому режимі, а для нічного відпочинку переведіть на мінімальний режим (1–2) або таймер.' },
      { lead: 'Чистка: ', text: 'Делікатне ручне прання згідно з маркуванням (тільки після відключення від мережі та зняття пульта).' },
      { lead: 'Зберігання: ', text: "Зберігайте в сухому місці, згортаючи м'якими вільними рулонами після охолодження." }
    ]
  },
  {
    title: '4. УМОВИ ТА ВІДПОВІДАЛЬНІСТЬ',
    bullets: [
      'Виробник гарантує якість за умови дотримання правил цієї інструкції.',
      'Нічне використання дозволено виключно на мінімальних режимах. Заборонено залишати прилад без нагляду.',
      { lead: 'Повне зняття відповідальності: ', text: "Продавець та виробник не несуть жодної відповідальності за шкоду через порушення правил (зім'ятий стан, волога, перепади напруги, самостійний ремонт). Усі ризики покладаються на споживача!" }
    ]
  }
];

const WARRANTY_TERMS_TITLE = 'ГАРАНТІЙНИЙ ТАЛОН';
// Другий пункт закінчується жирною фразою — задано через boldTail.
const WARRANTY_TERMS_BULLETS = [
  "Гарантійний термін вказано в полі з назвою товару та діє з дати придбання. В умови гарантії не входять поломки внаслідок: використання приладу з порушенням інструкції; використання в технічних умовах, які відрізняються від паспортних; короткого замикання або перепадів напруги; використання приладу не за призначенням або недбалого використання; спроб випрати, почистити або відремонтувати самостійно.",
  { lead: "У випадку браку магазин зобов'язується замінити виріб протягом 14 днів. ", boldTail: 'Товар приймається на ремонт лише в чистому вигляді!' }
];

const WARRANTY_CONTACTS_TEXT = 'Контакти служби підтримки: 097-680-27-79, 093-421-78-98, 095-248-13-19';
const WARRANTY_KEEP_TEXT = 'ЗБЕРІГАЙТЕ ДАНИЙ ТАЛОН ВПРОДОВЖ ТЕРМІНУ ДІЇ ГАРАНТІЇ!';

function formatDateUA(d) {
  const date = d ? new Date(d) : new Date();
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}.${month}.${year}`;
}

function randomDocNumber() {
  return String(Math.floor(100000000 + Math.random() * 900000000));
}

// --- Малює (або, якщо draw=false, тільки вимірює висоту) список "булітів" в одній колонці. ---
function layoutBullets(doc, bullets, x, y, width, size, lineGap, draw) {
  const bulletPrefix = '•  ';
  let total = 0;
  for (const b of bullets) {
    doc.font('regular').fontSize(size);
    let h;
    if (typeof b === 'string') {
      const text = bulletPrefix + b;
      h = doc.heightOfString(text, { width });
      if (draw) doc.text(text, x, y + total, { width });
    } else if (b.boldTail) {
      const plain = bulletPrefix + b.lead + b.boldTail;
      h = doc.heightOfString(plain, { width });
      if (draw) {
        doc.font('regular').fontSize(size).text(bulletPrefix + b.lead, x, y + total, { width, continued: true });
        doc.font('bold').fontSize(size).text(b.boldTail);
      }
    } else {
      const plain = bulletPrefix + b.lead + b.text;
      h = doc.heightOfString(plain, { width });
      if (draw) {
        doc.font('bold').fontSize(size).text(bulletPrefix + b.lead, x, y + total, { width, continued: true });
        doc.font('regular').fontSize(size).text(b.text);
      }
    }
    total += h + lineGap;
  }
  return total;
}

// --- Висота (або малювання) одного блоку "заголовок + буліти" (одна колонка). ---
function layoutSection(doc, section, x, y, width, titleSize, bulletSize, titleGap, bulletGap, draw) {
  doc.font('bold').fontSize(titleSize);
  const titleH = doc.heightOfString(section.title, { width });
  if (draw) doc.text(section.title, x, y, { width });
  const bulletsH = layoutBullets(doc, section.bullets, x, y + titleH + titleGap, width, bulletSize, bulletGap, draw);
  return titleH + titleGap + bulletsH;
}

// --- Увесь гарантійний талон (інструкція + умови гарантії), з автопідбором розміру
// шрифту, щоб гарантовано вміститись у залишок сторінки. draw=false — лише порахувати
// потрібну висоту; draw=true — намалювати по-справжньому на ту саму висоту. ---
function layoutWarrantyTalon(doc, x, y, width, scale, draw) {
  const s = (n) => Math.round(n * scale * 10) / 10;
  const titleSize = s(13);
  const subtitleSize = s(9.5);
  const introSize = s(8.3);
  const sectionTitleSize = s(9.5);
  const bulletSize = s(8);
  const pad = s(7);
  const colGap = s(12);
  const boxGap = s(7);
  const titleGap = s(3);
  const bulletGap = s(2);

  let curY = y;

  doc.font('bold').fontSize(titleSize);
  const mainTitleH = doc.heightOfString(WARRANTY_TITLE, { width, align: 'center' });
  if (draw) doc.text(WARRANTY_TITLE, x, curY, { width, align: 'center' });
  curY += mainTitleH + s(2);

  doc.font('bold').fontSize(subtitleSize);
  const subtitleH = doc.heightOfString(WARRANTY_SUBTITLE, { width, align: 'center' });
  if (draw) doc.text(WARRANTY_SUBTITLE, x, curY, { width, align: 'center' });
  curY += subtitleH + s(5);

  // --- Бокс з вітальним текстом ---
  doc.font('regular').fontSize(introSize);
  const introH = doc.heightOfString(WARRANTY_INTRO, { width: width - pad * 2 });
  const introBoxH = introH + pad * 2;
  if (draw) {
    doc.rect(x, curY, width, introBoxH).stroke();
    doc.text(WARRANTY_INTRO, x + pad, curY + pad, { width: width - pad * 2 });
  }
  curY += introBoxH + boxGap;

  // --- Два ряди по дві секції (бокси однакової висоти в межах ряду) ---
  const boxWidth = (width - colGap) / 2;
  const colWidth = boxWidth - pad * 2;
  const rows = [[WARRANTY_SECTIONS[0], WARRANTY_SECTIONS[1]], [WARRANTY_SECTIONS[2], WARRANTY_SECTIONS[3]]];
  for (const [left, right] of rows) {
    const hLeft = layoutSection(doc, left, 0, 0, colWidth, sectionTitleSize, bulletSize, titleGap, bulletGap, false);
    const hRight = layoutSection(doc, right, 0, 0, colWidth, sectionTitleSize, bulletSize, titleGap, bulletGap, false);
    const rowBoxH = Math.max(hLeft, hRight) + pad * 2;
    if (draw) {
      doc.rect(x, curY, boxWidth, rowBoxH).stroke();
      doc.rect(x + boxWidth + colGap, curY, boxWidth, rowBoxH).stroke();
      layoutSection(doc, left, x + pad, curY + pad, colWidth, sectionTitleSize, bulletSize, titleGap, bulletGap, true);
      layoutSection(doc, right, x + boxWidth + colGap + pad, curY + pad, colWidth, sectionTitleSize, bulletSize, titleGap, bulletGap, true);
    }
    curY += rowBoxH + boxGap;
  }

  // --- Бокс "Гарантійний талон" ---
  doc.font('bold').fontSize(s(11));
  const termsTitleH = doc.heightOfString(WARRANTY_TERMS_TITLE, { width: width - pad * 2, align: 'center' });
  const termsBulletsH = layoutBullets(doc, WARRANTY_TERMS_BULLETS, 0, 0, width - pad * 2, bulletSize, bulletGap, false);
  const termsBoxH = termsTitleH + titleGap + termsBulletsH + pad * 2;
  if (draw) {
    doc.rect(x, curY, width, termsBoxH).stroke();
    doc.font('bold').fontSize(s(11)).text(WARRANTY_TERMS_TITLE, x + pad, curY + pad, { width: width - pad * 2, align: 'center' });
    layoutBullets(doc, WARRANTY_TERMS_BULLETS, x + pad, curY + pad + termsTitleH + titleGap, width - pad * 2, bulletSize, bulletGap, true);
  }
  curY += termsBoxH + boxGap;

  // --- Нижній ряд: контакти (зліва) + "зберігайте талон" (справа) ---
  doc.font('bold').fontSize(s(9));
  const contactsH = doc.heightOfString(WARRANTY_CONTACTS_TEXT, { width: colWidth });
  const keepH = doc.heightOfString(WARRANTY_KEEP_TEXT, { width: colWidth, align: 'center' });
  const bottomBoxH = Math.max(contactsH, keepH) + pad * 2;
  if (draw) {
    doc.rect(x, curY, boxWidth, bottomBoxH).stroke();
    doc.rect(x + boxWidth + colGap, curY, boxWidth, bottomBoxH).stroke();
    doc.font('bold').fontSize(s(9)).text(WARRANTY_CONTACTS_TEXT, x + pad, curY + pad, { width: colWidth });
    doc.font('bold').fontSize(s(9)).text(WARRANTY_KEEP_TEXT, x + boxWidth + colGap + pad, curY + pad, { width: colWidth, align: 'center' });
  }
  curY += bottomBoxH;

  return curY - y;
}

// --- Список товарів, для яких вручну позначено "друкувати гарантію" ---
async function getProductWarrantyMap() {
  const result = await pool.query('SELECT product_key, is_warranty FROM product_warranty');
  const map = Object.create(null);
  for (const row of result.rows) map[row.product_key] = row.is_warranty;
  return map;
}

const SD_DOMAIN = process.env.SALESDRIVE_DOMAIN || 'https://ekvator.salesdrive.me';
const SD_FORM_API_KEY = process.env.SALESDRIVE_FORM_API_KEY;
const PULL_STATUS = process.env.SD_PULL_STATUS || '3';   // "На відправку"
const DONE_STATUS = process.env.SD_DONE_STATUS || '11';  // "Роздруковано"

const ROZETKA_API_TOKEN = (process.env.ROZETKA_API_TOKEN || '').trim();
const ROZETKA_API_BASE = process.env.ROZETKA_API_BASE || 'https://rz-delivery.rozetka.ua/api';

const CARRIER_LABELS = {
  novaposhta: 'Нова пошта',
  ukrposhta: 'Укрпошта',
  rozetkaDelivery: 'Rozetka Delivery',
  rozetkaDeliveryProm: 'Rozetka Delivery (Пром)',
  meest: 'Meest'
};

// ТТН з префіксом "PRM-" — замовлення, створені на сайті Prom.ua (інший обліковий
// запис у Rozetka Delivery, недоступний нашим ключем API). Для відображення/фільтрації
// в інтерфейсі трактуємо їх як окремого "перевізника" — carrierKey.
function carrierKeyFor(carrier, ttn) {
  if (carrier === 'rozetkaDelivery' && /^PRM-/i.test(String(ttn || '').trim())) return 'rozetkaDeliveryProm';
  return carrier;
}

router.use(authMiddleware);

// Повертаємо тільки назви, ID та маски ключів. Повні ключі залишаються на сервері.
router.get('/settings', async (req, res) => {
  try {
    const accounts = (await npAccounts.list()).map(publicAccount);
    res.json({ accounts });
  } catch (err) {
    console.error('Не вдалося прочитати кабінети НП:', err.code || err.name);
    res.status(500).json({ error: 'Не вдалося завантажити кабінети Нової пошти. Перевірте налаштування бази та секрет шифрування на сервері.' });
  }
});

// Ключ Rozetka Delivery спільний для авторизованих користувачів, як і кабінети НП.
async function rozetkaConfig() {
  const stored = await npAccounts.getRozetkaToken();
  return { token: stored || ROZETKA_API_TOKEN, source: stored ? 'site' : ROZETKA_API_TOKEN ? 'environment' : 'none' };
}
function publicRozetka(config) {
  return { configured: !!config.token, source: config.source };
}
function rozetkaSettingsError(res, err) {
  console.error('Помилка налаштувань Rozetka Delivery:', err.code || err.name);
  return res.status(500).json({ error: 'Не вдалося отримати або зберегти ключ Rozetka Delivery.' });
}
router.get('/settings/rozetka', async (req, res) => {
  try { res.json(publicRozetka(await rozetkaConfig())); }
  catch (err) { rozetkaSettingsError(res, err); }
});
router.put('/settings/rozetka', async (req, res) => {
  const token = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (!/^[!-~]{1,4096}$/.test(token)) {
    return res.status(400).json({ error: 'Вставте API-ключ Rozetka Delivery без пробілів і префікса Bearer.' });
  }
  try {
    await npAccounts.setRozetkaToken(token);
    res.json({ configured: true, source: 'site', message: 'Ключ збережено. Перевірте його під час друку ТТН Rozetka Delivery.' });
  } catch (err) { rozetkaSettingsError(res, err); }
});
router.delete('/settings/rozetka', async (req, res) => {
  try {
    await npAccounts.removeRozetkaToken();
    res.json({ ...publicRozetka(await rozetkaConfig()), message: ROZETKA_API_TOKEN
      ? 'Ключ сайту видалено. Використовується ключ із Render.'
      : 'Ключ Rozetka Delivery видалено.' });
  } catch (err) { rozetkaSettingsError(res, err); }
});

function accountInput(body = {}) {
  return {
    name: typeof body.name === 'string' ? body.name.trim() : '',
    apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  };
}

async function checkAccountInput(req, res, isNew) {
  const input = accountInput(req.body);
  if (!input.name || input.name.length > 80) {
    res.status(400).json({ error: 'Вкажіть назву кабінету (від 1 до 80 символів).' });
    return null;
  }
  if (isNew || input.apiKey) {
    if (!/^[A-Za-z0-9]{16,64}$/.test(input.apiKey)) {
      res.status(400).json({ error: 'Вкажіть API-ключ Нової пошти (латинські літери та цифри, без пробілів).' });
      return null;
    }
    const result = await validateApiKey(input.apiKey);
    if (!result.ok) {
      res.status(result.unavailable ? 502 : 400).json({ error: result.unavailable
        ? 'Нова пошта тимчасово недоступна. Спробуйте ще раз; ключ не збережено.'
        : 'Нова пошта не прийняла ключ або не надала доступ до кабінету. Ключ не збережено.' });
      return null;
    }
  }
  return input;
}

function accountError(res, err) {
  if (err.code === '23505') return res.status(409).json({ error: 'Такий ключ уже додано до іншого кабінету.' });
  console.error('Помилка налаштувань кабінету НП:', err.code || err.name);
  return res.status(500).json({ error: 'Не вдалося зберегти зміни до кабінетів Нової пошти.' });
}

router.post('/settings/novaposhta', async (req, res) => {
  try {
    const input = await checkAccountInput(req, res, true);
    if (!input) return;
    const account = await npAccounts.add(input.name, input.apiKey);
    res.status(201).json({ message: 'Кабінет додано.', account: publicAccount(account) });
  } catch (err) { accountError(res, err); }
});

router.put('/settings/novaposhta/:id', async (req, res) => {
  try {
    const input = await checkAccountInput(req, res, false);
    if (!input) return;
    const account = await npAccounts.update(req.params.id, input.name, input.apiKey);
    if (!account) return res.status(404).json({ error: 'Кабінет не знайдено. Оновіть налаштування.' });
    res.json({ message: 'Кабінет оновлено.', account: publicAccount(account) });
  } catch (err) { accountError(res, err); }
});

router.delete('/settings/novaposhta/:id', async (req, res) => {
  try {
    if (!(await npAccounts.remove(req.params.id))) return res.status(404).json({ error: 'Кабінет не знайдено.' });
    res.json({ message: 'Кабінет видалено.' });
  } catch (err) { accountError(res, err); }
});

// Технічна назва поля "Дроп" у SalesDrive — виявлена в коді, що створює замовлення.
// Імпортуємо тільки замовлення, де це поле ПУСТЕ.
const DROP_FIELD_NAME = 'dropsipping_2';

function isDropFieldEmpty(sdOrder) {
  let val = sdOrder[DROP_FIELD_NAME];
  // Деякі API SalesDrive кладуть кастомні поля у вкладений об'єкт data — перевіряємо і це на всяк випадок.
  if ((val === undefined || val === null) && sdOrder.data && typeof sdOrder.data === 'object') {
    val = sdOrder.data[DROP_FIELD_NAME];
  }
  if (val === undefined || val === null) return true;
  if (Array.isArray(val)) return val.length === 0;
  if (typeof val === 'string') return val.trim() === '';
  if (typeof val === 'object') return Object.keys(val).length === 0;
  return false;
}

// SalesDrive documents pagination.pageCount; do not request a non-existent page.
function isLastSalesDrivePage(body, page, rowCount, pageLimit) {
  const rawPageCount = body && body.pagination && body.pagination.pageCount;
  const pageCount = Number(rawPageCount);
  if (rawPageCount !== undefined && rawPageCount !== null && rawPageCount !== '' &&
      Number.isInteger(pageCount) && pageCount >= 0) {
    return page >= pageCount;
  }
  return rowCount < pageLimit;
}

// ======================= ІМПОРТ ЗАМОВЛЕНЬ ЗІ SALESDRIVE =======================

router.post('/import', async (req, res) => {
  try {
    if (!SD_FORM_API_KEY) return res.status(500).json({ error: 'Не встановлено SALESDRIVE_FORM_API_KEY на сервері.' });

    // SalesDrive повертає pagination.pageCount: після останньої сторінки
    // не робимо зайвий запит, який може завершитися помилкою.
    const PAGE_LIMIT = 100;
    let page = 1;
    let sdOrders = [];
    // SalesDrive обмежує: не більше 10 запитів на хвилину до /api/order/list/ —
    // якщо сторінок багато, чекаємо між запитами, щоб не впертися в цей ліміт.
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    while (true) {
      if (page > 1) await sleep(6500);
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_LIMIT), 'filter[statusId]': PULL_STATUS });
      const response = await fetch(`${SD_DOMAIN}/api/order/list/?${params.toString()}`, {
        method: 'GET',
        headers: { 'Form-Api-Key': SD_FORM_API_KEY }
      });
      const rawText = await response.text();
      if (!response.ok) {
        console.warn('SalesDrive import: HTTP', response.status, 'page', page);
        return res.status(502).json({ error: `SalesDrive API: HTTP ${response.status}, сторінка ${page}. Перевірте доступ ключа або повторіть пізніше.` });
      }

      let body;
      try { body = JSON.parse(rawText); } catch (e) {
        console.warn('SalesDrive import: invalid JSON, page', page);
        return res.status(502).json({ error: `SalesDrive повернув некоректну відповідь (сторінка ${page}).` });
      }
      if (!body || (body.status && body.status !== 'success')) {
        console.warn('SalesDrive import: unsuccessful response, page', page);
        return res.status(502).json({ error: `SalesDrive не підтвердив успішне завантаження (сторінка ${page}).` });
      }
      const pageOrders = body.data || body.orders || (Array.isArray(body) ? body : null);
      if (!Array.isArray(pageOrders)) {
        return res.status(502).json({ error: `Не знайдено масив замовлень. Ключі: ${Object.keys(body || {}).join(', ')}` });
      }

      if (pageOrders.length === 0) break; // порожня сторінка — дійшли до кінця

      sdOrders = sdOrders.concat(pageOrders);
      if (isLastSalesDrivePage(body, page, pageOrders.length, PAGE_LIMIT)) break;
      if (page >= 200) {
        return res.status(502).json({ error: 'Імпорт перевищив 200 сторінок. Уточніть фільтр у SalesDrive.' });
      }
      page++;
    }

    let addedRows = 0;
    let skippedDrop = 0;
    let removedDrop = 0;
    for (const sdOrder of sdOrders) {
      const sdId = String(sdOrder.id || sdOrder.orderId);

      // Якщо поле "Дроп" НЕ пусте — пропускаємо і, про всяк випадок,
      // видаляємо це замовлення з бази, якщо воно туди потрапило раніше (до появи фільтра).
      if (!isDropFieldEmpty(sdOrder)) {
        skippedDrop++;
        const del = await pool.query('DELETE FROM orders WHERE sd_id = $1', [sdId]);
        if (del.rowCount) removedDrop++;
        continue;
      }

      const mapped = mapSalesDriveOrder(sdOrder);
      // Пропускаємо замовлення, які вже завантажені (щоб не дублювати при повторному імпорті)
      const existing = await pool.query('SELECT id FROM orders WHERE sd_id = $1 LIMIT 1', [mapped.sdId]);
      if (existing.rows.length) continue;

      for (const item of mapped.products) {
        await pool.query(
          `INSERT INTO orders (sd_id, last_name, first_name, phone, product_name, doc_name, qty, price, ttn, carrier, status, comment, prom_order_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [mapped.sdId, mapped.lastName, mapped.firstName, mapped.phone, item.name, item.docName, item.qty, item.price, mapped.ttn, mapped.carrier, mapped.status, mapped.comment, mapped.promOrderId]
        );
        addedRows++;
      }
    }
    console.info('SalesDrive import: orders', sdOrders.length, 'pages', page, 'skippedDrop', skippedDrop, 'addedRows', addedRows);
    res.json({ message: `Завантажено замовлень зі SalesDrive: ${sdOrders.length} (сторінок: ${page}, пропущено через поле "Дроп": ${skippedDrop}, з них видалено зі списку (були завантажені раніше): ${removedDrop}, нових рядків товарів: ${addedRows}).` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при імпорті: ' + err.message });
  }
});

// ======================= ОНОВЛЕННЯ НАЗВ ТОВАРІВ ДЛЯ ВЖЕ ЗАВАНТАЖЕНИХ ЗАМОВЛЕНЬ =======================
// Якщо "Назву для документів" (чи звичайну назву) відредагували в SalesDrive ПІСЛЯ того,
// як замовлення вже потрапило на наш сайт — назва тут "застигає" такою, якою була на момент
// завантаження. Цей маршрут перетягує актуальні назви зі SalesDrive для замовлень, які вже
// є в нашому списку (без додавання нових замовлень і без дублювання рядків).

router.post('/refresh-names', async (req, res) => {
  try {
    if (!SD_FORM_API_KEY) return res.status(500).json({ error: 'Не встановлено SALESDRIVE_FORM_API_KEY на сервері.' });

    const idsResult = await pool.query('SELECT DISTINCT sd_id FROM orders');
    const remaining = new Set(idsResult.rows.map((r) => String(r.sd_id)));
    if (!remaining.size) return res.json({ message: 'У списку немає замовлень для оновлення.' });

    // SalesDrive обмежує: не більше 10 запитів на хвилину до /api/order/list/ —
    // тому чекаємо між сторінками. Зупиняємось раніше, якщо вже знайшли всі потрібні замовлення.
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const PAGE_LIMIT = 100;
    const MAX_PAGES = 40;
    let page = 1;
    let updatedOrders = 0;
    let updatedRows = 0;
    let skippedMismatch = 0;

    while (page <= MAX_PAGES && remaining.size > 0) {
      if (page > 1) await sleep(6500);
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_LIMIT) });
      const response = await fetch(`${SD_DOMAIN}/api/order/list/?${params.toString()}`, {
        method: 'GET',
        headers: { 'Form-Api-Key': SD_FORM_API_KEY }
      });
      const rawText = await response.text();
      if (!response.ok) break;
      let body;
      try { body = JSON.parse(rawText); } catch (e) { break; }
      const pageOrders = body.data || body.orders || (Array.isArray(body) ? body : []);
      if (!Array.isArray(pageOrders) || pageOrders.length === 0) break;

      for (const sdOrder of pageOrders) {
        const sdId = String(sdOrder.id || sdOrder.orderId);
        if (!remaining.has(sdId)) continue;
        remaining.delete(sdId);

        const mapped = mapSalesDriveOrder(sdOrder);
        const dbRows = await pool.query('SELECT id FROM orders WHERE sd_id = $1 ORDER BY id ASC', [sdId]);
        // Оновлюємо, тільки якщо кількість товарів співпадає — інакше ризикуємо
        // переплутати, який рядок якому товару відповідає.
        if (dbRows.rows.length !== mapped.products.length) {
          // Кількість рядків змінилась (наприклад, комплект розгорнувся в окремі товари) —
          // перестворюємо рядки замовлення, зберігаючи його статус і дату.
          const first = await pool.query('SELECT status, created_at FROM orders WHERE sd_id = $1 ORDER BY id ASC LIMIT 1', [sdId]);
          const keepStatus = first.rows[0] ? first.rows[0].status : mapped.status;
          const keepCreated = first.rows[0] ? first.rows[0].created_at : new Date();
          await pool.query('DELETE FROM orders WHERE sd_id = $1', [sdId]);
          for (const item of mapped.products) {
            await pool.query(
              `INSERT INTO orders (sd_id, last_name, first_name, phone, product_name, doc_name, qty, price, ttn, carrier, status, comment, prom_order_id, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
              [mapped.sdId, mapped.lastName, mapped.firstName, mapped.phone, item.name, item.docName, item.qty, item.price, mapped.ttn, mapped.carrier, keepStatus, mapped.comment, mapped.promOrderId, keepCreated]
            );
            updatedRows++;
          }
          updatedOrders++;
          continue;
        }

        for (let i = 0; i < dbRows.rows.length; i++) {
          await pool.query(
            'UPDATE orders SET product_name = $1, doc_name = $2, comment = $3, prom_order_id = $4 WHERE id = $5',
            [mapped.products[i].name, mapped.products[i].docName, mapped.comment, mapped.promOrderId, dbRows.rows[i].id]
          );
          updatedRows++;
        }
        updatedOrders++;
      }
      if (isLastSalesDrivePage(body, page, pageOrders.length, PAGE_LIMIT)) break;
      page++;
    }

    const parts = [`Оновлено назви для ${updatedOrders} замовлень (${updatedRows} рядків товарів).`];
    if (skippedMismatch) parts.push(`Пропущено (кількість товарів не збіглась): ${skippedMismatch}.`);
    if (remaining.size) parts.push(`Не знайдено серед переглянутих сторінок: ${remaining.size} замовлень.`);
    res.json({ message: parts.join(' ') });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при оновленні назв: ' + err.message });
  }
});

function mapSalesDriveOrder(sdOrder) {
  let rawProducts = sdOrder.products || sdOrder.items || [];
  if (!Array.isArray(rawProducts) && typeof rawProducts === 'object') {
    rawProducts = Object.keys(rawProducts).map((k) => rawProducts[k]);
  }
  const products = [];
  for (const p of rawProducts) {
    const baseName = p.text || p.name || p.title || '';
    const baseDocName = p.documentName || p.text || p.name || p.title || '';
    const amount = Number(p.amount || p.qty || 1) || 1;
    const price = Number(p.price || p.costPerItem || 0) || 0;
    const parts = Array.isArray(p.complect) ? p.complect.filter((c) => c && (c.name || c.text)) : [];
    if (p.isComplect && parts.length) {
      // Комплект: замість назви комплекту друкуємо окремими рядками товари з комплекту.
      // Ціна комплекту лишається на першому рядку (сума замовлення не змінюється), решта — 0.
      parts.forEach((c, idx) => {
        const compName = c.name || c.text || '';
        const qty = amount * (Number(c.count) || 1);
        products.push({
          name: compName,
          docName: compName,
          qty,
          price: idx === 0 ? (price * amount) / qty : 0
        });
      });
    } else {
      products.push({ name: baseName, docName: baseDocName, qty: amount, price });
    }
  }
  if (!products.length) products.push({ name: '', docName: '', qty: 1, price: 0 });

  const contact = sdOrder.primaryContact || {};
  const phoneArr = contact.phone;
  const phone = Array.isArray(phoneArr) ? (phoneArr[0] || '') : (phoneArr || '');

  let deliveryData = sdOrder.ord_delivery_data;
  if (!Array.isArray(deliveryData)) deliveryData = [];
  const delivery = deliveryData[0] || {};
  const carrier = delivery.provider || sdOrder.shipping_method || '';
  const ttn = delivery.trackingNumber || sdOrder.ttn || '';
  // Внутрішній ID замовлення на самому Prom.ua — потрібен для друку етикетки
  // Rozetka Delivery через my.prom.ua (тільки для замовлень з Prom, TTN виду PRM-...).
  let promOrderId = delivery.orderExternalId || '';
  // Укрпошта з Prom: ID замовлення на prom лежить у externalId замовлення (джерело utmCampaign = "Prom").
  if (!promOrderId && carrier === 'ukrposhta' && String(sdOrder.utmCampaign || '').toLowerCase() === 'prom') {
    promOrderId = String(sdOrder.externalId || '');
  }

  return {
    sdId: String(sdOrder.id || sdOrder.orderId),
    lastName: contact.lName || '',
    firstName: contact.fName || '',
    phone,
    ttn,
    carrier,
    promOrderId,
    status: String(sdOrder.statusId || sdOrder.status || PULL_STATUS),
    comment: sdOrder.comment || '',
    products
  };
}

// ======================= СПИСОК ЗАМОВЛЕНЬ (ДЛЯ ІНТЕРФЕЙСУ) =======================

router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY id ASC');
    const groups = Object.create(null);
    const order = [];
    for (const row of result.rows) {
      if (!groups[row.sd_id]) {
        groups[row.sd_id] = {
          sdId: row.sd_id, lastName: row.last_name, firstName: row.first_name,
          ttn: row.ttn, carrier: row.carrier,
          carrierKey: carrierKeyFor(row.carrier, row.ttn),
          carrierLabel: CARRIER_LABELS[carrierKeyFor(row.carrier, row.ttn)] || row.carrier || '—',
          status: row.status, sum: 0, products: []
        };
        order.push(row.sd_id);
      }
      const g = groups[row.sd_id];
      const price = Number(row.price) || 0;
      const qty = Number(row.qty) || 0;
      g.sum += price * qty;
      g.products.push({ name: row.product_name, qty, price });
    }
    res.json(order.map((id) => groups[id]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при завантаженні списку.' });
  }
});

// ======================= ДРУК ТТН (НОВА ПОШТА) =======================

// Об'єднує кілька готових PDF-файлів (як Buffer/Uint8Array) в один, зберігаючи порядок.
async function mergePdfBuffers(buffers) {
  const merged = await PDFLibDocument.create();
  for (const buf of buffers) {
    const src = await PDFLibDocument.load(buf);
    const pages = await merged.copyPages(src, src.getPageIndices());
    pages.forEach((p) => merged.addPage(p));
  }
  return Buffer.from(await merged.save());
}

// Друк ТТН/етикетки Rozetka Delivery — правильний ендпоінт (з'ясовано через
// службову діагностику їхньої Swagger-документації): GET /track/label?id=...&id=...
// Приймає список номерів ЕН одним запитом і повертає готовий PDF (base64) в data.label.
// ОБМЕЖЕННЯ їхнього API: не більше 100 номерів "id" за один запит (arrayMaxSize: 100) —
// тому великі партії розбиваємо на частини по 100 і об'єднуємо готові PDF в один.
const ROZETKA_FETCH_TIMEOUT_MS = 20000;
const ROZETKA_CHUNK_SIZE = 100;

async function fetchRozetkaLabelsBulk(ttns, token) {
  const params = new URLSearchParams();
  ttns.forEach((t) => params.append('id', t));
  const url = `${ROZETKA_API_BASE}/track/label?${params.toString()}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ROZETKA_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Language': 'uk'
      },
      signal: controller.signal
    });
    const rawText = await response.text();
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }
    let body = null;
    try { body = JSON.parse(rawText); } catch (e) {
      return { ok: false, error: 'Відповідь не JSON' };
    }
    const labelBase64 = body && body.data && body.data.label;
    if (!labelBase64) {
      return { ok: false, error: 'Відповідь без поля data.label' };
    }
    return { ok: true, buffer: Buffer.from(labelBase64, 'base64') };
  } catch (e) {
    const reason = e.name === 'AbortError' ? `тайм-аут ${ROZETKA_FETCH_TIMEOUT_MS}мс` : 'помилка з’єднання';
    return { ok: false, error: reason };
  } finally {
    clearTimeout(timeout);
  }
}

router.post('/print-ttn', async (req, res) => {
  try {
    const { sdIds, format = 'invoice', npAccountId = '' } = req.body || {};
    if (!Array.isArray(sdIds) || !sdIds.length) return res.status(400).json({ error: 'Виберіть хоча б одне замовлення.' });
    if (!['invoice', 'label100', 'a4labels'].includes(format)) return res.status(400).json({ error: 'Невідомий формат друку.' });
    if (typeof npAccountId !== 'string') return res.status(400).json({ error: 'Некоректний кабінет Нової пошти.' });

    const selectedIds = [...new Set(sdIds.map(String))];
    const result = await pool.query(
      'SELECT DISTINCT ON (sd_id) sd_id, ttn, carrier, prom_order_id FROM orders WHERE sd_id = ANY($1) ORDER BY sd_id, id',
      [selectedIds]
    );
    const rowsBySdId = new Map(result.rows.map(row => [String(row.sd_id), row]));
    // Кожен блок PDF займає своє місце в порядку таблиці; однакові номери не дублюємо.
    const entries = [], npTtns = [], manualCarrierOrders = [], promLinks = [], messages = [];
    const seen = new Set();
    for (const sdId of selectedIds) {
      const row = rowsBySdId.get(sdId);
      if (!row) { manualCarrierOrders.push(sdId + ' (замовлення вже відсутнє)'); continue; }
      const ttn = String(row.ttn || '').trim();
      if (!ttn) { manualCarrierOrders.push(sdId + ' (немає ТТН)'); continue; }
      const duplicateKey = row.carrier + ':' + ttn;
      if (seen.has(duplicateKey)) continue;
      seen.add(duplicateKey);
      if (row.carrier === 'novaposhta') {
        npTtns.push(ttn);
        entries.push({ carrier: 'np', ttn });
      } else if (row.carrier === 'rozetkaDelivery' && /^PRM-/i.test(ttn)) {
        if (row.prom_order_id) entries.push({ carrier: 'prom', sdId, ttn, promOrderId: row.prom_order_id });
        else manualCarrierOrders.push(sdId + ' (Rozetka Delivery через Prom.ua — невідомий ID, оновіть список)');
      } else if (row.carrier === 'rozetkaDelivery') {
        // Для Rozetka використовуємо наявний пакетний API, але лише для сусідніх
        // рядків: він більше не переставляє всі етикетки після Нової пошти.
        const previous = entries[entries.length - 1];
        if (previous?.carrier === 'rozetka' && previous.ttns.length < ROZETKA_CHUNK_SIZE) previous.ttns.push(ttn);
        else entries.push({ carrier: 'rozetka', ttns: [ttn] });
      } else if (row.carrier === 'ukrposhta' && row.prom_order_id) {
        promLinks.push({ sdId, ttn, url: promUkrposhtaUrl(row.prom_order_id) });
      } else {
        const label = CARRIER_LABELS[row.carrier] || row.carrier || 'невідомий перевізник';
        manualCarrierOrders.push(sdId + ' (' + label + ')');
      }
    }

    let npResults = [];
    if (npTtns.length) {
      try {
        let accounts = await npAccounts.list();
        if (npAccountId) {
          accounts = accounts.filter(a => a.id === npAccountId);
          if (!accounts.length) return res.status(400).json({ error: 'Вибраний кабінет Нової пошти більше не існує. Оновіть налаштування.' });
        }
        npResults = await printNovaPoshtaDocuments(npTtns, accounts, format);
      } catch (err) {
        console.error('Не вдалося прочитати ключі НП:', err.code || err.name);
        npResults = npTtns.map(ttn => ({ ttn, error: 'Не вдалося отримати налаштування кабінетів Нової пошти.' }));
      }
    }
    const npByTtn = new Map(npResults.map(item => [item.ttn, item]));
    const parts = [];
    let cookies = null;
    const autoLogin = process.env.PROM_AUTO_LOGIN === '1';
    if (autoLogin && entries.some(e => e.carrier === 'prom')) {
      try { cookies = await getPromCookies(); }
      catch (_) { messages.push('Не вдалося увійти в Prom.ua. Використайте запасні посилання.'); }
    }
    let rozetkaToken = '', rozetkaSettingsFailed = false;
    if (entries.some(entry => entry.carrier === 'rozetka')) {
      try { rozetkaToken = (await rozetkaConfig()).token; }
      catch (err) {
        console.error('Не вдалося прочитати ключ Rozetka Delivery:', err.code || err.name);
        rozetkaSettingsFailed = true;
      }
    }
    for (const entry of entries) {
      if (entry.carrier === 'np') {
        const item = npByTtn.get(entry.ttn);
        if (item?.buffer) parts.push({ buffer: item.buffer, npLabel: true });
      } else if (entry.carrier === 'rozetka') {
        if (!rozetkaToken) {
          messages.push((rozetkaSettingsFailed
            ? 'Не вдалося прочитати ключ Rozetka Delivery. Перевірте налаштування: '
            : 'Не встановлено ключ Rozetka Delivery. Додайте його в Налаштування → Rozetka Delivery: ') + entry.ttns.join(', '));
          continue;
        }
        const labels = await fetchRozetkaLabelsBulk(entry.ttns, rozetkaToken);
        if (labels.ok) {
          try { parts.push({ buffer: await loadPdf(labels.buffer), npLabel: false }); }
          catch (_) { messages.push('Rozetka Delivery повернула некоректний PDF для: ' + entry.ttns.join(', ')); }
        } else messages.push('Помилка Rozetka Delivery для: ' + entry.ttns.join(', ') + '. ' + labels.error + (['HTTP 401', 'HTTP 403'].includes(labels.error) ? '. Перевірте API-ключ у Налаштуваннях → Rozetka Delivery.' : ''));
      } else if (entry.carrier === 'prom') {
        let buffer = null;
        if (cookies) {
          try {
            let response = await fetchPromSticker(entry.promOrderId, entry.ttn, cookies);
            if (!isPdfResponse(response)) {
              cookies = await getPromCookies(true);
              response = await fetchPromSticker(entry.promOrderId, entry.ttn, cookies);
            }
            if (isPdfResponse(response)) buffer = await loadPdf(await response.buffer());
          } catch (_) { /* Запасне посилання замість пропуску етикетки. */ }
        }
        if (buffer) parts.push({ buffer, npLabel: false });
        else promLinks.push({ sdId: entry.sdId, ttn: entry.ttn, url: promStickerUrl(entry.promOrderId, entry.ttn) });
      }
    }
    let pdfBase64 = '';
    if (parts.length && format === 'a4labels' && parts.some(p => p.npLabel)) {
      pdfBase64 = (await composeA4Labels(parts)).toString('base64');
    } else if (parts.length === 1) pdfBase64 = parts[0].buffer.toString('base64');
    else if (parts.length > 1) pdfBase64 = (await mergePdfBuffers(parts.map(p => p.buffer))).toString('base64');
    if (manualCarrierOrders.length) messages.push('Потрібно перевірити або роздрукувати вручну: ' + manualCarrierOrders.join(', '));
    const npReport = npResults.map(({ ttn, accountName, error }) => ({ ttn, accountName, error }));
    res.json({ pdfBase64, promLinks, npReport, manualMessage: messages.join('\n') });
  } catch (err) {
    // Ключі й службові URL не потрапляють у відповідь або логи.
    console.error('Помилка друку ТТН:', err.code || err.name);
    res.status(500).json({ error: 'Не вдалося підготувати PDF для друку ТТН.' });
  }
});

// ======================= ЗАВЕРШЕННЯ ЗАМОВЛЕНЬ =======================

router.post('/finish', async (req, res) => {
  try {
    if (!SD_FORM_API_KEY) return res.status(500).json({ error: 'Не встановлено SALESDRIVE_FORM_API_KEY на сервері.' });
    const { sdIds } = req.body;
    if (!Array.isArray(sdIds) || !sdIds.length) return res.status(400).json({ error: 'Виберіть хоча б одне замовлення.' });

    for (const sdId of sdIds) {
      const response = await fetch(`${SD_DOMAIN}/api/order/update/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ form: SD_FORM_API_KEY, id: sdId, data: { statusId: DONE_STATUS } })
      });
      if (!response.ok) {
        const text = await response.text();
        return res.status(502).json({ error: `Не вдалося оновити статус у SalesDrive для замовлення ${sdId}: ${text.substring(0, 300)}` });
      }
    }

    await pool.query('DELETE FROM orders WHERE sd_id = ANY($1)', [sdIds]);
    res.json({ message: `Завершено та видалено замовлень: ${sdIds.length}.` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при завершенні: ' + err.message });
  }
});

// ======================= ОЧИЩЕННЯ СПИСКУ (БЕЗ ЗМІНИ СТАТУСУ В SALESDRIVE) =======================
// На відміну від "Завершити" — тут НЕ звертаємось до SalesDrive і НЕ міняємо там статус,
// просто прибираємо замовлення з нашого локального списку (наприклад, якщо його не можна
// надрукувати звідси і воно просто заважає в списку).

router.post('/clear', async (req, res) => {
  try {
    const { sdIds } = req.body;
    if (!Array.isArray(sdIds) || !sdIds.length) return res.status(400).json({ error: 'Виберіть хоча б одне замовлення.' });

    const result = await pool.query('DELETE FROM orders WHERE sd_id = ANY($1)', [sdIds]);
    res.json({ message: `Прибрано зі списку: ${sdIds.length} замовлень (рядків видалено: ${result.rowCount}). Статус у SalesDrive НЕ змінювався.` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при очищенні: ' + err.message });
  }
});

// ======================= СПИСОК ТОВАРІВ: НА ЯКІ ДРУКУВАТИ ГАРАНТІЮ =======================
// Позначається один раз на товар; якщо в замовленні є хоч один такий товар —
// для всього замовлення друкується повний "Гарантійний талон".

router.get('/products', async (req, res) => {
  try {
    // У цьому списку й для позначення "друкувати гарантію" ЗАВЖДИ використовуємо звичайну
    // назву товару (product_name), а НЕ "Назву для документів" — щоб список був однорідним.
    // "Назва для документів" (якщо є) використовується тільки в самому тексті талону/замовлення.
    const result = await pool.query(
      `SELECT DISTINCT product_name AS product_key
       FROM orders
       WHERE product_name <> ''
       ORDER BY product_key ASC`
    );
    const warrantyMap = await getProductWarrantyMap();
    const products = result.rows.map((r) => ({ key: r.product_key, isWarranty: !!warrantyMap[r.product_key] }));
    res.json({ products });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при завантаженні списку товарів.' });
  }
});

router.post('/products', async (req, res) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Некоректні дані.' });
    for (const item of items) {
      await pool.query(
        `INSERT INTO product_warranty (product_key, is_warranty, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (product_key) DO UPDATE SET is_warranty = EXCLUDED.is_warranty, updated_at = now()`,
        [item.key, !!item.isWarranty]
      );
    }
    res.json({ message: 'Збережено.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при збереженні списку товарів.' });
  }
});

// ======================= ГЕНЕРАЦІЯ ГАРАНТІЙНИХ ТАЛОНІВ / ЗАМОВЛЕНЬ (PDF) =======================
// sdIds — у ТОМУ Ж порядку, що й вибрані/відсортовані замовлення на екрані.
// Тип талону (гарантія чи замовлення) визначається АВТОМАТИЧНО за списком товарів вище.

router.post('/print-warranty', async (req, res) => {
  try {
    const { sdIds } = req.body;
    if (!Array.isArray(sdIds) || !sdIds.length) {
      return res.status(400).json({ error: 'Виберіть хоча б одне замовлення.' });
    }

    const warrantyMap = await getProductWarrantyMap();

    const doc = new PDFDocument({ size: 'A4', margin: 40, autoFirstPage: false });
    doc.registerFont('regular', FONT_REGULAR);
    doc.registerFont('bold', FONT_BOLD);

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    const donePromise = new Promise((resolve) => doc.on('end', resolve));

    for (const sdId of sdIds) {
      const result = await pool.query(
        'SELECT last_name, first_name, phone, ttn, product_name, doc_name, qty, price, created_at, comment FROM orders WHERE sd_id = $1 ORDER BY id ASC',
        [sdId]
      );
      if (!result.rows.length) continue;

      const first = result.rows[0];
      let totalQty = 0;
      const products = result.rows.map((r) => {
        const qty = Number(r.qty) || 0;
        totalQty += qty;
        // "key" — звичайна назва товару, саме нею позначено "друкувати гарантію" у списку товарів.
        // "name" — те, що друкується на бланку: "Назва для документів", якщо заповнена, інакше звичайна назва.
        return { key: r.product_name || '', name: r.doc_name || r.product_name || '', qty, price: Number(r.price) || 0 };
      });
      // Якщо серед товарів замовлення є хоч один, позначений у списку як "гарантійний" —
      // друкуємо повний гарантійний талон; інакше — сторінку "Замовлення".
      const isWarranty = products.some((p) => warrantyMap[p.key] === true);

      doc.addPage();
      const pageWidth = doc.page.width;
      const marginLeft = 40;
      const tableWidth = pageWidth - marginLeft * 2;

      // --- Верхній блок: дата, номер замовлення, ТТН, талон/замовлення №, клієнт ---
      doc.font('regular').fontSize(13);
      doc.text(`Дата: ${formatDateUA(first.created_at)}     ${sdId}`, marginLeft, 40);
      doc.font('bold').fontSize(14).text(`ТТН ${first.ttn || '—'}`, marginLeft, 60);
      doc.font('regular').fontSize(13).text(
        isWarranty ? `Гарантійний талон № ${randomDocNumber()}` : `Замовлення №  ${randomDocNumber()}`,
        marginLeft, 82
      );
      doc.text(`${first.last_name || ''} ${first.first_name || ''} ${first.phone || ''}`.trim(), marginLeft, 102);

      // --- Величезна цифра — загальна кількість товарів у замовленні (жирна, мінімум 3 см) ---
      doc.font('bold').fontSize(130);
      doc.text(String(totalQty), 0, 15, { width: pageWidth - 40, align: 'right' });

      // --- Таблиця товарів ---
      let y = 190;
      const colProduct = marginLeft;
      const colQty = pageWidth - 220;
      const colPrice = pageWidth - 160;
      const colSum = pageWidth - 90;
      const productColWidth = colQty - colProduct - 10;

      doc.font('bold').fontSize(11);
      doc.text('Товари', colProduct, y, { width: productColWidth });
      doc.text('К-ть', colQty, y, { width: 40 });
      doc.text('Ціна, грн', colPrice, y, { width: 60 });
      doc.text('Сума, грн', colSum, y, { width: 60 });
      y += 16;
      doc.moveTo(marginLeft, y).lineTo(pageWidth - marginLeft, y).stroke();
      y += 6;

      doc.font('regular').fontSize(11);
      for (const p of products) {
        const sum = p.qty * p.price;
        const nameHeight = doc.heightOfString(p.name, { width: productColWidth });
        doc.text(p.name, colProduct, y, { width: productColWidth });
        doc.text(String(p.qty), colQty, y, { width: 40 });
        doc.text(p.price.toFixed(2), colPrice, y, { width: 60 });
        doc.text(sum.toFixed(2), colSum, y, { width: 60 });
        y += Math.max(nameHeight, 14) + 6;
      }
      doc.moveTo(marginLeft, y).lineTo(pageWidth - marginLeft, y).stroke();
      y += 20;

      // --- Коментар до замовлення зі SalesDrive (якщо є) ---
      const orderComment = (first.comment || '').trim();
      if (orderComment) {
        doc.font('bold').fontSize(10).text('Коментар:', marginLeft, y, { width: tableWidth });
        y = doc.y + 2;
        doc.font('regular').fontSize(10).text(orderComment, marginLeft, y, { width: tableWidth });
        y = doc.y + 14;
      }

      if (isWarranty) {
        // Автопідбір розміру шрифту, щоб увесь гарантійний талон
        // гарантовано вмістився на залишок ЦІЄЇ сторінки (без переносу на другу).
        const availableHeight = doc.page.height - doc.page.margins.bottom - y;
        let scale = 1;
        let neededHeight = layoutWarrantyTalon(doc, marginLeft, y, tableWidth, scale, false);
        while (neededHeight > availableHeight && scale > 0.5) {
          scale = Math.round((scale - 0.05) * 100) / 100;
          neededHeight = layoutWarrantyTalon(doc, marginLeft, y, tableWidth, scale, false);
        }
        layoutWarrantyTalon(doc, marginLeft, y, tableWidth, scale, true);
      } else {
        try {
          doc.image(ORDER_FOOTER_IMAGE, marginLeft, y, { width: tableWidth });
        } catch (imgErr) {
          console.error('Помилка вставки зображення замовлення:', imgErr);
        }
      }
    }

    doc.end();
    await donePromise;
    const pdfBuffer = Buffer.concat(chunks);
    res.json({ pdfBase64: pdfBuffer.toString('base64') });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Помилка сервера при генерації талонів: ' + err.message });
  }
});

module.exports = router;
