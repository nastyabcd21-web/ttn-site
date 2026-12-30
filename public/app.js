let token = sessionStorage.getItem('sd_token') || null;
let userName = sessionStorage.getItem('sd_name') || null;
let orders = [];
let npAccounts = [];

const STATUS_LABELS = { '3': 'На відправку', '11': 'Роздруковано' };

if (token) showApp();

function toggleAuthMode() {
  const showRegister = document.getElementById('registerForm').style.display === 'none';
  document.getElementById('registerForm').style.display = showRegister ? 'block' : 'none';
  document.getElementById('loginForm').style.display = showRegister ? 'none' : 'block';
  document.getElementById('authTitle').textContent = showRegister ? 'SalesDrive — реєстрація' : 'SalesDrive — вхід';
}

async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch('/api' + path, Object.assign({}, options, { headers }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Помилка сервера.');
  return data;
}

function onAuthSuccess(res) {
  token = res.token; userName = res.name;
  sessionStorage.setItem('sd_token', token);
  sessionStorage.setItem('sd_name', userName);
  showApp();
}

async function doLogin() {
  document.getElementById('loginError').textContent = '';
  try {
    const res = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        login: document.getElementById('loginInput').value,
        password: document.getElementById('passwordInput').value
      })
    });
    onAuthSuccess(res);
  } catch (err) {
    document.getElementById('loginError').textContent = err.message;
  }
}

async function doRegister() {
  document.getElementById('registerError').textContent = '';
  try {
    const res = await api('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        login: document.getElementById('regLoginInput').value,
        password: document.getElementById('regPasswordInput').value,
        displayName: document.getElementById('regNameInput').value,
        registrationCode: document.getElementById('regCodeInput').value
      })
    });
    onAuthSuccess(res);
  } catch (err) {
    document.getElementById('registerError').textContent = err.message;
  }
}

function doLogout() {
  sessionStorage.removeItem('sd_token');
  sessionStorage.removeItem('sd_name');
  location.reload();
}

function showApp() {
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('app').style.display = 'block';
  document.getElementById('userLabel').textContent = userName;
  loadOrders();
  refreshNpAccounts().catch(() => {});
}

async function loadOrders() {
  try {
    orders = await api('/orders');
    renderOrders();
  } catch (err) {
    if (err.message.includes('Сесія')) { doLogout(); return; }
    alert('Помилка завантаження: ' + err.message);
  }
}

function importMessage(text, isError = false) {
  const el = document.getElementById('importStatus');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text;
  el.style.color = isError ? '#b91c1c' : '#1f2937';
}

