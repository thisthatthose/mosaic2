const $ = id => document.getElementById(id);
const PAGE = 40, MAX = 50 * 1024 * 1024, BUCKET = 'mosaic';
const cfg = window.MOSAIC_CONFIG || {};
let db, uid, folders = [], items = [], current = 'all', done = false, loading = false, gen = 0, viewing = null;
const urls = new Map(); // path -> {url, until}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function toast(msg) {
  const t = $('toast');
  // 열린 대화상자 위에도 보이도록 옮겨 붙인다
  (document.querySelector('dialog[open]') || document.body).append(t);
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 4500);
}
const ok = r => { if (r.error) throw r.error; return r.data; };
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); toast('실패: ' + (e.message || e)); } };

/* ---------- 시작 / 로그인 ---------- */
async function start() {
  if (!cfg.url || !cfg.anonKey) {
    $('gate').hidden = false;
    $('gateMsg').textContent = 'config.js 에 Supabase 주소와 키를 먼저 넣어주세요.';
    return;
  }
  try {
    const make = window.__createClient || (await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')).createClient;
    db = make(cfg.url, cfg.anonKey);
  } catch {
    $('gate').hidden = false;
    $('gateMsg').textContent = '서버에 연결할 수 없어요. 인터넷 연결을 확인하고 새로고침하세요.';
    return;
  }
  db.auth.onAuthStateChange((_e, s) => setTimeout(() => session(s), 0));
}
async function session(s) {
  const next = s?.user?.id || null;
  $('gate').hidden = !!next; $('app').hidden = !next;
  if (next === uid) return;
  uid = next;
  db.removeAllChannels();
  if (!uid) { items = []; folders = []; urls.clear(); $('grid').replaceChildren(); return; }
  let timer;
  const changed = () => { clearTimeout(timer); timer = setTimeout(run(sync), 600); };
  db.channel('mosaic')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, changed)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'folders' }, changed)
    .subscribe();
  await run(sync)();
}
$('login').onsubmit = run(async e => {
  e.preventDefault();
  if (!db) return;
  ok(await db.auth.signInWithPassword({ email: $('email').value, password: $('password').value }));
  $('password').value = '';
});

/* ---------- 목록 ---------- */
function query() {
  let q = db.from('items').select('*').order('created_at', { ascending: false });
  if (current === 'none') q = q.is('folder_id', null);
  else if (current !== 'all') q = q.eq('folder_id', current);
  const s = $('search').value.trim();
  if (s) q = q.ilike('title', `%${s.replace(/[\\%_]/g, '\\$&')}%`);
  return q;
}
async function sign(list) {
  const need = list.map(i => i.thumb_path).filter(p => p && !(urls.get(p)?.until > Date.now()));
  if (!need.length) return;
  for (const r of ok(await db.storage.from(BUCKET).createSignedUrls(need, 3600)))
    if (r.signedUrl) urls.set(r.path, { url: r.signedUrl, until: Date.now() + 3000e3 });
}
// 첫 화면부터 다시 읽기. 이미 펼친 개수는 유지해서 스크롤 위치가 튀지 않게 한다.
async function sync() {
  const mine = ++gen;
  folders = ok(await db.from('folders').select('*').order('name'));
  if (current !== 'all' && current !== 'none' && !folders.some(f => f.id === current)) current = 'all';
  const n = Math.min(Math.max(items.length, PAGE), 1000);
  const data = ok(await query().limit(n));
  await sign(data);
  if (mine !== gen) return;
  items = data; done = data.length < n; loading = false;
  drawFolders(); draw();
}
async function more() {
  if (loading || done || !items.length) return;
  loading = true;
  const mine = gen;
  try {
    const data = ok(await query().lt('created_at', items.at(-1).created_at).limit(PAGE));
    await sign(data);
    if (mine !== gen) return;
    items.push(...data); done = data.length < PAGE; draw();
  } finally { loading = false; }
}
new IntersectionObserver(e => e[0].isIntersecting && uid && run(more)(), { rootMargin: '600px' }).observe($('sentinel'));

function drawFolders() {
  const all = [{ id: 'all', name: '전체' }, { id: 'none', name: '미분류' }, ...folders];
  $('folders').replaceChildren(...all.map(f => {
    const b = document.createElement('button');
    b.textContent = f.name;
    b.setAttribute('aria-current', f.id === current);
    b.onclick = run(async () => { current = f.id; items = []; scrollTo(0, 0); await sync(); });
    return b;
  }));
}

