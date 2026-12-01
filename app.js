'use strict';

/* ============ Настройки ============ */
// п.3: рамка расширена на юг, чтобы вошёл Днестровск
const BOUNDS = [[46.55, 28.55], [48.25, 30.20]];
const MIN_ZOOM = 9, MAX_ZOOM = 18;
const STALE_DAYS = 90;            // п.5: через сколько дней «Работает» без подтверждения считается устаревшим
const CITIES = [
  { n: 'Тирасполь', lat: 46.8403, lon: 29.6433, z: 13 },
  { n: 'Бендеры', lat: 46.8300, lon: 29.4800, z: 14 },
  { n: 'Рыбница', lat: 47.7667, lon: 29.0000, z: 14 },
  { n: 'Дубоссары', lat: 47.2650, lon: 29.1667, z: 14 },
  { n: 'Слободзея', lat: 46.7333, lon: 29.7000, z: 14 },
  { n: 'Григориополь', lat: 47.1500, lon: 29.3000, z: 14 },
  { n: 'Каменка', lat: 48.0333, lon: 28.7000, z: 14 },
  { n: 'Днестровск', lat: 46.6167, lon: 29.9000, z: 14 },
];
const TAGS = [
  ['free', 'Бесплатно'], ['paid', 'Платно'], ['soap', 'Есть мыло и бумага'],
  ['wheelchair', 'Доступно для колясок'], ['near', 'Рядом с парком / остановкой'],
];
const STATUS = {
  working: { label: 'Работает', color: '#2e7d32' },
  closed: { label: 'Временно закрыто', color: '#c62828' },
  check: { label: 'Требует уточнения', color: '#ef6c00' },
};
const DAY = 864e5;

/* ============ Утилиты ============ */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const fmtDT = t => new Date(t).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const fmtD = t => new Date(t).toLocaleDateString('ru-RU');
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function dist(lat1, lon1, lat2, lon2) {
  const R = 6371000, r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
const fmtDist = m => m < 1000 ? Math.round(m / 10) * 10 + ' м' : (m / 1000).toFixed(1).replace('.', ',') + ' км';
const inBounds = (lat, lon) => lat >= BOUNDS[0][0] && lat <= BOUNDS[1][0] && lon >= BOUNDS[0][1] && lon <= BOUNDS[1][1];
const nearestCity = (lat, lon) => CITIES.reduce((b, c) => dist(lat, lon, c.lat, c.lon) < dist(lat, lon, b.lat, b.lon) ? c : b).n;

let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3000);
}

function choose(title, items) {
  return new Promise(res => {
    const d = $('dialog');
    d.innerHTML = '<div class="dlg"><h3>' + esc(title) + '</h3>' +
      items.map((t, i) => '<button data-i="' + i + '">' + esc(t) + '</button>').join('') +
      '<button data-i="-1" class="cancel">Отмена</button></div>';
    d.hidden = false;
    d.onclick = e => {
      const b = e.target.closest('button');
      if (!b && e.target !== d) return;
      d.hidden = true; res(b ? +b.dataset.i : -1);
    };
  });
}

/* ============ Хранилище (IndexedDB) ============ */
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('pmr-toilets', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('points', { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(mode, fn) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const t = db.transaction('points', mode);
    const req = fn(t.objectStore('points'));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const DB = {
  all: () => tx('readonly', s => s.getAll()),
  put: p => tx('readwrite', s => s.put(p)),
  del: id => tx('readwrite', s => s.delete(id)),
};

let points = [];

/* ============ Статусы и фильтры ============ */
// п.5: «Работает» без подтверждения дольше STALE_DAYS показываем как «Требует уточнения»
function staleDays(p) {
  const d = Math.floor((Date.now() - (p.confirmedAt || p.updatedAt)) / DAY);
  return d;
}
function eff(p) { return p.status === 'working' && staleDays(p) > STALE_DAYS ? 'check' : p.status; }

const filter = { onlyWorking: false, tags: new Set() };
const visible = () => points.filter(p =>
  (!filter.onlyWorking || eff(p) === 'working') && [...filter.tags].every(t => p.tags.includes(t)));

/* ============ Карта ============ */
const map = L.map('map', {
  zoomControl: false, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM,
  maxBounds: BOUNDS, maxBoundsViscosity: 1.0,
}).setView([46.8403, 29.6433], 13);
map.attributionControl.setPrefix(false);

// crossOrigin нужен, чтобы service worker мог кэшировать тайлы для офлайна
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM, crossOrigin: true, keepBuffer: 2,
  attribution: '© OpenStreetMap',
}).addTo(map);

// п.6: кластеризация пинов
const cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 55, disableClusteringAtZoom: 17 });
map.addLayer(cluster);