async function importOrders() {
  const btn = document.getElementById('importBtn');
  btn.disabled = true; btn.textContent = 'Завантаження…';
  importMessage('Отримуємо замовлення зі SalesDrive…');
  try {
    const res = await api('/orders/import', { method: 'POST' });
    importMessage(res.message);
    await loadOrders();
  } catch (err) {
    importMessage('Помилка: ' + err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = '⬇️ Завантажити зі SalesDrive';
  }
}

async function refreshProductNames() {
  const btn = document.getElementById('refreshNamesBtn');
  btn.disabled = true; btn.textContent = 'Оновлюємо… (може зайняти хвилину)';
  try {
    const res = await api('/orders/refresh-names', { method: 'POST' });
    alert(res.message);
    await loadOrders();
  } catch (err) {
    alert('Помилка: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = '🔄 Оновити назви товарів';
  }
}

function sortedOrders() {
  const sortBy = document.getElementById('sortBy').value;
  const filterText = document.getElementById('filterText').value.trim().toLowerCase();
  const filterCarrier = document.getElementById('filterCarrier').value;
  let list = orders.slice();
  if (filterCarrier) list = list.filter((o) => (o.carrierKey || o.carrier) === filterCarrier);
  if (filterText) {
    list = list.filter((o) => {
      const clientStr = ((o.lastName || '') + ' ' + (o.firstName || '')).toLowerCase();
      const productsStr = o.products.map((p) => p.name).join(', ').toLowerCase();
      const ttnStr = String(o.ttn || '').toLowerCase();
      return clientStr.indexOf(filterText) !== -1 || productsStr.indexOf(filterText) !== -1 || ttnStr.indexOf(filterText) !== -1;
    });
  }

  if (sortBy === 'product') {
    // Спочатку товари, на які найбільше замовлень (за спаданням кількості),
    // а замовлення з однаковим товаром — групами, за алфавітом (для стабільності).
    const counts = Object.create(null);
    list.forEach((o) => {
      const key = (o.products[0] && o.products[0].name) || '';
      counts[key] = (counts[key] || 0) + 1;
    });
    list.sort((a, b) => {
      const keyA = (a.products[0] && a.products[0].name) || '';
      const keyB = (b.products[0] && b.products[0].name) || '';
      const diff = (counts[keyB] || 0) - (counts[keyA] || 0);
      if (diff !== 0) return diff;
      return keyA.localeCompare(keyB, 'uk');
    });
  } else if (sortBy === 'client') {
    list.sort((a, b) => ((a.lastName || '') + ' ' + (a.firstName || '')).trim().localeCompare(((b.lastName || '') + ' ' + (b.firstName || '')).trim(), 'uk'));
  } else if (sortBy === 'sum') {
    list.sort((a, b) => (b.sum || 0) - (a.sum || 0));
  }
  return list;
}

function toggleSelectAll() {
  const checked = document.getElementById('selectAllCheckbox').checked;
  document.querySelectorAll('.order-check').forEach((el) => { el.checked = checked; });
  updateOrderStats();
}

// Показує, скільки замовлень зараз у списку (з урахуванням фільтрів/пошуку)
// і скільки з них відмічено галочкою.
function updateOrderStats() {
  const statsEl = document.getElementById('orderStats');
  if (!statsEl) return;
  const total = document.querySelectorAll('#ordersBody .order-check').length;
  const selected = document.querySelectorAll('#ordersBody .order-check:checked').length;
  statsEl.textContent = `Замовлень у списку: ${total}. Відмічено: ${selected}.`;
}

function renderOrders() {
  const body = document.getElementById('ordersBody');
  body.innerHTML = '';
  const list = sortedOrders();
  document.getElementById('emptyHint').style.display = list.length ? 'none' : 'block';
  document.getElementById('selectAllCheckbox').checked = false;

  list.forEach((o) => {
    const tr = document.createElement('tr');
    const productsStr = o.products.map((p) => p.name + ' ×' + p.qty).join(', ');
    const statusLabel = STATUS_LABELS[String(o.status)] || (o.status || '');

    const checkCell = tr.insertCell();
    checkCell.className = 'checkbox-cell';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'order-check';
    check.dataset.id = o.sdId;
    checkCell.appendChild(check);
    for (const value of [(o.lastName || '') + ' ' + (o.firstName || ''), productsStr, o.sum,
      o.ttn || '—', o.carrierLabel || '—', statusLabel]) {
      tr.insertCell().textContent = String(value ?? '');
    }
    body.appendChild(tr);
  });

  updateOrderStats();
}

function getSelectedIds() {
  return Array.from(document.querySelectorAll('.order-check:checked')).map((el) => el.dataset.id);
}
function beginPdfPrint() {
  const popup = window.open('', '_blank');
  if (popup) {
    popup.opener = null;
    popup.document.body.textContent = 'Готуємо PDF…';
  }
  return popup;
}
function publishPdf(base64, popup, filename) {
  const box = document.getElementById('pdfDownload');
  box.replaceChildren();
  if (!base64) {
    if (popup && !popup.closed) popup.close();
    if (box.dataset.url) URL.revokeObjectURL(box.dataset.url);
    delete box.dataset.url;
    return;
  }
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], {type: 'application/pdf'}));
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = filename;
  a.textContent = '⬇ Завантажити готовий PDF';
  box.appendChild(a);
  if (popup && !popup.closed) popup.location.href = url;
  // Залишаємо посилання, навіть якщо браузер заблокував нову вкладку.
  if (box.dataset.url) URL.revokeObjectURL(box.dataset.url);
  box.dataset.url = url;
}

function showNpPrintReport(report = []) {
  const box = document.getElementById('npPrintReport');
  box.replaceChildren();
  box.hidden = !report.length;
  if (!report.length) return;
  const failed = report.filter(item => item.error);
  const title = document.createElement('strong');
  title.textContent = `Нова пошта: готово ${report.length - failed.length} з ${report.length}. Не надруковано: ${failed.length}.`;
  box.appendChild(title);
  const details = document.createElement('details');
  details.open = !!failed.length;
  const summary = document.createElement('summary');
  summary.textContent = 'Результат по кожній ТТН';
  details.appendChild(summary);
  const list = document.createElement('ul');
  report.forEach(item => {
    const li = document.createElement('li');
    li.textContent = item.ttn + ' — ' + (item.error || item.accountName || 'Готово');
    if (item.error) li.className = 'print-error';
    list.appendChild(li);
  });
  details.appendChild(list);
  box.appendChild(details);
}