/* ---------- Masonry ---------- */
const cards = new Map();
function card(it) {
  const src = urls.get(it.thumb_path)?.url;
  const key = [it.id, it.title, src].join('|');
  let c = cards.get(key);
  if (c) return c;
  c = document.createElement('button');
  c.className = 'card'; c.dataset.key = key;
  c.setAttribute('aria-label', it.title || it.source_url || '이미지');
  if (it.kind === 'image') {
    const img = document.createElement('img');
    img.loading = 'lazy'; img.alt = ''; if (src) img.src = src;
    c.append(img);
  } else {
    const d = document.createElement('div');
    d.className = 'ph'; d.textContent = '🔗 ' + it.source_url;
    c.append(d);
  }
  if (it.title) { const s = document.createElement('span'); s.textContent = it.title; c.append(s); }
  cards.set(key, c);
  return c;
}
function draw() {
  const grid = $('grid'), W = grid.clientWidth;
  $('empty').hidden = !!items.length;
  if (!W) return;
  const gap = W < 600 ? 12 : 22;
  const cols = Math.max(2, Math.floor((W + gap) / (260 + gap)));
  const cw = (W - gap * (cols - 1)) / cols;
  const heights = Array(cols).fill(0), keep = new Set();
  for (const it of items) {
    const c = card(it); c.onclick = run(() => view(it)); keep.add(c);
    // 아주 긴 이미지는 3배까지만 보여주고 원본은 상세 화면에서
    const ratio = it.kind === 'link' ? .75 : Math.min(it.height / it.width || 1, 3);
    const h = cw * ratio, i = heights.indexOf(Math.min(...heights));
    c.firstChild.style.height = h + 'px';
    Object.assign(c.style, { width: cw + 'px', left: i * (cw + gap) + 'px', top: heights[i] + 'px' });
    heights[i] += h + (it.title ? 26 : 0) + gap;
    if (c.parentNode !== grid) grid.append(c);
  }
  for (const c of [...grid.children]) if (!keep.has(c)) c.remove();
  for (const [k, c] of cards) if (!keep.has(c)) cards.delete(k);
  grid.style.height = Math.max(0, ...heights) + 'px';
}
let lastW = 0;
new ResizeObserver(() => { const w = $('grid').clientWidth; if (w !== lastW) { lastW = w; draw(); } }).observe($('grid'));
let st; $('search').oninput = () => { clearTimeout(st); st = setTimeout(run(async () => { items = []; await sync(); }), 300); };

/* ---------- 업로드 ---------- */
const jobs = []; let active = 0;
const hex = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
const folderNow = () => (current === 'all' || current === 'none') ? null : current;