let selId = null, pickMode = false, pickSpot = null, draftMarker = null;

const pinIcon = (status, sel) => L.divIcon({
  className: 'pin-wrap', iconSize: [40, 40], iconAnchor: [20, 40],
  html: `<div class="pin${sel ? ' selected' : ''}" style="background:${STATUS[status].color}"><span>🚻</span></div>`,
});

function renderMarkers() {
  cluster.clearLayers();
  cluster.addLayers(visible().map(p => {
    const m = L.marker([p.lat, p.lon], { icon: pinIcon(eff(p), p.id === selId), keyboard: false });
    m.on('click', () => { if (!pickMode) openSheet(p.id, true); });
    return m;
  }));
  const n = filter.tags.size + (filter.onlyWorking ? 1 : 0);
  $('btnFilter').textContent = n ? `Фильтры (${n})` : 'Фильтры';
}

map.on('click', e => {
  if (pickMode) {
    pickSpot = e.latlng;
    if (draftMarker) draftMarker.remove();
    draftMarker = L.marker(e.latlng, {
      interactive: false,
      icon: L.divIcon({ className: 'pin-wrap', html: '<div class="draft">📍</div>', iconSize: [40, 40], iconAnchor: [20, 40] }),
    }).addTo(map);
    $('pickNext').disabled = false;
  } else {
    closeSheet(); closeFilter();
  }
});

/* ============ Геопозиция и слежение (п.11) ============ */
let lastPos = null, watchId = null, follow = false, userDot = null, userAcc = null;

function drawUser() {
  if (!lastPos) return;
  const ll = [lastPos.lat, lastPos.lon];
  if (!userDot) {
    userAcc = L.circle(ll, { radius: lastPos.acc || 0, color: '#1976d2', weight: 1, fillOpacity: .12, interactive: false }).addTo(map);
    userDot = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#1976d2', fillOpacity: 1, interactive: false }).addTo(map);
  } else {
    userDot.setLatLng(ll); userAcc.setLatLng(ll); userAcc.setRadius(lastPos.acc || 0);
  }
}

function geoError(err) {
  const msg = err.code === 1
    ? 'Нет доступа к геопозиции. Разрешите доступ к местоположению для этого сайта/приложения в настройках телефона.'
    : err.code === 2 ? 'Не удалось определить местоположение. Проверьте, включён ли GPS.'
    : 'Определение местоположения заняло слишком много времени. Попробуйте ещё раз.';
  alert(msg);
}