async function printSelectedTtn() {
  const ids = getSelectedIds();
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  const format = document.getElementById('printFormat').value;
  const npAccountId = document.getElementById('npPrintAccount').value;
  const btn = document.getElementById('printTtnBtn');
  const popup = beginPdfPrint();
  btn.disabled = true; btn.textContent = 'Готуємо PDF…';
  try {
    showNpPrintReport();
    showPromLinks([]);
    const res = await api('/orders/print-ttn', { method: 'POST', body: JSON.stringify({ sdIds: ids, format, npAccountId }) });
    publishPdf(res.pdfBase64, popup, 'TTN.pdf');
    showNpPrintReport(res.npReport || []);
    showPromLinks(res.promLinks || []);
    if (res.manualMessage) alert(res.manualMessage);
    if (!res.pdfBase64 && !(res.npReport || []).length && !(res.promLinks || []).length && !res.manualMessage) alert('Немає готових файлів для друку.');
  } catch (err) {
    if (popup && !popup.closed) popup.close();
    alert('Помилка: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = '🖨 Друкувати ТТН (вибрані)';
  }
}

// Етикетки Rozetka Delivery з Prom.ua (PRM-...): кожна відкривається на my.prom.ua
// у вашому браузері (де ви вже увійшли в prom.ua) і одразу завантажується як PDF.
function showPromLinks(links) {
  let box = document.getElementById('promLinksBox');
  if (!links.length) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.id = 'promLinksBox';
    box.style.cssText = 'background:#fff8e1;border:1px solid #f0c36d;border-radius:6px;padding:10px 12px;margin-bottom:12px;font-size:13px;';
    const stats = document.getElementById('orderStats');
    stats.parentNode.insertBefore(box, stats);
  }
  box.innerHTML = '';
  const title = document.createElement('div');
  title.style.cssText = 'font-weight:bold;margin-bottom:6px;';
  title.textContent = 'Етикетки з Prom.ua (Rozetka Delivery, Укрпошта) — натискайте по одній, кожна завантажиться PDF-файлом (потрібно бути увійденою в prom.ua):';
  box.appendChild(title);
  links.forEach((l) => {
    const a = document.createElement('a');
    a.href = l.url; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = '⬇️ ' + l.ttn + ' (замовлення ' + l.sdId + ')';
    a.style.cssText = 'display:inline-block;margin:3px 8px 3px 0;padding:6px 10px;background:#fff;border:1px solid #ccc;border-radius:4px;color:#1a73e8;text-decoration:none;';
    box.appendChild(a);
  });
  const close = document.createElement('button');
  close.textContent = 'Закрити';
  close.style.cssText = 'display:block;margin-top:6px;padding:4px 10px;cursor:pointer;';
  close.onclick = () => box.remove();
  box.appendChild(close);
}