function enqueue(files, source = null) {
  for (const f of files) {
    if (!f.type.startsWith('image/')) { toast(`${f.name}: 이미지 파일이 아니에요`); continue; }
    if (f.size > MAX) { toast(`${f.name}: 50MB를 넘어 올릴 수 없어요`); continue; }
    jobs.push({ file: f, source, folder: folderNow(), owner: uid, state: 'wait' });
  }
  pump();
}
function pump() {
  while (active < 2) {
    const j = jobs.find(j => j.state === 'wait');
    if (!j) break;
    j.state = 'up'; active++;
    upload(j).then(r => j.state = r, e => { console.error(e); j.state = 'fail'; j.error = e.message; })
      .finally(() => { active--; drawQueue(); pump(); });
  }
  drawQueue();
}
async function thumbnail(file) {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = src; await img.decode();
    const width = img.naturalWidth || 1024, height = img.naturalHeight || 1024;
    const s = Math.min(1, 640 / width);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(width * s)); cv.height = Math.max(1, Math.round(height * s));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/webp', .82));
    if (!blob) throw new Error('미리보기를 만들 수 없어요');
    return { blob, width, height };
  } catch (e) {
    throw new Error(e.name === 'EncodingError' ? '이 브라우저가 읽지 못하는 이미지 형식이에요' : e.message);
  } finally { URL.revokeObjectURL(src); }
}
const ext = type => ({ 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }[type] || type.split('/')[1]);
async function put(path, blob) { ok(await db.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: blob.type })); }
async function upload(j) {
  if (j.owner !== uid) throw new Error('계정이 바뀌었어요');
  const hash = await hex(await j.file.arrayBuffer());
  if (ok(await db.from('items').select('id').eq('hash', hash).limit(1)).length) return 'dup';
  const t = await thumbnail(j.file);
  const path = `${uid}/${hash}.${ext(j.file.type)}`, thumb_path = `${uid}/${hash}_t.${ext(t.blob.type)}`;
  await put(path, j.file);
  await put(thumb_path, t.blob);
  const r = await db.from('items').insert({
    kind: 'image', title: '', source_url: j.source, folder_id: j.folder, hash, path, thumb_path,
    width: t.width, height: t.height, bytes: j.file.size
  });
  if (r.error?.code === '23505') return 'dup';
  ok(r);
  run(sync)();
  return 'ok';
}
function drawQueue() {
  const q = $('queue');
  const label = { wait: '대기', up: '올리는 중…', ok: '저장됨', dup: '이미 있음', fail: '실패' };
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i];
    if ((j.state === 'ok' || j.state === 'dup') && !j.timer)
      j.timer = setTimeout(() => { jobs.splice(jobs.indexOf(j), 1); drawQueue(); }, 3000);
  }
  q.hidden = !jobs.length;
  q.replaceChildren(...jobs.map(j => {
    const row = document.createElement('div'), name = document.createElement('span'), right = document.createElement('span');
    name.textContent = j.file.name || '붙여넣은 이미지'; right.textContent = label[j.state];
    if (j.state === 'fail') {
      right.title = j.error;
      const retry = document.createElement('button'), drop = document.createElement('button');
      retry.textContent = '재시도'; retry.onclick = () => { j.state = 'wait'; pump(); };
      drop.textContent = '✕'; drop.onclick = () => { jobs.splice(jobs.indexOf(j), 1); drawQueue(); };
      right.textContent = '실패 '; right.append(retry, drop);
    }
    row.append(name, right); return row;
  }));
}
addEventListener('beforeunload', e => { if (jobs.some(j => ['wait', 'up', 'fail'].includes(j.state))) e.preventDefault(); });

