[22.12.2026 1:31] Nastya: let token = sessionStorage.getItem('sd_token')  null;
let userName = sessionStorage.getItem('sd_name')  null;
let orders = [];

const STATUS_LABELS = { '3': 'На відправку', '11': 'Роздруковано' };

if (token) showApp();

function toggleAuthMode() {
  const showRegister = document.getElementById('registerForm').style.display === 'none';
  document.getElementById('registerForm').style.display = showRegister ? 'block' : 'none';
  document.getElementById('loginForm').style.display = showRegister ? 'none' : 'block';
  document.getElementById('authTitle').textContent = showRegister ? 'SalesDrive — реєстрація' : 'SalesDrive — вхід';
}

async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers  {});
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch('/api' + path, Object.assign({}, options, { headers }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error  'Помилка сервера.');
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
        displayName: document.getElementById('regNameInput').value
      })
    });
    onAuthSuccess(res);
  } catch (err) {
    document.getElementById('registerError').textContent = err.message;
  }
}

function doLogout() {
  sessionStorage.clear();
  location.reload();
}

function showApp() {
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('app').style.display = 'block';
  document.getElementById('userLabel').textContent = userName;
  loadOrders();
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

async function importOrders() {
  const btn = document.getElementById('importBtn');
  btn.disabled = true; btn.textContent = 'Завантаження…';
  try {
    const res = await api('/orders/import', { method: 'POST' });
    alert(res.message);
    await loadOrders();
  } catch (err) {
    alert('Помилка: ' + err.message);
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
[22.12.2026 1:31] Nastya: let list = orders.slice();
  if (filterCarrier) list = list.filter((o) => (o.carrierKey  o.carrier) === filterCarrier);
  if (filterText) {
    list = list.filter((o) => {
      const clientStr = ((o.lastName  '') + ' ' + (o.firstName  '')).toLowerCase();
      const productsStr = o.products.map((p) => p.name).join(', ').toLowerCase();
      const ttnStr = String(o.ttn  '').toLowerCase();
      return clientStr.indexOf(filterText) !== -1  productsStr.indexOf(filterText) !== -1  ttnStr.indexOf(filterText) !== -1;
    });
  }

  if (sortBy === 'product') {
    // Спочатку товари, на які найбільше замовлень (за спаданням кількості),
    // а замовлення з однаковим товаром — групами, за алфавітом (для стабільності).
    const counts = {};
    list.forEach((o) => {
      const key = (o.products[0] && o.products[0].name)  '';
      counts[key] = (counts[key]  0) + 1;
    });
    list.sort((a, b) => {
      const keyA = (a.products[0] && a.products[0].name)  '';
      const keyB = (b.products[0] && b.products[0].name)  '';
      const diff = (counts[keyB]  0) - (counts[keyA]  0);
      if (diff !== 0) return diff;
      return keyA.localeCompare(keyB, 'uk');
    });
  } else if (sortBy === 'client') {
    list.sort((a, b) => ((a.lastName  '') + ' ' + (a.firstName  '')).trim().localeCompare(((b.lastName  '') + ' ' + (b.firstName  '')).trim(), 'uk'));
  } else if (sortBy === 'sum') {
    list.sort((a, b) => (b.sum  0) - (a.sum  0));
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
  statsEl.textContent = Замовлень у списку: ${total}. Відмічено: ${selected}.;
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
    const statusLabel = STATUS_LABELS[String(o.status)]  (o.status  '');

    let html = '<td class="checkbox-cell"><input type="checkbox" class="order-check" data-id="' + o.sdId + '"></td>';
    html += '<td>' + (o.lastName  '') + ' ' + (o.firstName  '') + '</td>';
    html += '<td>' + productsStr + '</td>';
    html += '<td>' + o.sum + '</td>';
    html += '<td>' + (o.ttn  '—') + '</td>';
    html += '<td>' + (o.carrierLabel  '—') + '</td>';
    html += '<td>' + statusLabel + '</td>';
    tr.innerHTML = html;
    body.appendChild(tr);
  });

  updateOrderStats();
}

function getSelectedIds() {
  return Array.from(document.querySelectorAll('.order-check:checked')).map((el) => el.dataset.id);
}
[22.12.2026 1:31] Nastya: async function printSelectedTtn() {
  const ids = getSelectedIds();
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  const format = document.getElementById('printFormat').value;
  const btn = document.getElementById('printTtnBtn');
  btn.disabled = true; btn.textContent = 'Готуємо PDF…';
  try {
    const res = await api('/orders/print-ttn', { method: 'POST', body: JSON.stringify({ sdIds: ids, format }) });
    if (res.pdfBase64) {
      const byteChars = atob(res.pdfBase64);
      const byteNumbers = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
      const blob = new Blob([new Uint8Array(byteNumbers)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    }
    showPromLinks(res.promLinks  []);
    if (res.manualMessage) alert(res.manualMessage);
  } catch (err) {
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
  const ids = getSelectedIds(); // у тому ж порядку, що й на екрані/у ТТН
  if (!ids.length) { alert('Виберіть хоча б одне замовлення.'); return; }
  const btn = document.getElementById('printWarrantyBtn');
  btn.disabled = true; btn.textContent = 'Готуємо PDF…';
  try {
    const res = await api('/orders/print-warranty', { method: 'POST', body: JSON.stringify({ sdIds: ids }) });
    if (res.pdfBase64) {
      const byteChars = atob(res.pdfBase64);
      const byteNumbers = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
      const blob = new Blob([new Uint8Array(byteNumbers)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    }
  } catch (err) {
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
    const products = res.products  [];
    if (!products.length) {
      listEl.innerHTML = '<p style="color:#888;">Товарів поки немає — спочатку завантажте замовлення.</p>';
      return;
[22.12.2026 1:31] Nastya: }
    listEl.innerHTML = products.map((p, idx) => (
      '<label class="product-row-item">' +
        '<input type="checkbox" class="product-warranty-check" data-key="' + idx + '" ' + (p.isWarranty ? 'checked' : '') + '>' +
        '<span>' + p.key + '</span>' +
      '</label>'
    )).join('');
    listEl.dataset.productsJson = JSON.stringify(products.map((p) => p.key));
  } catch (err) {
    listEl.innerHTML = '<p style="color:#c00;">Помилка завантаження: ' + err.message + '</p>';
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


// ===== Налаштування (ключ Нової пошти) =====
async function openSettingsModal() {
  document.getElementById('settingsModalOverlay').classList.add('active');
  document.getElementById('npKeyInput').value = '';
  document.getElementById('settingsMsg').textContent = '';
  document.getElementById('npKeyCurrent').textContent = '…';
  try {
    const res = await api('/orders/settings');
    document.getElementById('npKeyCurrent').textContent = res.hasKey ? res.novaposhtaKeyMasked : 'не вказано';
  } catch (e) {
    document.getElementById('npKeyCurrent').textContent = 'помилка';
    document.getElementById('settingsMsg').style.color = '#c0392b';
    document.getElementById('settingsMsg').textContent = e.message;
  }
}

function closeSettingsModal() {
  document.getElementById('settingsModalOverlay').classList.remove('active');
}

async function saveSettings() {
  const msg = document.getElementById('settingsMsg');
  const key = document.getElementById('npKeyInput').value.trim();
  msg.style.color = '#555';
  msg.textContent = 'Перевіряю й зберігаю…';
  try {
    const res = await api('/orders/settings', { method: 'PUT', body: JSON.stringify({ novaposhtaKey: key }) });
    document.getElementById('npKeyCurrent').textContent = res.novaposhtaKeyMasked;
    document.getElementById('npKeyInput').value = '';
    msg.style.color = '#27ae60';
    msg.textContent = res.message;
  } catch (e) {
    msg.style.color = '#c0392b';
    msg.textContent = e.message;
  }
}