async function printWarranty() {
  const ids = getSelectedIds();
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  const btn = document.getElementById('printWarrantyBtn');
  const popup = beginPdfPrint();
  btn.disabled = true; btn.textContent = 'Готуємо PDF…';
  try {
    const res = await api('/orders/print-warranty', { method: 'POST', body: JSON.stringify({ sdIds: ids }) });
    publishPdf(res.pdfBase64, popup, 'warranty.pdf');
  } catch (err) {
    if (popup && !popup.closed) popup.close();
    alert('Помилка: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = '🎫 Друкувати талони (вибрані)';
  }
}

async function openWarrantyModal() {
  document.getElementById('warrantyModalOverlay').classList.add('active');
  const listEl = document.getElementById('warrantyProductList');
  listEl.textContent = 'Завантаження…';
  try {
    const res = await api('/orders/products');
    const products = res.products || [];
    if (!products.length) {
      listEl.innerHTML = '<p style="color:#888;">Товарів поки немає — спочатку завантажте замовлення.</p>';
      return;
 }
    listEl.replaceChildren();
    products.forEach((product, idx) => {
      const label = document.createElement('label');
      label.className = 'product-row-item';
      const input = document.createElement('input');
      input.type = 'checkbox'; input.className = 'product-warranty-check'; input.dataset.key = idx;
      input.checked = !!product.isWarranty;
      const text = document.createElement('span');
      text.textContent = product.key;
      label.append(input, text);
      listEl.appendChild(label);
    });
    listEl.dataset.productsJson = JSON.stringify(products.map((p) => p.key));
  } catch (err) {
    listEl.textContent = 'Помилка завантаження: ' + err.message;
  }
}

function closeWarrantyModal() {
  document.getElementById('warrantyModalOverlay').classList.remove('active');
}

async function saveWarrantyProducts() {
  const listEl = document.getElementById('warrantyProductList');
  let keys = [];
  try { keys = JSON.parse(listEl.dataset.productsJson || '[]'); } catch (e) { keys = []; }
  const items = Array.from(document.querySelectorAll('.product-warranty-check')).map((cb) => ({
    key: keys[Number(cb.dataset.key)],
    isWarranty: cb.checked
  }));
  try {
    await api('/orders/products', { method: 'POST', body: JSON.stringify({ items }) });
    closeWarrantyModal();
  } catch (err) {
    alert('Помилка збереження: ' + err.message);
  }
}

async function finishSelected() {
  const ids = getSelectedIds();
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  if (!confirm('Надіслати статус у SalesDrive і видалити ' + ids.length + ' замовлень із цього списку?')) return;
  try {
    const res = await api('/orders/finish', { method: 'POST', body: JSON.stringify({ sdIds: ids }) });
    alert(res.message);
    await loadOrders();
  } catch (err) {
    alert('Помилка: ' + err.message);
  }
}

async function clearSelected() {
  const ids = getSelectedIds();
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  if (!confirm('Прибрати ' + ids.length + ' замовлень ТІЛЬКИ з цього списку? Статус у SalesDrive НЕ зміниться — якщо замовлення ще не оброблене, воно знову з\'явиться при наступному завантаженні зі SalesDrive.')) return;
  try {
    const res = await api('/orders/clear', { method: 'POST', body: JSON.stringify({ sdIds: ids }) });
    alert(res.message);
    await loadOrders();
  } catch (err) {
    alert('Помилка: ' + err.message);
  }
}


// ===== Кабінети Нової пошти =====
function renderAccountSelects(selectedId = '') {
  const printSelect = document.getElementById('npPrintAccount');
  const previousPrint = printSelect.value;
  const manage = document.getElementById('npAccountEdit');
  printSelect.replaceChildren(new Option('НП: автоматично (усі кабінети)', ''));
  manage.replaceChildren(new Option('＋ Додати новий кабінет', ''));
  npAccounts.forEach(account => {
    printSelect.add(new Option(account.name, account.id));
    manage.add(new Option(account.name + ' (' + account.keyMasked + ')', account.id));
  });
  printSelect.value = npAccounts.some(a => a.id === previousPrint) ? previousPrint : '';
  manage.value = npAccounts.some(a => a.id === selectedId) ? selectedId : '';
  selectNpAccount();
}

async function refreshNpAccounts(selectedId = '') {
  const res = await api('/orders/settings');
  npAccounts = res.accounts || [];
  renderAccountSelects(selectedId);
}

function selectNpAccount() {
  const id = document.getElementById('npAccountEdit').value;
  const account = npAccounts.find(a => a.id === id);
  document.getElementById('npAccountName').value = account?.name || '';
  document.getElementById('npKeyCurrent').textContent = account ? account.keyMasked : 'не вказано';
  const key = document.getElementById('npKeyInput');
  key.value = '';
  key.placeholder = account ? 'Залиште порожнім, якщо ключ не змінюється' : 'Вставте API-ключ Нової пошти';
  document.getElementById('npDeleteBtn').hidden = !account;
  document.getElementById('npSaveBtn').textContent = account ? 'Зберегти зміни' : 'Додати кабінет';
}

function settingsMessage(text, error = false) {
  const msg = document.getElementById('settingsMsg');
  msg.textContent = text;
  msg.style.color = error ? '#c0392b' : '#23764b';
}
function settingsBusy(busy) {
  ['npSaveBtn', 'npDeleteBtn', 'npAccountEdit', 'npAccountName', 'npKeyInput'].forEach(id => {
    document.getElementById(id).disabled = busy;
  });
}
async function openSettingsModal() {
  document.getElementById('settingsModalOverlay').classList.add('active');
  settingsBusy(true);
  settingsMessage('Завантаження…');
  refreshRozetkaSettings();
  try { await refreshNpAccounts(); settingsMessage(''); }
  catch (e) { settingsMessage(e.message, true); }
  finally { settingsBusy(false); }
}
function closeSettingsModal() {
  document.getElementById('npKeyInput').value = '';
  document.getElementById('rozetkaKeyInput').value = '';
  document.getElementById('settingsModalOverlay').classList.remove('active');
}
async function saveSettings() {
  const id = document.getElementById('npAccountEdit').value;
  const name = document.getElementById('npAccountName').value.trim();
  const apiKey = document.getElementById('npKeyInput').value.trim();
  if (!name || (!id && !apiKey)) { settingsMessage('Вкажіть назву кабінету та API-ключ.', true); return; }
  settingsBusy(true);
  settingsMessage('Перевіряю й зберігаю…');
  try {
    const path = '/orders/settings/novaposhta' + (id ? '/' + encodeURIComponent(id) : '');
    const res = await api(path, { method: id ? 'PUT' : 'POST', body: JSON.stringify({ name, apiKey }) });
    document.getElementById('npKeyInput').value = '';
    await refreshNpAccounts(res.account.id);
    settingsMessage(res.message);
  } catch (e) { settingsMessage(e.message, true); }
  finally { settingsBusy(false); }
}
async function deleteNpAccount() {
  const id = document.getElementById('npAccountEdit').value;
  const account = npAccounts.find(a => a.id === id);
  if (!account || !confirm('Видалити кабінет «' + account.name + '» зі списку друку?')) return;
  settingsBusy(true);
  try {
    const res = await api('/orders/settings/novaposhta/' + encodeURIComponent(id), { method: 'DELETE' });
    await refreshNpAccounts();
    settingsMessage(res.message);
  } catch (e) { settingsMessage(e.message, true); }
  finally { settingsBusy(false); }
}

  
// ===== Rozetka Delivery =====
function rozetkaSettingsMessage(text, error = false) {
  const msg = document.getElementById('rozetkaSettingsMsg');
  msg.textContent = text;
  msg.style.color = error ? '#c0392b' : '#23764b';
}
function renderRozetkaConfig(config) {
  document.getElementById('rozetkaKeyStatus').textContent = config.configured
    ? (config.source === 'environment' ? 'Встановлено через Render' : 'Збережено на сайті')
    : 'Не встановлено';
  document.getElementById('rozetkaDeleteBtn').hidden = config.source !== 'site';
}
function rozetkaBusy(busy) {
  ['rozetkaSaveBtn', 'rozetkaDeleteBtn', 'rozetkaKeyInput'].forEach(id => {
    document.getElementById(id).disabled = busy;
  });
}
async function refreshRozetkaSettings() {
  rozetkaBusy(true);
  document.getElementById('rozetkaKeyStatus').textContent = 'Завантаження…';
  document.getElementById('rozetkaDeleteBtn').hidden = true;
  rozetkaSettingsMessage('');
  try { renderRozetkaConfig(await api('/orders/settings/rozetka')); }
  catch (e) {
    document.getElementById('rozetkaKeyStatus').textContent = 'Не вдалося перевірити';
    rozetkaSettingsMessage(e.message, true);
  } finally { rozetkaBusy(false); }
}
async function saveRozetkaKey() {
  const input = document.getElementById('rozetkaKeyInput');
  const apiKey = input.value.trim();
  if (!apiKey) { rozetkaSettingsMessage('Вставте API-ключ Rozetka Delivery.', true); return; }
  rozetkaBusy(true);
  rozetkaSettingsMessage('Зберігаю…');
  try {
    const config = await api('/orders/settings/rozetka', { method: 'PUT', body: JSON.stringify({ apiKey }) });
    input.value = '';
    renderRozetkaConfig(config);
    rozetkaSettingsMessage(config.message);
  } catch (e) { rozetkaSettingsMessage(e.message, true); }
  finally { rozetkaBusy(false); }
}
async function deleteRozetkaKey() {
  if (!confirm('Видалити збережений на сайті ключ Rozetka Delivery? Друк може бути недоступний.')) return;
  rozetkaBusy(true);
  try {
    const config = await api('/orders/settings/rozetka', { method: 'DELETE' });
    document.getElementById('rozetkaKeyInput').value = '';
    renderRozetkaConfig(config);
    rozetkaSettingsMessage(config.message);
  } catch (e) { rozetkaSettingsMessage(e.message, true); }
  finally { rozetkaBusy(false); }
}