/* ---------- 주소 담기 ---------- */
async function addUrl(raw) {
  let u;
  try { u = new URL(raw.trim()); } catch { return toast('주소 형식을 확인하세요'); }
  if (!/^https?:$/.test(u.protocol)) return toast('http 또는 https 주소만 담을 수 있어요');
  let file = null;
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
    const b = await r.blob();
    if (r.ok && b.type.startsWith('image/'))
      file = new File([b], decodeURIComponent(u.pathname.split('/').pop()) || 'image', { type: b.type });
  } catch { /* CORS 등으로 가져올 수 없으면 링크로 보관 */ }
  if (file) return enqueue([file], u.href);
  const r = await db.from('items').insert({
    kind: 'link', title: u.hostname, source_url: u.href, folder_id: folderNow(),
    hash: await hex(new TextEncoder().encode('link:' + u.href))
  });
  if (r.error?.code === '23505') return toast('이미 담긴 주소예요');
  ok(r);
  toast('이미지를 직접 가져올 수 없어 링크만 보관했어요. 이미지가 필요하면 저장해서 올려주세요.');
  await sync();
}
$('addBtn').onclick = () => $('addDlg').showModal();
$('files').onchange = e => { enqueue([...e.target.files]); e.target.value = ''; $('addDlg').close(); };
const submitUrl = run(async () => {
  const v = $('url').value; if (!v) return;
  $('url').value = ''; $('addDlg').close(); await addUrl(v);
});
$('urlBtn').onclick = submitUrl;
$('url').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submitUrl(); } };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (uid) enqueue([...e.dataTransfer.files]); });
addEventListener('paste', run(async e => {
  if (!uid || e.target.matches('input')) return;
  const files = [...e.clipboardData.files];
  if (files.length) return enqueue(files);
  const t = e.clipboardData.getData('text');
  if (/^https?:\/\//i.test(t.trim())) await addUrl(t);
}));

/* ---------- 상세 ---------- */
async function view(it) {
  viewing = it;
  $('vTitle').value = it.title;
  $('vFolder').replaceChildren(new Option('미분류', ''), ...folders.map(f => new Option(f.name, f.id)));
  $('vFolder').value = it.folder_id || '';
  $('vSource').hidden = !it.source_url; if (it.source_url) $('vSource').href = it.source_url;
  $('vDownload').hidden = it.kind !== 'image';
  let el;
  if (it.kind === 'image') {
    el = document.createElement('img'); el.alt = it.title;
    el.src = urls.get(it.thumb_path)?.url || '';
  } else { el = document.createElement('p'); el.textContent = it.source_url; }
  $('viewMedia').replaceChildren(el);
  $('viewDlg').showModal();
  if (it.kind === 'image') {
    const full = ok(await db.storage.from(BUCKET).createSignedUrl(it.path, 3600)).signedUrl;
    if (viewing === it) el.src = full;
  }
}
async function patch(it, values) {
  ok(await db.from('items').update(values).eq('id', it.id));
  Object.assign(it, values); toast('저장됨'); await sync();
}
$('vTitle').onchange = run(e => patch(viewing, { title: e.target.value.trim() }));
$('vFolder').onchange = run(e => patch(viewing, { folder_id: e.target.value || null }));
$('vClose').onclick = () => $('viewDlg').close();
$('vDownload').onclick = run(async () => {
  const it = viewing;
  save(ok(await db.storage.from(BUCKET).download(it.path)), (it.title || it.hash.slice(0, 12)) + '.' + it.path.split('.').pop());
});
$('vDelete').onclick = run(async () => {
  if (!confirm('이 자료를 삭제할까요? 되돌릴 수 없어요.')) return;
  const it = viewing;
  ok(await db.from('items').delete().eq('id', it.id));
  $('viewDlg').close();
  if (it.path) ok(await db.storage.from(BUCKET).remove([it.path, it.thumb_path]));
  await sync();
});
function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]/g, '_'); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ---------- 메뉴 ---------- */
const menu = fn => run(async () => { $('menuDlg').close(); await fn(); });
const here = () => folders.find(f => f.id === current) || (toast('먼저 폴더를 선택하세요'), null);
$('menuBtn').onclick = () => $('menuDlg').showModal();
$('newFolder').onclick = menu(async () => {
  const name = prompt('새 폴더 이름')?.trim(); if (!name) return;
  ok(await db.from('folders').insert({ name })); await sync();
});
$('renameFolder').onclick = menu(async () => {
  const f = here(); if (!f) return;
  const name = prompt('폴더 이름', f.name)?.trim(); if (!name) return;
  ok(await db.from('folders').update({ name }).eq('id', f.id)); await sync();
});
$('deleteFolder').onclick = menu(async () => {
  const f = here(); if (!f || !confirm(`'${f.name}' 폴더를 삭제할까요? 안의 자료는 미분류로 남아요.`)) return;
  ok(await db.from('folders').delete().eq('id', f.id)); current = 'all'; await sync();
});
$('logout').onclick = menu(async () => ok(await db.auth.signOut()));

async function everything(table) {
  const out = [];
  for (let from = 0; ; from += 500) {
    const d = ok(await db.from(table).select('*').order('created_at').order('id').range(from, from + 499));
    out.push(...d); if (d.length < 500) return out;
  }
}
$('backup').onclick = menu(async () => {
  toast('백업을 만드는 중이에요. 창을 닫지 마세요.');
  const { zip } = await import('https://cdn.jsdelivr.net/npm/fflate@0.8.2/+esm');
  const data = { folders: await everything('folders'), items: await everything('items') };
  const day = new Date().toLocaleDateString('sv');
  let files = {}, size = 0, part = 1;
  const flush = async () => {
    const bytes = await new Promise((res, rej) => zip(files, { level: 0 }, (e, d) => e ? rej(e) : res(d)));
    save(new Blob([bytes], { type: 'application/zip' }), `mosaic-${day}-${part++}.zip`);
    files = {}; size = 0;
  };
  files['mosaic.json'] = new TextEncoder().encode(JSON.stringify(data, null, 2));
  for (const it of data.items) {
    if (!it.path) continue;
    const b = ok(await db.storage.from(BUCKET).download(it.path));
    if (size && size + b.size > 200e6) await flush();
    files['images/' + it.path.split('/').pop()] = new Uint8Array(await b.arrayBuffer());
    size += b.size;
  }
  await flush();
  toast('백업 완료');
});

/* ---------- 연결 상태 ---------- */
const net = () => { $('offline').hidden = navigator.onLine; };
addEventListener('online', () => { net(); if (uid) run(sync)(); });
addEventListener('offline', net); net();
document.addEventListener('visibilitychange', () => { if (!document.hidden && uid) run(sync)(); });

start();