function getPos(maxAgeMs = 0) {
  if (lastPos && Date.now() - lastPos.t <= maxAgeMs) return Promise.resolve(lastPos);
  return new Promise(res => {
    if (!navigator.geolocation) { alert('Геолокация не поддерживается этим браузером.'); return res(null); }
    navigator.geolocation.getCurrentPosition(p => {
      lastPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
      drawUser(); res(lastPos);
    }, e => { geoError(e); res(null); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
  });
}

function onWatch(p) {
  const first = !lastPos;
  lastPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
  drawUser();
  if (first) map.setView([lastPos.lat, lastPos.lon], Math.max(map.getZoom(), 16));
  else if (follow) map.panTo([lastPos.lat, lastPos.lon], { animate: true });
  updateSheetDistance();
}

function setTrackButton() {
  const b = $('btnTrack');
  b.classList.toggle('on', watchId != null);
  b.textContent = watchId == null ? '📡 Следить за мной' : (follow ? '📡 Слежение: вкл (нажмите — выкл)' : '📡 Вернуться к себе');
}

function toggleTrack() {
  if (!navigator.geolocation) return alert('Геолокация не поддерживается этим браузером.');
  if (watchId == null) {
    follow = true;
    watchId = navigator.geolocation.watchPosition(onWatch, e => { stopTrack(); geoError(e); },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
    if (lastPos) map.setView([lastPos.lat, lastPos.lon], Math.max(map.getZoom(), 16));
  } else if (!follow) {
    follow = true;
    if (lastPos) map.panTo([lastPos.lat, lastPos.lon]);
  } else stopTrack();
  setTrackButton();
}
function stopTrack() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; follow = false; setTrackButton();
}
map.on('dragstart', () => { if (watchId != null && follow) { follow = false; setTrackButton(); } });

/* ============ Нижняя панель с карточкой ============ */
const find = id => points.find(p => p.id === id);

function openSheet(id, focus) {
  const p = find(id); if (!p) return;
  closeFilter();
  selId = id; fillSheet(p);
  $('sheet').hidden = false; document.body.classList.add('sheet-open');
  renderMarkers();
  if (focus) {
    const z = Math.max(map.getZoom(), 16);
    const pt = map.project([p.lat, p.lon], z).add([0, Math.min(innerHeight * 0.2, 180)]);
    map.setView(map.unproject(pt, z), z);
  }
}
function closeSheet() {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true; document.body.classList.remove('sheet-open');
  selId = null; renderMarkers();
}

function updateSheetDistance() {
  const el = $('sDist'), p = selId && find(selId);
  if (!el || !p || !lastPos) return;
  el.textContent = '📏 ' + fmtDist(dist(lastPos.lat, lastPos.lon, p.lat, p.lon)) + ' от вас';
}

function fillSheet(p) {
  const e = eff(p), st = STATUS[e], days = staleDays(p);
  const stale = e !== p.status;
  $('sheetBody').innerHTML = `
    ${p.photo ? `<img class="photo" src="${p.photo}" alt="">` : ''}
    <h2>${esc(p.name)}</h2>
    <div class="status" style="color:${st.color}">● ${st.label}${stale ? ` <small>(не подтверждали ${days} дн.)</small>` : ''}</div>
    <div>🕒 ${esc(p.hours)}</div>
    <div class="dist" id="sDist"></div>
    ${p.desc ? `<p>${esc(p.desc)}</p>` : ''}
    <div class="chips">${p.tags.map(t => `<span class="chip">${esc((TAGS.find(x => x[0] === t) || [, t])[1])}</span>`).join('')}</div>
    <div class="muted">Проверено: ${fmtD(p.confirmedAt || p.updatedAt)} · Обновлено: ${fmtDT(p.updatedAt)} · Добавлено: ${fmtD(p.createdAt)}</div>
    <button class="btn green" id="sConfirm">✅ Подтверждаю: работает</button>
    <button class="btn blue" id="sRoute">🧭 Построить маршрут</button>
    <div class="row"><button class="btn" id="sEdit">✏️ Редактировать</button><button class="btn danger" id="sDel">🗑 Удалить</button></div>`;
  updateSheetDistance();
  $('sConfirm').onclick = () => confirmPoint(p.id);
  $('sRoute').onclick = () => openRoute(p);
  $('sEdit').onclick = () => openEditor(JSON.parse(JSON.stringify(p)), false);
  $('sDel').onclick = async () => {
    if (!confirm(`Удалить точку «${p.name}»?`)) return;
    await DB.del(p.id); points = points.filter(x => x.id !== p.id); closeSheet(); renderMarkers();
  };
}

// сдвиг ручки вниз закрывает панель
(() => {
  let y0 = null; const h = $('sheetHandle');
  h.addEventListener('touchstart', e => y0 = e.touches[0].clientY, { passive: true });
  h.addEventListener('touchend', e => { if (y0 != null && e.changedTouches[0].clientY - y0 > 30) closeSheet(); y0 = null; });
  h.addEventListener('click', closeSheet);
})();

// п.5: подтверждение актуальности
async function confirmPoint(id) {
  const p = find(id); if (!p) return;
  p.status = 'working'; p.confirmedAt = p.updatedAt = Date.now();
  await DB.put(p); fillSheet(p); renderMarkers();
  toast('Спасибо! Дата проверки обновлена');
}

function openRoute(p) {
  const { lat, lon } = p;
  if (isIOS) location.href = `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=w`;
  else if (/Android/i.test(navigator.userAgent)) location.href = `geo:${lat},${lon}?q=${lat},${lon}(${encodeURIComponent(p.name)})`;
  else window.open(`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`, '_blank');
}

/* ============ Города, фильтры, ближайший ============ */
$('btnCity').onclick = async () => {
  const i = await choose('Перейти к городу', CITIES.map(c => c.n));
  if (i < 0) return;
  const c = CITIES[i];
  $('btnCity').textContent = `📍 ${c.n} ▾`;
  map.flyTo([c.lat, c.lon], c.z, { duration: .8 });
};

function openFilter() {
  closeSheet();
  const rows = [['onlyWorking', 'Только работающие', filter.onlyWorking], ...TAGS.map(([k, l]) => ['t:' + k, l, filter.tags.has(k)])];
  $('filterBody').innerHTML = rows.map(([k, l, on]) =>
    `<label class="frow"><span>${l}</span><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}></label>`).join('');
  $('filterSheet').hidden = false; document.body.classList.add('filter-open');
}
function closeFilter() { $('filterSheet').hidden = true; document.body.classList.remove('filter-open'); }
$('btnFilter').onclick = () => $('filterSheet').hidden ? openFilter() : closeFilter();
$('fReset').onclick = () => $('filterBody').querySelectorAll('input').forEach(i => i.checked = false);
$('fApply').onclick = () => {
  filter.tags.clear(); filter.onlyWorking = false;
  $('filterBody').querySelectorAll('input:checked').forEach(i => {
    if (i.dataset.k === 'onlyWorking') filter.onlyWorking = true; else filter.tags.add(i.dataset.k.slice(2));
  });
  closeFilter(); renderMarkers();
  if (selId && !visible().some(p => p.id === selId)) closeSheet();
};

$('btnNearest').onclick = async () => {
  const pos = await getPos(30000);
  if (!pos) return;
  const list = visible().map(p => ({ p, d: dist(pos.lat, pos.lon, p.lat, p.lon) })).sort((a, b) => a.d - b.d);
  if (!list.length) return alert('Подходящих точек нет. Проверьте фильтры или добавьте первую точку.');
  const w = list.find(x => eff(x.p) === 'working');
  const best = w || list[0];
  openSheet(best.p.id, false);
  map.fitBounds([[pos.lat, pos.lon], [best.p.lat, best.p.lon]], { paddingTopLeft: [40, 90], paddingBottomRight: [40, Math.round(innerHeight * 0.45)], maxZoom: 17 });
  if (!w) toast('Работающих точек не найдено — показана ближайшая из остальных');
};
$('btnTrack').onclick = toggleTrack;

/* ============ Добавление точки ============ */
$('btnAdd').onclick = async () => {
  const i = await choose('Добавить точку', ['📍 По моему местоположению (GPS)', '🗺 Поставить пин на карте']);
  if (i === 0) {
    const pos = await getPos(10000);
    if (!pos) return;
    if (!inBounds(pos.lat, pos.lon)) return alert('Вы находитесь за пределами ПМР. Поставьте пин на карте вручную.');
    openEditor(newPoint(pos.lat, pos.lon), true);
  } else if (i === 1) {
    pickMode = true; pickSpot = null; $('pickNext').disabled = true;
    $('pickbar').hidden = false; document.body.classList.add('picking'); closeSheet(); closeFilter();
  }
};
function exitPick() {
  pickMode = false; pickSpot = null; $('pickbar').hidden = true; document.body.classList.remove('picking');
  if (draftMarker) { draftMarker.remove(); draftMarker = null; }
}
$('pickCancel').onclick = exitPick;
$('pickNext').onclick = () => { if (!pickSpot) return; const s = pickSpot; exitPick(); openEditor(newPoint(s.lat, s.lng), true); };

const newPoint = (lat, lon) => ({
  id: uid(), name: '', desc: '', lat, lon, city: nearestCity(lat, lon), hours: 'Круглосуточно',
  status: 'working', tags: [], photo: null, createdAt: Date.now(), updatedAt: Date.now(), confirmedAt: Date.now(),
});

/* ============ Редактор точки ============ */
async function imageToDataUrl(file, max = 1024, q = 0.8) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);   // п.4: фото уменьшается, поэтому спокойно едет в экспорте
  } finally { URL.revokeObjectURL(url); }
}

