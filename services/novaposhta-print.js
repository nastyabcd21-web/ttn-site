const fetch = require('node-fetch');
const { PDFDocument } = require('pdf-lib');

const API_URL = 'https://api.novaposhta.ua/v2.0/json/';
const TIMEOUT_MS = 12000;
const CONCURRENCY = 4;
const SINGLE_TTN = /^\d{14}$/;

async function npRequest(apiKey, modelName, calledMethod, methodProperties, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(API_URL, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ apiKey, modelName, calledMethod, methodProperties }),
      signal: controller.signal, size: 2 * 1024 * 1024, redirect: 'error'
    });
    if (!response.ok) return { ok: false, unavailable: response.status === 429 || response.status >= 500 };
    const data = await response.json();
    return { ok: data?.success === true, data: data?.data };
  } catch (_) { return { ok: false, unavailable: true }; }
  finally { clearTimeout(timer); }
}

async function validateApiKey(key, fetchImpl = fetch) {
  // Список відправників вимагає доступу до кабінету, на відміну від загальних довідників.
  const result = await npRequest(key, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' }, fetchImpl);
  return result.ok ? { ok: true } : { ok: false, unavailable: !!result.unavailable };
}

async function ownsDocument(account, ttn, fetchImpl = fetch) {
  const result = await npRequest(account.apiKey, 'InternetDocument', 'getDocumentList', { IntDocNumber: ttn, Page: '1' }, fetchImpl);
  return result.ok && Array.isArray(result.data) && result.data.some(doc => String(doc?.IntDocNumber || '').trim() === ttn);
}

function printUrl(ttn, key, format) {
  const method = format === 'label100' ? 'printMarking100x100' : 'printDocument';
  const zebra = format === 'label100' ? '/zebra/zebra' : '';
  return `https://my.novaposhta.ua/orders/${method}/orders/${encodeURIComponent(ttn)}/type/pdf${zebra}/apiKey/${encodeURIComponent(key)}`;
}

async function loadPdf(buffer) {
  // Помилкові HTML/JSON-відповіді НП іноді мають HTTP 200.
  if (!buffer || buffer.length < 8 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Не PDF');
  const doc = await PDFDocument.load(buffer);
  if (!doc.getPageCount()) throw new Error('PDF без сторінок');
  return buffer;
}

async function fetchSinglePdf(account, ttn, format, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(printUrl(ttn, account.apiKey, format), {
      signal: controller.signal, size: 15 * 1024 * 1024, redirect: 'error'
    });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const buffer = await response.buffer();
    try { return { buffer: await loadPdf(buffer) }; }
    catch (_) { return { error: 'Нова пошта не повернула коректний PDF' }; }
  } catch (err) {
    // Не передаємо err.message: node-fetch може включити URL із секретним API-ключем.
    return { error: err.name === 'AbortError' ? 'тайм-аут Нової пошти' : 'не вдалося з’єднатися з Новою поштою' };
  } finally { clearTimeout(timer); }
}

async function printNovaPoshtaDocuments(ttns, accounts, format, {fetchImpl = fetch, concurrency = CONCURRENCY, maxDurationMs = 85000} = {}) {
  const results = new Array(ttns.length);
  const deadline = Date.now() + maxDurationMs;
  let next = 0;
  async function processOne(ttn) {
    if (!SINGLE_TTN.test(ttn)) return { ttn, error: 'Некоректний номер ТТН (очікується 14 цифр).' };
    if (!accounts.length) return { ttn, error: 'Не додано жодного кабінету Нової пошти в налаштуваннях.' };
    let candidates = accounts;
    // Для кількох кабінетів спочатку шукаємо точний номер серед документів кожного
    // кабінету. Якщо API списку тимчасово не знаходить документ, перевіряємо
    // інші ключі окремим запитом друку цієї ТТН (не всі номери одним запитом).
    if (accounts.length > 1) {
      for (const account of accounts) {
        if (Date.now() > deadline) return { ttn, error: 'Вичерпано час друку. Повторіть для цієї ТТН.' };
        if (await ownsDocument(account, ttn, fetchImpl)) {
          candidates = [account, ...accounts.filter(a => a.id !== account.id)];
          break;
        }
      }
    }
    const failures = [];
    for (const account of candidates) {
      if (Date.now() > deadline) return { ttn, error: 'Вичерпано час друку. Повторіть для цієї ТТН.' };
      const result = await fetchSinglePdf(account, ttn, format, fetchImpl);
      if (result.buffer) return { ttn, accountId: account.id, accountName: account.name, buffer: result.buffer };
      failures.push(account.name + ': ' + result.error);
    }
    return { ttn, error: 'Не вдалося надрукувати в жодному вибраному кабінеті. ' + failures.join('; ') };
  }
  async function worker() {
    while (next < ttns.length) {
      const i = next++;
      results[i] = await processOne(ttns[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), ttns.length) }, worker));
  return results;
}

module.exports = { printNovaPoshtaDocuments, validateApiKey, printUrl, loadPdf };