function openEditor(p, isNew) {
  let photo = p.photo;
  const origStatus = p.status;
  const m = /(\d\d:\d\d)\s*[–—-]\s*(\d\d:\d\d)/.exec(p.hours || '');
  const allDay = !m;
  const ed = $('editor');
  ed.innerHTML = `
    <div class="ed-head"><h2>${isNew ? 'Новая точка' : 'Редактирование'}</h2></div>
    <div class="ed-body">
      <label class="t">Название *</label>
      <input type="text" id="eName" maxlength="80" placeholder="Например: Центральный парк, у входа">
      <label class="t">Описание</label>
      <textarea id="eDesc" maxlength="500" placeholder="Как найти, ориентиры…"></textarea>
      <label class="t">Время работы</label>
      <label class="check"><input type="checkbox" id="eAll"> Круглосуточно</label>
      <div class="hours" id="eHours"><input type="time" id="eFrom"> <span>–</span> <input type="time" id="eTo"></div>
      <label class="t">Статус актуальности</label>
      <select id="eStatus">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
      <div class="muted">${isNew ? 'Дата создания проставится автоматически' : `Создано: ${fmtDT(p.createdAt)} · Обновлено: ${fmtDT(p.updatedAt)}`}</div>
      <label class="t">Быстрые теги</label>
      <div id="eTags">${TAGS.map(([k, l]) => `<label class="check"><input type="checkbox" data-t="${k}" ${p.tags.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
      <label class="t">Фото (необязательно)</label>
      <img id="ePhoto" class="photo" hidden alt="">
      <div class="row"><button class="btn" id="eCam">📷 Камера</button><button class="btn" id="eGal">🖼 Галерея</button></div>
      <button class="btn danger" id="eRem" hidden>Убрать фото</button>
      <div class="muted">Координаты: ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} · ${esc(p.city || '')}</div>
    </div>
    <div class="ed-foot"><button id="eCancel" class="btn gray" style="margin:0">Отмена</button><button id="eSave" class="save">Сохранить</button></div>`;
  ed.hidden = false;

  $('eName').value = p.name; $('eDesc').value = p.desc || '';
  $('eAll').checked = allDay; $('eFrom').value = m ? m[1] : '08:00'; $('eTo').value = m ? m[2] : '22:00';
  $('eHours').style.display = allDay ? 'none' : 'flex';
  $('eStatus').value = p.status;
  $('eAll').onchange = () => $('eHours').style.display = $('eAll').checked ? 'none' : 'flex';

  // «Бесплатно» и «Платно» взаимоисключающие
  $('eTags').onchange = e => {
    const t = e.target.dataset.t;
    if (!e.target.checked || (t !== 'free' && t !== 'paid')) return;
    const other = ed.querySelector(`[data-t="${t === 'free' ? 'paid' : 'free'}"]`); other.checked = false;
  };

  const showPhoto = () => { $('ePhoto').hidden = $('eRem').hidden = !photo; if (photo) $('ePhoto').src = photo; };
  showPhoto();
  const pick = async inp => { const f = inp.files[0]; inp.value = ''; if (!f) return;
    try { photo = await imageToDataUrl(f); showPhoto(); } catch { alert('Не удалось прочитать фото.'); } };
  $('eCam').onclick = () => $('fileCam').click();
  $('eGal').onclick = () => $('fileGal').click();
  $('fileCam').onchange = () => pick($('fileCam'));
  $('fileGal').onchange = () => pick($('fileGal'));
  $('eRem').onclick = () => { photo = null; showPhoto(); };

  $('eCancel').onclick = () => { ed.hidden = true; };
  $('eSave').onclick = async () => {
    const name = $('eName').value.trim();
    if (!name) { alert('Введите название точки.'); $('eName').focus(); return; }
    p.name = name;
    p.desc = $('eDesc').value.trim();
    p.hours = $('eAll').checked ? 'Круглосуточно' : `${$('eFrom').value || '08:00'} – ${$('eTo').value || '22:00'}`;
    p.status = $('eStatus').value;
    p.tags = [...ed.querySelectorAll('[data-t]:checked')].map(i => i.dataset.t);
    p.photo = photo;
    p.updatedAt = Date.now();
    // «Работает» выбрано вручную (или точка новая) — это и есть подтверждение; простая правка описания дату проверки не трогает
    if (p.status === 'working' && (isNew || origStatus !== 'working')) p.confirmedAt = p.updatedAt;
    await DB.put(p);
    const i = points.findIndex(x => x.id === p.id);
    if (i >= 0) points[i] = p; else points.push(p);
    ed.hidden = true; renderMarkers();
    if (!isNew) openSheet(p.id, false);
    toast('Сохранено');
  };
}

/* ============ Экспорт / импорт ============ */
async function exportDb() {
  if (!points.length) return alert('В базе пока нет точек.');
  const data = JSON.stringify({ app: 'pmr-toilets', version: 2, exportedAt: Date.now(), points });
  const d = new Date(), z = n => String(n).padStart(2, '0');
  const name = `toilets-pmr-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.json`;
  // Android-приложение (Capacitor): пишем файл в кэш и открываем системное меню «Поделиться»
  const cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.Filesystem && cap.Plugins.Share) {
    try {
      const w = await cap.Plugins.Filesystem.writeFile({ path: name, data, directory: 'CACHE', encoding: 'utf8' });
      await cap.Plugins.Share.share({ title: 'База туалетов ПМР', url: w.uri, dialogTitle: 'Отправить базу' });
    } catch (e) {
      if (!/cancel/i.test(String(e && (e.message || e)))) alert('Не удалось экспортировать: ' + (e && e.message || e));
    }
    return;
  }
  for (const type of ['application/json', 'text/plain']) {
    const file = new File([data], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'База туалетов ПМР' }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
  }
  const a = document.createElement('a');           // запасной вариант: обычное скачивание
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function sanitize(r) {
  if (!r || typeof r !== 'object') return null;
  const name = String(r.name || '').trim().slice(0, 80);
  const lat = +r.lat, lon = +r.lon;
  if (!name || !isFinite(lat) || !isFinite(lon) || !inBounds(lat, lon)) return null;
  const now = Date.now(), num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  return {
    id: typeof r.id === 'string' && r.id ? r.id : uid(), name,
    desc: String(r.desc || '').slice(0, 500), lat, lon,
    city: String(r.city || nearestCity(lat, lon)),
    hours: String(r.hours || 'Круглосуточно').slice(0, 40),
    status: STATUS[r.status] ? r.status : 'check',
    tags: (Array.isArray(r.tags) ? r.tags : []).filter(t => TAGS.some(x => x[0] === t)),
    photo: typeof r.photo === 'string' && r.photo.startsWith('data:image/') && r.photo.length < 1.5e6 ? r.photo : null,
    createdAt: num(r.createdAt, now), updatedAt: num(r.updatedAt, now), confirmedAt: num(r.confirmedAt, num(r.updatedAt, now)),
  };
}

async function importDb(file) {
  let list;
  try {
    const j = JSON.parse(await file.text());
    list = Array.isArray(j) ? j : j.points;
    if (!Array.isArray(list)) throw 0;
  } catch { return alert('Файл не похож на базу туалетов ПМР.'); }

  let added = 0, updated = 0, skipped = 0;
  for (const raw of list) {
    const p = sanitize(raw);
    if (!p) { skipped++; continue; }
    const same = find(p.id);
    if (same) {
      if (p.updatedAt > same.updatedAt) {
        if (!p.photo) p.photo = same.photo;
        Object.assign(same, p); await DB.put(same); updated++;
      } else skipped++;
      continue;
    }
    if (points.some(x => x.name.toLowerCase() === p.name.toLowerCase() && dist(x.lat, x.lon, p.lat, p.lon) < 30)) { skipped++; continue; }
    points.push(p); await DB.put(p); added++;
  }
  renderMarkers();
  alert(`Импорт завершён\nДобавлено: ${added}\nОбновлено: ${updated}\nПропущено (дубликаты/ошибки): ${skipped}`);
}
$('fileImport').onchange = () => { const f = $('fileImport').files[0]; $('fileImport').value = ''; if (f) importDb(f); };

/* ============ Меню ============ */
$('btnMenu').onclick = async () => {
  let tiles = 0;
  try { tiles = (await (await caches.open('tiles-v1')).keys()).length; } catch {}
  const items = ['📤 Экспорт базы (.json, с фото)', '📥 Импорт базы (.json)', `🗑 Очистить кэш карты (${tiles} тайлов)`, 'ℹ️ О приложении'];
  const i = await choose('Меню', items);
  if (i === 0) exportDb();
  else if (i === 1) $('fileImport').click();
  else if (i === 2) { await caches.delete('tiles-v1'); toast('Кэш карты очищен'); }
  else if (i === 3) alert(`Точек в базе: ${points.length}.\nКарта © участники OpenStreetMap.\nДанные хранятся только на вашем телефоне — делайте экспорт для резервной копии.`);
};

/* ============ Запуск ============ */
(async function init() {
  points = (await DB.all()) || [];
  renderMarkers();
  setTrackButton();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  if (isIOS && !isStandalone && !localStorage.getItem('hintClosed')) $('hint').hidden = false;
  $('hintClose').onclick = () => { $('hint').hidden = true; localStorage.setItem('hintClosed', '1'); };
})();
