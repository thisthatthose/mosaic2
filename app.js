(() => {
  const PAGE_SIZE = 28;
  const BUCKET = 'mosaic';
  // publishable 키는 공개용. 자료 보호는 Supabase의 RLS 정책이 담당
  const SB_URL = 'https://hyzwqnlwdrvvmtbcudzv.supabase.co';
  const SB_KEY = 'sb_publishable_6eboKTwSXE4GJKkBX5Bqvw_rR3ENDcW';

  let sb = null;
  let user = null;
  let folders = [];
  let activeFolderId = null;
  let searchQuery = '';
  let untaggedFilter = false;
  const selectedTagFilters = new Set();
  let items = [];
  let offset = 0;
  let hasMore = true;
  let isLoading = false;
  let loadSeq = 0;
  let sortMode = 'newest';
  try { sortMode = localStorage.getItem('mosaic_sort') || 'newest'; } catch {}
  let selectMode = false;
  const selected = new Set();
  let activeDetailItem = null;
  let pendingUrl = '';
  const signedCache = new Map();

  const $ = (id) => document.getElementById(id);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('toastStack').appendChild(el);
    setTimeout(() => el.remove(), 2400);
  }

  async function boot() {
    $('authView').classList.remove('hidden');
    sb = window.supabase.createClient(SB_URL, SB_KEY);
    const { data } = await sb.auth.getSession();
    if (data?.session?.user) {
      user = data.session.user;
      enterApp();
    }
  }

  async function enterApp() {
    $('authView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    await loadFolders();
    await resetAndLoadItems();
    subscribeRealtime();
    setupInfiniteScroll();
    purgeTrash().catch((err) => console.warn(err)).finally(() => showUsage(true));
  }

  // Auth
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { data, error } = await sb.auth.signInWithPassword({
      email: $('authEmail').value.trim(),
      password: $('authPassword').value
    });
    if (error) return ($('authMsg').textContent = error.message);
    user = data.user;
    enterApp();
  });

  $('btnSignUp').addEventListener('click', async () => {
    const { error } = await sb.auth.signUp({
      email: $('authEmail').value.trim(),
      password: $('authPassword').value
    });
    $('authMsg').textContent = error ? error.message : '계정 생성 요청 완료. 이메일 확인 후 로그인하세요.';
  });

  async function logout() {
    await sb.auth.signOut();
    location.reload();
  }
  $('menuLogout').addEventListener('click', logout);

  // Popovers (smart left/right alignment based on viewport position)
  const ALL_POPOVERS = ['folderPopover', 'tagPopover', 'addPopover', 'morePopover'];
  function closePopovers() {
    ALL_POPOVERS.forEach((id) => {
      const el = $(id);
      if (el) el.classList.add('hidden');
    });
  }
  function positionPopover(triggerEl, popEl) {
    if (!triggerEl || !popEl) return;
    popEl.classList.remove('align-left', 'align-right');
    const r = triggerEl.getBoundingClientRect();
    const center = r.left + r.width / 2;
    if (center > window.innerWidth / 2) {
      popEl.classList.add('align-right');
    } else {
      popEl.classList.add('align-left');
    }
  }
  function togglePopover(triggerEl, popId) {
    const popEl = $(popId);
    if (!popEl) return;
    const willOpen = popEl.classList.contains('hidden');
    closePopovers();
    if (willOpen) {
      positionPopover(triggerEl, popEl);
      popEl.classList.remove('hidden');
    }
  }
  $('navClassified').addEventListener('click', (e) => {
    e.stopPropagation();
    renderFolderPopover();
    togglePopover($('navClassified'), 'folderPopover');
  });
  $('btnTagMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    renderTagPopover();
    togglePopover($('btnTagMenu'), 'tagPopover');
  });
  $('btnAddMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover($('btnAddMenu'), 'addPopover');
  });
  $('btnMoreMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover($('btnMoreMenu'), 'morePopover');
  });
  ALL_POPOVERS.forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('click', (e) => e.stopPropagation());
  });
  document.addEventListener('click', closePopovers);

  // 1초 길게 누르기
  function onLongPress(el, action) {
    let timer = null;
    let fired = false;
    let touch = false;
    let x = 0;
    let y = 0;
    const cancel = () => { clearTimeout(timer); timer = null; };
    el.addEventListener('pointerdown', (e) => {
      cancel();
      fired = false;
      touch = e.pointerType !== 'mouse';
      if (e.button !== 0 || e.target.closest('.overlay-chip')) return;
      x = e.clientX;
      y = e.clientY;
      timer = setTimeout(() => { fired = true; action(); }, 700);
    });
    el.addEventListener('pointermove', (e) => {
      if (Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => el.addEventListener(type, cancel));
    el.addEventListener('contextmenu', (e) => { if (touch || fired) e.preventDefault(); });
    // 길게 누른 뒤 손을 뗄 때의 클릭은 무시
    el.addEventListener('click', (e) => {
      if (!fired) return;
      fired = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  // 작은 선택 팝업. 빈 곳을 누르면 취소
  function openSheet(title, choices) {
    $('sheetTitle').textContent = title;
    const box = $('sheetChoices');
    box.innerHTML = '';
    choices.forEach(({ label, danger, run }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = danger ? 'btn-danger' : 'btn-secondary';
      b.textContent = label;
      b.onclick = () => { closeSheet(); run(); };
      box.appendChild(b);
    });
    $('actionSheet').classList.remove('hidden');
  }
  const closeSheet = () => $('actionSheet').classList.add('hidden');
  $('actionSheet').addEventListener('click', (e) => { if (e.target === $('actionSheet')) closeSheet(); });

  // 취소하기 (Ctrl+Z)
  const undoStack = [];
  let undoing = false;

  function pushUndo(label, run) {
    allCache = null;
    undoStack.push({ label, run });
    if (undoStack.length > 50) undoStack.shift();
  }

  const must = ({ data, error }) => {
    if (error) throw error;
    return data;
  };

  async function undo() {
    if (!user || undoing) return;
    const action = undoStack.pop();
    if (!action) return toast('취소할 작업이 없습니다.');
    undoing = true;
    try {
      await action.run();
      allCache = null;
      $('detailModal').classList.add('hidden');
      renderFolderTabs();
      await resetAndLoadItems();
      toast(`${action.label} 취소됨`);
    } catch (err) {
      console.error(err);
      undoStack.push(action);
      toast(`취소 실패: ${err.message || err}`);
    } finally {
      undoing = false;
    }
  }

  $('menuUndo').addEventListener('click', () => { closePopovers(); undo(); });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== 'KeyZ') return;
    if (e.target.closest?.('input, textarea, select')) return; // 입력 중에는 글자 되돌리기
    e.preventDefault();
    if (!e.repeat) undo();
  });

  // 삭제한 이미지 파일은 취소할 수 있도록 하루 동안 남겨 둔 뒤 정리
  const TRASH_TTL = 24 * 60 * 60 * 1000;
  const trashKey = () => `mosaic_trash_${user.id}`;
  function readTrash() {
    try { return JSON.parse(localStorage.getItem(trashKey())) || []; } catch { return []; }
  }
  function writeTrash(list) {
    try { localStorage.setItem(trashKey(), JSON.stringify(list)); } catch {}
  }

  async function readBin() {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const data = must(await sb.from('trash').select('*').order('deleted_at', { ascending: false }).range(from, from + 999));
      rows.push(...data);
      if (data.length < 1000) return rows;
    }
  }

  // 보관함과 휴지통 어디에서도 쓰지 않는 파일만 삭제
  async function removeUnusedFiles(paths) {
    let binPaths = [];
    try {
      binPaths = (await readBin()).flatMap((r) => [r.data.path, r.data.thumb_path]);
    } catch (err) {
      if (!['42P01', 'PGRST205'].includes(err.code)) return false;
    }
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      const results = await Promise.all(['path', 'thumb_path'].map((column) =>
        sb.from('items').select(column).in(column, chunk)));
      if (results.some((r) => r.error)) return false;
      const used = new Set([...binPaths, ...results.flatMap((r) => r.data.flatMap((row) => Object.values(row)))]);
      const unused = chunk.filter((path) => !used.has(path));
      if (!unused.length) continue;
      const { error } = await sb.storage.from(BUCKET).remove(unused);
      if (error) return false;
    }
    return true;
  }

  // 예전 버전에서 삭제해 이 브라우저에만 기록된 파일 정리
  async function purgeTrash(ttl = TRASH_TTL) {
    for (const entry of readTrash().filter((t) => Date.now() - t.at >= ttl)) {
      if (await removeUnusedFiles(entry.paths)) writeTrash(readTrash().filter((t) => t.at !== entry.at));
    }
  }

  // Folders
  async function loadFolders() {
    const { data } = await sb.from('folders').select('*').order('created_at', { ascending: true });
    folders = data || [];
    renderFolderTabs();
  }

  function renderFolderPopover() {
    const pop = $('folderPopover');
    if (!pop) return;
    pop.innerHTML = '';
    if (!folders.length) {
      const empty = document.createElement('div');
      empty.className = 'pop-item';
      empty.style.opacity = '0.6';
      empty.textContent = '생성된 폴더가 없습니다';
      pop.appendChild(empty);
      return;
    }
    folders.forEach((f) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pop-item' + (activeFolderId === f.id ? ' active' : '');
      b.textContent = f.name;
      b.onclick = () => { closePopovers(); selectFolder(f.id); };
      onLongPress(b, () => { closePopovers(); openFolderSheet(f.id); });
      pop.appendChild(b);
    });
  }

  function renderTagPopover() {
    const pop = $('tagPopover');
    if (!pop) return;
    pop.innerHTML = '';
    const tagSet = new Set();
    if (typeof knownTags !== 'undefined' && knownTags instanceof Map) {
      knownTags.forEach((_, t) => { if (t) tagSet.add(t); });
    }
    if (typeof items !== 'undefined' && Array.isArray(items)) {
      items.forEach((it) => {
        if (Array.isArray(it.tags)) it.tags.forEach((t) => { if (t) tagSet.add(t); });
      });
    }
    const sorted = [...tagSet].sort((a, b) => a.localeCompare(b, 'ko'));

    if (untaggedFilter || selectedTagFilters.size > 0) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'pop-tag-chip clear-chip';
      clearBtn.textContent = '해제';
      clearBtn.onclick = () => {
        untaggedFilter = false;
        selectedTagFilters.clear();
        renderTagPopover();
        resetAndLoadItems();
      };
      pop.appendChild(clearBtn);
    }

    const untaggedBtn = document.createElement('button');
    untaggedBtn.type = 'button';
    untaggedBtn.className = 'pop-tag-chip' + (untaggedFilter ? ' active' : '');
    untaggedBtn.textContent = '미지정';
    untaggedBtn.onclick = () => {
      untaggedFilter = !untaggedFilter;
      renderTagPopover();
      resetAndLoadItems();
    };
    pop.appendChild(untaggedBtn);

    sorted.forEach((tag) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pop-tag-chip' + (selectedTagFilters.has(tag) ? ' active' : '');
      b.textContent = tag;
      b.onclick = () => {
        if (selectedTagFilters.has(tag)) selectedTagFilters.delete(tag);
        else selectedTagFilters.add(tag);
        renderTagPopover();
        resetAndLoadItems();
      };
      pop.appendChild(b);
    });
  }

  function renderFolderTabs() {
    const isAll = activeFolderId === null;
    const isUnsorted = activeFolderId === '__unsorted__';
    const cur = folders.find((f) => f.id === activeFolderId);

    const navAll = $('navAll');
    const navCls = $('navClassified');
    const navUns = $('navUnsorted');
    if (navAll) navAll.classList.toggle('active', isAll);
    if (navUns) navUns.classList.toggle('active', isUnsorted);
    if (navCls) {
      navCls.classList.toggle('active', Boolean(cur));
      navCls.textContent = (cur ? cur.name : '분류') + ' ▾';
    }
    renderFolderPopover();

    const mLabel = isUnsorted ? '미분류' : (cur ? cur.name : '전체');
    $('mFolderBtn').textContent = mLabel + ' ▾';
  }

  if ($('navAll')) $('navAll').addEventListener('click', () => selectFolder(null));
  if ($('navUnsorted')) $('navUnsorted').addEventListener('click', () => selectFolder('__unsorted__'));

  async function selectFolder(id) {
    activeFolderId = id;
    renderFolderTabs();
    await resetAndLoadItems();
  }
  $('btnHome').addEventListener('click', () => selectFolder(null));

  $('mFolderBtn').addEventListener('click', () => {
    const names = ['전체', ...folders.map((f) => f.name)];
    const pick = prompt('이동할 폴더 입력:\n' + names.join(' / '));
    if (!pick) return;
    if (pick.trim() === '전체') return selectFolder(null);
    const found = folders.find((f) => f.name.toLowerCase() === pick.trim().toLowerCase());
    if (found) selectFolder(found.id);
  });

  function openFolderSheet(id) {
    const folder = folders.find((f) => f.id === id);
    if (!folder) return;
    openSheet(`폴더 '${folder.name}'`, [
      { label: '이름 수정', run: () => renameFolder(id) },
      { label: '폴더 삭제 (자료는 남김)', danger: true, run: () => deleteFolder(id) }
    ]);
  }
  onLongPress($('mFolderBtn'), () => openFolderSheet(activeFolderId));

  $('btnNewFolder').addEventListener('click', async () => {
    closePopovers();
    const name = prompt('새 폴더 이름');
    if (!name?.trim()) return;
    const { data, error } = await sb.from('folders').insert({ user_id: user.id, name: name.trim() }).select().single();
    if (error) toast(`저장 실패: ${error.message}`);
    if (!error && data) {
      folders.push(data);
      await selectFolder(data.id);
      toast('폴더 생성됨');
    }
  });

  async function renameFolder(id) {
    const cur = folders.find((f) => f.id === id);
    if (!cur) return;
    const name = prompt('새 폴더 이름', cur.name)?.trim();
    if (!name || name === cur.name) return;
    const oldName = cur.name;
    const { error } = await sb.from('folders').update({ name }).eq('id', id);
    if (error) return toast(error.code === '23505' ? '같은 이름의 폴더가 있습니다.' : `수정 실패: ${error.message}`);
    cur.name = name;
    renderFolderTabs();
    pushUndo('폴더 이름 변경', async () => {
      must(await sb.from('folders').update({ name: oldName }).eq('id', id));
      const f = folders.find((x) => x.id === id);
      if (f) f.name = oldName;
    });
    toast('폴더 이름 변경됨');
  }

  $('menuRenameFolder').addEventListener('click', () => {
    closePopovers();
    if (!activeFolderId) return toast('전체 탭은 이름을 바꿀 수 없습니다.');
    renameFolder(activeFolderId);
  });

  async function deleteFolder(id) {
    const folder = folders.find((f) => f.id === id);
    if (!folder) return;
    const members = await sb.from('items').select('id').eq('folder_id', id);
    if (members.error) return toast(`삭제 실패: ${members.error.message}`);
    const { error } = await sb.from('folders').delete().eq('id', id);
    if (error) return toast(`삭제 실패: ${error.message}`);
    pushUndo('폴더 삭제', async () => {
      must(await sb.from('folders').upsert(folder));
      const ids = members.data.map((m) => m.id);
      for (let i = 0; i < ids.length; i += 100) {
        must(await sb.from('items').update({ folder_id: id }).in('id', ids.slice(i, i + 100)));
      }
      if (!folders.some((f) => f.id === id)) folders.push(folder);
      folders.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    });
    folders = folders.filter((f) => f.id !== id);
    await selectFolder(activeFolderId === id ? null : activeFolderId);
    toast('폴더 삭제됨 · Ctrl+Z로 취소');
  }

  $('menuDeleteFolder').addEventListener('click', () => {
    closePopovers();
    if (!activeFolderId) return toast('전체 탭은 삭제할 수 없습니다.');
    if (confirm('이 폴더를 삭제할까요? 안의 자료는 전체 보관함에 남습니다.')) deleteFolder(activeFolderId);
  });

  // 검색: 제목+태그, 띄어쓰기로 나눈 단어를 모두 포함, 입력 중인 한글도 일부 일치
  const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const JUNG = 'ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ'.split(' ');
  const JONG = ['', ...'ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ')];

  function jamo(text) {
    return [...String(text || '').normalize('NFC').toLowerCase()].map((ch) => {
      const n = ch.charCodeAt(0) - 0xac00;
      if (n < 0 || n > 11171) return ch;
      return CHO[Math.floor(n / 588)] + JUNG[Math.floor((n % 588) / 28)] + JONG[n % 28];
    }).join('');
  }

  const words = (text) => String(text || '').split(/[\s,#]+/).filter(Boolean);

  function matches(item) {
    const itemTags = Array.isArray(item.tags) ? item.tags.filter(Boolean) : [];
    const hasTagFilters = untaggedFilter || selectedTagFilters.size > 0;
    if (hasTagFilters) {
      const isUntagged = itemTags.length === 0;
      const matchesUntagged = untaggedFilter && isUntagged;
      const matchesSelected = selectedTagFilters.size > 0 && [...selectedTagFilters].some((t) => itemTags.includes(t));
      if (!matchesUntagged && !matchesSelected) return false;
    }
    const qs = words(searchQuery);
    if (!qs.length) return true;
    const titleRaw = String(item.title || '').normalize('NFC').toLowerCase();
    const tagsRaw = itemTags.map((t) => String(t || '').normalize('NFC').toLowerCase());
    const combinedRaw = [titleRaw, ...tagsRaw].join(' ');
    const combinedJamo = jamo(combinedRaw);
    const fieldsJamo = [titleRaw, ...tagsRaw].map(jamo);
    return qs.every((w) => {
      const wr = w.normalize('NFC').toLowerCase();
      const wj = jamo(wr);
      return combinedRaw.includes(wr) || combinedJamo.includes(wj) || fieldsJamo.some((f) => f.includes(wj));
    });
  }

  // 검색과 정리에 쓰는 전체 목록 (30초 동안 재사용)
  let allCache = null;
  async function fetchAll() {
    if (allCache && allCache.folder === activeFolderId && Date.now() - allCache.at < 30000) return allCache.rows;
    const folder = activeFolderId;
    const rows = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from('items').select('*').order('created_at', { ascending: false }).range(from, from + 999);
      if (folder === '__unsorted__') q = q.is('folder_id', null); else if (folder) q = q.eq('folder_id', folder);
      const data = must(await q);
      rows.push(...data);
      if (data.length < 1000) break;
    }
    allCache = { folder, rows, at: Date.now() };
    return rows;
  }

  // 저장 공간: 저장소의 실제 파일 크기를 합산
  const QUOTA = 1024 ** 3; // Supabase 무료 요금제 파일 저장소 1GB
  async function storageUsed() {
    let total = 0;
    for (let offset = 0; ; offset += 1000) {
      const data = must(await sb.storage.from(BUCKET).list(user.id, { limit: 1000, offset }));
      total += data.reduce((sum, f) => sum + (f.metadata?.size || 0), 0);
      if (data.length < 1000) return total;
    }
  }

  async function showUsage(warnOnly = false) {
    try {
      const used = await storageUsed();
      const percent = Math.round((used / QUOTA) * 100);
      $('menuUsage').textContent = `저장 공간 ${Math.round(used / 1024 ** 2)}MB / 1GB (${percent}%)`;
      if (warnOnly && percent >= 80) toast(`저장 공간 ${percent}% 사용 중 · ⋯ 메뉴에서 정리하세요`);
    } catch (err) {
      console.warn(err);
      $('menuUsage').textContent = '저장 공간 확인 실패';
    }
  }

  $('btnMoreMenu').addEventListener('click', () => showUsage());
  const SORTERS = {
    newest: null,
    oldest: (a, b) => String(a.created_at).localeCompare(String(b.created_at)),
    large: (a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0),
    small: (a, b) => ((a.width * a.height) || Infinity) - ((b.width * b.height) || Infinity) || 0,
    heavy: (a, b) => (b.bytes || 0) - (a.bytes || 0)
  };
  if (!(sortMode in SORTERS)) sortMode = 'newest';

  const sortButtons = [...document.querySelectorAll('[data-sort]')];
  const markSort = () => sortButtons.forEach((b) => b.classList.toggle('checked', b.dataset.sort === sortMode));
  sortButtons.forEach((b) => b.addEventListener('click', async () => {
    closePopovers();
    sortMode = b.dataset.sort;
    try { localStorage.setItem('mosaic_sort', sortMode); } catch {}
    markSort();
    await resetAndLoadItems();
  }));
  markSort();

  // 휴지통
  const needsTrashSql = (err) => ['42P01', 'PGRST205'].includes(err?.code);
  const errorText = (err) => needsTrashSql(err)
    ? 'Supabase에서 trash.sql을 먼저 실행하세요.'
    : err.message || String(err);

  async function restoreRows(rows) {
    let conflicts = 0;
    for (const row of rows) {
      const folder_id = folders.some((f) => f.id === row.folder_id) ? row.folder_id : null;
      const { error } = await sb.from('items').insert({ ...row, folder_id });
      if (error && error.code !== '23505') throw error;
      if (error) {
        // 이미 복구된 항목은 휴지통에서만 정리, 다시 저장한 같은 이미지는 남겨 둠
        const same = must(await sb.from('items').select('id').eq('id', row.id));
        if (!same.length) { conflicts++; continue; }
      }
      must(await sb.from('trash').delete().eq('id', row.id));
    }
    allCache = null;
    if (conflicts) toast(`${conflicts}개는 같은 자료가 이미 있어 휴지통에 남겼습니다.`);
  }

  async function renderBin() {
    const list = $('trashList');
    $('trashInfo').textContent = '불러오는 중';
    list.innerHTML = '';
    let rows;
    try {
      rows = await readBin();
    } catch (err) {
      $('trashInfo').textContent = errorText(err);
      $('btnEmptyBin').disabled = true;
      $('btnRestoreAll').disabled = true;
      return;
    }
    $('trashInfo').textContent = rows.length ? `${rows.length}개` : '휴지통이 비어 있습니다.';
    $('btnEmptyBin').disabled = !rows.length;
    $('btnRestoreAll').disabled = !rows.length;
    for (const { data: row, deleted_at } of rows) {
      const line = document.createElement('div');
      line.className = 'trash-row';
      const thumb = document.createElement(row.path ? 'img' : 'span');
      thumb.className = 'trash-thumb';
      if (row.path) {
        thumb.loading = 'lazy';
        thumb.alt = '';
        getSignedUrl(row.thumb_path || row.path).then((url) => { thumb.src = url; });
      } else {
        thumb.textContent = 'LINK';
      }
      const text = document.createElement('span');
      text.className = 'trash-title';
      text.textContent = `${row.title || row.source_url || '제목 없음'} · ${new Date(deleted_at || Date.now()).toLocaleDateString('ko-KR')}`;
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'btn-secondary';
      back.textContent = '복구';
      back.onclick = () => binJob(async () => { await restoreRows([row]); });
      line.append(thumb, text, back);
      list.appendChild(line);
    }
  }

  let binBusy = false;
  async function binJob(job) {
    if (binBusy) return;
    binBusy = true;
    try {
      await job();
      await resetAndLoadItems();
    } catch (err) {
      console.error(err);
      toast(`실패: ${errorText(err)}`);
    } finally {
      await renderBin();
      binBusy = false;
    }
  }

  $('menuTrash').addEventListener('click', () => {
    closePopovers();
    $('trashModal').classList.remove('hidden');
    renderBin();
  });
  $('btnCloseTrash').addEventListener('click', () => $('trashModal').classList.add('hidden'));
  $('trashModal').addEventListener('click', (e) => { if (e.target === $('trashModal')) $('trashModal').classList.add('hidden'); });
  $('btnRestoreAll').addEventListener('click', () => binJob(async () => {
    await restoreRows((await readBin()).map((r) => r.data));
  }));
  $('btnEmptyBin').addEventListener('click', () => {
    if (!confirm('휴지통을 비울까요? 비운 자료는 복구할 수 없습니다.')) return;
    binJob(async () => {
      const rows = await readBin();
      const paths = [...new Set(rows.flatMap((r) => [r.data.path, r.data.thumb_path]).filter(Boolean))];
      for (const part of chunks(rows)) must(await sb.from('trash').delete().in('id', part.map((r) => r.id)));
      for (let i = undoStack.length - 1; i >= 0; i--) {
        if (undoStack[i].label === '삭제') undoStack.splice(i, 1);
      }
      if (paths.length && !(await removeUnusedFiles(paths))) {
        writeTrash([...readTrash(), { at: Date.now(), paths }]);
        toast('일부 파일은 나중에 다시 정리합니다.');
      }
      await purgeTrash(0);
      await showUsage();
    });
  });

  // 태그 추천
  let knownTags = new Map(); // 태그 → 사용 횟수

  async function loadTags() {
    const counts = new Map();
    for (let from = 0; ; from += 1000) {
      const data = must(await sb.from('items').select('tags').range(from, from + 999));
      data.forEach((r) => (r.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
      if (data.length < 1000) break;
    }
    knownTags = counts;
  }

  // 글자 몇 개가 다른지 (자모 기준)
  function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length];
  }

  const currentWord = () => $('detailTags').value.split(/[\s,]+/).pop().replace(/^#/, '');
  let picked = -1;

  function suggestTags() {
    const box = $('tagSuggest');
    box.innerHTML = '';
    picked = -1;
    const word = jamo(currentWord());
    if (!word) return;
    const entered = new Set(words($('detailTags').value).slice(0, -1));
    [...knownTags]
      .filter(([tag]) => !entered.has(tag) && tag !== currentWord())
      .map(([tag, count]) => {
        const j = jamo(tag);
        const rank = j.startsWith(word) ? 0 : j.includes(word) ? 1
          : word.length >= 4 && distance(word, j) <= (word.length >= 7 ? 2 : 1) ? 2 : 3; // 3 = 무관
        return { tag, count, rank };
      })
      .filter((s) => s.rank < 3)
      .sort((a, b) => a.rank - b.rank || b.count - a.count)
      .slice(0, 8)
      .forEach(({ tag, count, rank }) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tag-suggestion';
        b.textContent = `${rank === 2 ? '혹시 ' : ''}${tag} · ${count}`;
        b.onmousedown = (e) => e.preventDefault(); // 입력창 포커스 유지
        b.onclick = () => useTag(tag);
        onLongPress(b, () => openTagSheet(tag));
        box.appendChild(b);
      });
  }

  function useTag(tag) {
    const input = $('detailTags');
    const head = input.value.replace(/[^\s,]*$/, '');
    input.value = `${head}${tag} `;
    suggestTags();
    input.focus();
  }

  $('detailTags').addEventListener('input', suggestTags);
  $('detailTags').addEventListener('blur', () => { $('tagSuggest').innerHTML = ''; });
  $('detailTags').addEventListener('keydown', (e) => {
    const list = [...$('tagSuggest').querySelectorAll('.tag-suggestion')];
    if (e.isComposing || !list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      picked = (picked + (e.key === 'ArrowDown' ? 1 : list.length - (picked < 0 ? 0 : 1))) % list.length;
      list.forEach((b, i) => b.classList.toggle('active', i === picked));
    } else if (e.key === 'Enter' && picked >= 0) {
      e.preventDefault();
      list[picked].click();
    }
  });

  // 태그 이름 수정: 그 태그가 붙은 모든 자료에 반영
  let tagSave = Promise.resolve();
  let renaming = false;

  function renderTagChips() {
    const box = $('tagChips');
    box.innerHTML = '';
    (activeDetailItem?.tags || []).forEach((tag) => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip-word';
      chip.textContent = tag;
      onLongPress(chip, () => openTagSheet(tag));
      box.appendChild(chip);
    });
  }

  async function openTagSheet(tag) {
    await tagSave;
    // 입력하다 만 글자는 태그로 저장하지 않음
    $('detailTags').value = (activeDetailItem?.tags || []).join(' ');
    $('detailTags').blur();
    openSheet(`태그 '${tag}'`, [
      { label: '이름 수정', run: () => renameTag(tag) },
      { label: '태그 삭제 (자료는 남김)', danger: true, run: () => renameTag(tag, true) }
    ]);
  }

  async function renameTag(oldTag, remove = false) {
    if (renaming) return;
    renaming = true;
    try {
      await tagSave;
      // 입력하다 만 글자는 태그로 저장하지 않음
      $('detailTags').value = (activeDetailItem?.tags || []).join(' ');
      $('tagSuggest').innerHTML = '';
      let next = null;
      if (!remove) {
        const typed = words(prompt(`'${oldTag}' 태그를 무엇으로 바꿀까요?\n이 태그가 붙은 모든 자료에 반영됩니다.`, oldTag));
        if (!typed.length) return;
        if (typed.length > 1) return toast('태그는 띄어쓰기 없이 한 단어로 입력하세요.');
        next = typed[0].normalize('NFC');
        if (next === oldTag) return;
        if (knownTags.has(next) && !confirm(`'${next}' 태그가 이미 있습니다. 하나로 합칠까요?`)) return;
      }

      const rows = [];
      for (let from = 0; ; from += 1000) {
        const data = must(await sb.from('items').select('id,tags').contains('tags', [oldTag]).range(from, from + 999));
        rows.push(...data);
        if (data.length < 1000) break;
      }

      const done = [];
      const apply = (id, tags) => {
        if (activeDetailItem?.id === id) activeDetailItem.tags = tags;
        const loaded = items.find((i) => i.id === id);
        if (loaded) loaded.tags = tags;
      };
      try {
        for (const row of rows) {
          const tags = [...new Set(row.tags.map((t) => (t === oldTag ? next : t)).filter(Boolean))];
          must(await sb.from('items').update({ tags }).eq('id', row.id));
          done.push(row);
          apply(row.id, tags);
        }
      } finally {
        // 중간에 실패해도 바뀐 것까지는 취소할 수 있게 기록
        if (done.length) {
          pushUndo(remove ? '태그 삭제' : '태그 이름 변경', async () => {
            for (const row of done) {
              must(await sb.from('items').update({ tags: row.tags }).eq('id', row.id));
              apply(row.id, row.tags);
            }
          });
        }
        allCache = null;
        await loadTags();
        $('detailTags').value = (activeDetailItem?.tags || []).join(' ');
        renderTagChips();
      }
      if (searchQuery) await resetAndLoadItems();
      toast(`태그 ${done.length}개 자료에서 ${remove ? '삭제' : '수정'}됨`);
    } catch (err) {
      console.error(err);
      toast(`수정 실패: ${err.message || err}`);
    } finally {
      renaming = false;
    }
  }

  // 다운로드 · 일괄 삭제
  let manageBusy = false;
  const UNSORTED = '미분류';
  const folderName = (id) => folders.find((f) => f.id === id)?.name || UNSORTED;
  const chunks = (list, size = 100) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

  async function selection() {
    allCache = null;
    const current = activeFolderId;
    activeFolderId = null;
    let rows;
    try { rows = await fetchAll(); } finally { activeFolderId = current; allCache = null; }
    const [type, ...rest] = $('manageScope').value.split(':');
    const value = rest.join(':');
    if (type === 'folder') rows = rows.filter((r) => r.folder_id === value);
    if (type === 'unsorted') rows = rows.filter((r) => !r.folder_id);
    if (type === 'tag') rows = rows.filter((r) => (r.tags || []).includes(value));
    return { type, value, rows };
  }

  async function describeSelection() {
    const { rows } = await selection();
    const size = rows.reduce((sum, r) => sum + (r.bytes || 0), 0);
    $('manageInfo').textContent = `${rows.length}개 · 원본 약 ${(size / 1024 ** 2).toFixed(1)}MB`;
  }

  async function withManageLock(job) {
    if (manageBusy) return;
    manageBusy = true;
    ['manageScope', 'btnZip'].forEach((id) => { $(id).disabled = true; });
    try {
      await job();
    } catch (err) {
      console.error(err);
      $('manageInfo').textContent = `실패: ${err.message || err}`;
    } finally {
      manageBusy = false;
      ['manageScope', 'btnZip'].forEach((id) => { $(id).disabled = false; });
    }
  }

  $('menuManage').addEventListener('click', async () => {
    closePopovers();
    try {
      await loadTags().catch(() => { knownTags = new Map(); });
      const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
      $('manageScope').innerHTML = option('all', '전체') + option('unsorted', UNSORTED) +
        folders.map((f) => option(`folder:${f.id}`, `폴더: ${f.name}`)).join('') +
        [...knownTags.keys()].sort().map((t) => option(`tag:${t}`, `태그: ${t}`)).join('');
      if (activeFolderId) $('manageScope').value = `folder:${activeFolderId}`;
      $('manageModal').classList.remove('hidden');
      await describeSelection();
    } catch (err) {
      toast(`불러오기 실패: ${err.message || err}`);
    }
  });
  $('btnCloseManage').addEventListener('click', () => $('manageModal').classList.add('hidden'));
  $('manageScope').addEventListener('change', () => withManageLock(describeSelection));

  // ZIP (사진은 이미 압축돼 있어 그대로 담음)
  const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });

  async function makeZipWriter() {
    const parts = [];
    const central = [];
    let offset = 0;
    const header = (values) => {
      const view = new DataView(new ArrayBuffer(values.reduce((n, [size]) => n + size, 0)));
      let at = 0;
      for (const [size, value] of values) {
        if (size === 2) view.setUint16(at, value, true);
        else view.setUint32(at, value, true);
        at += size;
      }
      return new Uint8Array(view.buffer);
    };
    return {
      async add(name, blob) {
        let crc = 0xffffffff;
        for (const byte of new Uint8Array(await blob.arrayBuffer())) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
        crc = (crc ^ 0xffffffff) >>> 0;
        const bytes = new TextEncoder().encode(name);
        // 0x0800: 파일 이름은 UTF-8, 33: 1980-01-01
        const common = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 33], [4, crc], [4, blob.size], [4, blob.size], [2, bytes.length], [2, 0]];
        const local = header([[4, 0x04034b50], ...common]);
        parts.push(local, bytes, blob);
        central.push(header([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), bytes);
        offset += local.length + bytes.length + blob.size;
      },
      finish() {
        const size = central.reduce((n, p) => n + p.length, 0);
        const count = central.length / 2;
        const end = header([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0]]);
        return new Blob([...parts, ...central, end], { type: 'application/zip' });
      }
    };
  }

  const safeName = (text) => String(text || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+|[. ]+$/g, '').trim().slice(0, 60) || '이름없음';
  const csvCell = (value) => {
    const text = String(value ?? '');
    return `"${(/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`;
  };

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  $('btnZip').addEventListener('click', () => withManageLock(async () => {
    const { rows } = await selection();
    if (!rows.length) return ($('manageInfo').textContent = '받을 자료가 없습니다.');
    const zip = await makeZipWriter();
    const used = new Set();
    const lines = [['폴더', '제목', '태그', '원본 주소', '파일'].map(csvCell).join(',')];
    let failed = 0;
    for (const [i, row] of rows.entries()) {
      $('manageInfo').textContent = `받는 중 ${i + 1} / ${rows.length}`;
      const dir = safeName(folderName(row.folder_id));
      let file = '';
      if (row.path) {
        const { data, error } = await sb.storage.from(BUCKET).download(row.path);
        if (error || !data) {
          failed++;
          file = '(받기 실패)';
        } else {
          const ext = row.path.split('.').pop();
          const base = `${dir}/${safeName(row.title)}`;
          file = `${base}.${ext}`;
          for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base} (${n}).${ext}`;
          used.add(file.toLowerCase());
          await zip.add(file, data);
        }
      }
      lines.push([dir, row.title, (row.tags || []).join(' '), row.source_url, file].map(csvCell).join(','));
    }
    await zip.add('목록.csv', new Blob(['\ufeff' + lines.join('\r\n')]));
    saveBlob(zip.finish(), `mosaic_${new Date().toLocaleDateString('sv')}.zip`);
    $('manageInfo').textContent = failed
      ? `${failed}개를 받지 못했습니다. 목록.csv에서 확인하고, 삭제 전에 다시 받으세요.`
      : `${rows.length}개를 ZIP으로 만들었습니다. 파일이 열리는지 확인하세요.`;
  }));

  // 다중 선택
  function updateSelection() {
    document.querySelectorAll('#masonryGrid .card').forEach((card) => {
      card.classList.toggle('selected', selected.has(card.dataset.id));
    });
    $('appView').classList.toggle('selecting', selectMode);
    $('selectBar').classList.toggle('hidden', !selectMode);
    $('selectCount').textContent = `${selected.size}개 선택`;
    $('btnSelMove').disabled = !selected.size;
    $('btnSelDelete').disabled = !selected.size;
    $('btnSelTag').disabled = !selected.size;
  }

  function startSelection(id) {
    selectMode = true;
    selected.add(id);
    closePopovers();
    updateSelection();
  }

  function toggleSelected(id) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    updateSelection();
  }

  function endSelection() {
    selectMode = false;
    selected.clear();
    updateSelection();
  }

  // 화면에 아직 안 불러온 자료까지 포함해 현재 폴더·검색 결과 전체
  async function viewRows() {
    allCache = null;
    return (await fetchAll()).filter(matches);
  }

  let selBusy = false;
  async function selectionJob(job) {
    if (selBusy) return;
    selBusy = true;
    try {
      await job();
    } catch (err) {
      console.error(err);
      toast(`실패: ${errorText(err)}`);
    } finally {
      selBusy = false;
    }
  }

  $('btnSelCancel').addEventListener('click', endSelection);
  $('btnSelAll').addEventListener('click', () => selectionJob(async () => {
    const rows = await viewRows();
    if (!selectMode) return;
    rows.forEach((r) => selected.add(r.id));
    updateSelection();
  }));

  $('btnSelDelete').addEventListener('click', () => selectionJob(async () => {
    const rows = (await viewRows()).filter((r) => selected.has(r.id));
    const count = await removeItems(rows);
    endSelection();
    await resetAndLoadItems();
    if (count) toast(`${count}개를 휴지통으로 옮겼습니다.`);
  }));

  $('btnSelMove').addEventListener('click', () => {
    const choose = (folder_id) => () => selectionJob(async () => {
      const rows = (await viewRows()).filter((r) => selected.has(r.id) && (r.folder_id || null) !== folder_id);
      const done = [];
      try {
        for (const part of chunks(rows)) {
          must(await sb.from('items').update({ folder_id }).in('id', part.map((r) => r.id)));
          done.push(...part.map((r) => ({ id: r.id, folder_id: r.folder_id || null })));
        }
      } finally {
        if (done.length) {
          pushUndo('분류', async () => {
            for (const before of new Set(done.map((d) => d.folder_id))) {
              const ids = done.filter((d) => d.folder_id === before).map((d) => d.id);
              for (const part of chunks(ids)) must(await sb.from('items').update({ folder_id: before }).in('id', part));
            }
          });
        }
      }
      endSelection();
      await resetAndLoadItems();
      toast(`${done.length}개 분류됨`);
    });
    openSheet(`${selected.size}개를 분류할 폴더`, [
      { label: '미분류', run: choose(null) },
      ...folders.map((f) => ({ label: f.name, run: choose(f.id) }))
    ]);
  });

  // 선택한 자료의 태그 일괄 수정
  const bulkRemove = new Set();
  const closeBulkTag = () => $('bulkTagModal').classList.add('hidden');

  function suggestBulkTags() {
    const box = $('bulkSuggest');
    box.innerHTML = '';
    const word = jamo($('bulkInput').value.split(/[\s,]+/).pop().replace(/^#/, ''));
    if (!word) return;
    const entered = new Set(words($('bulkInput').value));
    [...knownTags]
      .filter(([tag]) => !entered.has(tag) && jamo(tag).includes(word))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .forEach(([tag]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tag-suggestion';
        b.textContent = tag;
        b.onclick = () => {
          const input = $('bulkInput');
          input.value = `${input.value.replace(/[^\s,]*$/, '')}${tag} `;
          box.innerHTML = '';
          input.focus();
        };
        box.appendChild(b);
      });
  }
  $('bulkInput').addEventListener('input', suggestBulkTags);

  $('btnSelTag').addEventListener('click', () => selectionJob(async () => {
    await loadTags();
    const rows = (await viewRows()).filter((r) => selected.has(r.id));
    const counts = new Map();
    rows.forEach((r) => (r.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
    bulkRemove.clear();
    $('bulkTitle').textContent = `${rows.length}개 태그 수정`;
    $('bulkInput').value = '';
    $('bulkSuggest').innerHTML = '';
    const box = $('bulkTags');
    box.innerHTML = counts.size ? '' : '<p class="muted">붙어 있는 태그가 없습니다.</p>';
    [...counts].sort((a, b) => b[1] - a[1]).forEach(([tag, count]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tag-suggestion';
      b.textContent = `${tag} · ${count}`;
      b.setAttribute('aria-pressed', 'false');
      b.onclick = () => {
        const on = !bulkRemove.delete(tag);
        if (on) bulkRemove.add(tag);
        b.classList.toggle('removing', on);
        b.setAttribute('aria-pressed', String(on));
      };
      box.appendChild(b);
    });
    $('bulkTagModal').classList.remove('hidden');
  }));

  $('btnBulkCancel').addEventListener('click', closeBulkTag);
  $('bulkTagModal').addEventListener('click', (e) => { if (e.target === $('bulkTagModal')) closeBulkTag(); });
  $('bulkInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) $('btnBulkApply').click();
  });

  $('btnBulkApply').addEventListener('click', () => selectionJob(async () => {
    const existing = new Map([...knownTags.keys()].map((t) => [t.toLowerCase(), t]));
    const add = words($('bulkInput').value).map((t) => existing.get(t.toLowerCase()) || t.normalize('NFC'));
    if (!add.length && !bulkRemove.size) return closeBulkTag();
    const rows = (await viewRows()).filter((r) => selected.has(r.id));
    const done = [];
    try {
      for (const row of rows) {
        const before = row.tags || [];
        // 새로 입력한 태그는 빼기로 표시했더라도 붙임
        const tags = [...new Set([...before.filter((t) => !bulkRemove.has(t)), ...add])];
        if (JSON.stringify(tags) === JSON.stringify(before)) continue;
        must(await sb.from('items').update({ tags }).eq('id', row.id));
        done.push({ id: row.id, tags: before });
      }
    } finally {
      // 중간에 실패해도 바뀐 것까지는 취소할 수 있게 기록
      if (done.length) {
        pushUndo('태그 일괄 수정', async () => {
          for (const row of done) must(await sb.from('items').update({ tags: row.tags }).eq('id', row.id));
        });
      }
    }
    closeBulkTag();
    endSelection();
    await resetAndLoadItems();
    toast(`${done.length}개 태그 수정됨 · Ctrl+Z로 취소`);
  }));

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('bulkTagModal').classList.contains('hidden')) return closeBulkTag();
    if (!$('actionSheet').classList.contains('hidden')) return closeSheet();
    if (selectMode) endSelection();
  });

  // Search
  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = e.target.value.trim();
      if (searchQuery) untaggedFilter = false;
      resetAndLoadItems();
    }, 220);
  });

  // Items pagination
  async function resetAndLoadItems() {
    loadSeq++; // 이전 검색의 늦은 응답은 버림
    isLoading = false;
    items = [];
    offset = 0;
    hasMore = true;
    $('masonryGrid').innerHTML = '';
    endSelection();
    await loadMoreItems();
  }

  async function loadMoreItems() {
    if (isLoading || !hasMore) return;
    isLoading = true;
    const seq = loadSeq;
    let data;
    try {
      if (searchQuery || untaggedFilter || selectedTagFilters.size > 0 || sortMode !== 'newest') {
        let rows = (await fetchAll()).filter(matches);
        if (SORTERS[sortMode]) rows = [...rows].sort(SORTERS[sortMode]);
        data = rows.slice(offset, offset + PAGE_SIZE);
      } else {
        let q = sb.from('items')
          .select('*')
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (activeFolderId === '__unsorted__') q = q.is('folder_id', null); else if (activeFolderId) q = q.eq('folder_id', activeFolderId);
        data = must(await q);
      }
    } catch (err) {
      console.warn(err);
    }
    if (seq !== loadSeq) return;
    isLoading = false;
    if (!data) return;

    if (data.length < PAGE_SIZE) hasMore = false;
    offset += data.length;
    items.push(...data);
    for (const item of data) {
      const card = await appendCard(item);
      if (seq !== loadSeq) return card.remove();
    }
    $('emptyState').classList.toggle('hidden', $('masonryGrid').children.length > 0);
  }

  function setupInfiniteScroll() {
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) loadMoreItems();
    }, { rootMargin: '320px' });
    io.observe($('sentinel'));
  }

  async function getSignedUrl(path) {
    if (!path) return '';
    if (signedCache.has(path)) return signedCache.get(path);
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (data?.signedUrl) {
      signedCache.set(path, data.signedUrl);
      return data.signedUrl;
    }
    return '';
  }

  function parseLinkMeta(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.replace(/^www\./, '');
      const cleanPath = u.pathname.replace(/\/$/, '');
      let badge = 'LINK';
      if (host.includes('instagram.com')) {
        badge = cleanPath.includes('/reel/') ? 'IG · REEL' : 'IG · POST';
      }
      return { host, badge, label: `${host}${cleanPath}` };
    } catch {
      return { host: 'link', badge: 'LINK', label: rawUrl };
    }
  }

  async function appendCard(item, prepend = false) {
    const grid = $('masonryGrid');
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.id = item.id;

    if (item.kind === 'image') {
      const img = document.createElement('img');
      if (item.width && item.height) img.style.aspectRatio = `${item.width} / ${item.height}`;
      img.loading = 'lazy';
      img.draggable = false;
      img.alt = item.title || '';
      img.src = item._localUrl || await getSignedUrl(item.thumb_path || item.path);
      card.appendChild(img);
    } else {
      const meta = parseLinkMeta(item.source_url || item.title || '');
      const wrap = document.createElement('div');
      wrap.className = 'card-link';
      wrap.innerHTML = `
        <div class="card-link-top">
          <span class="card-link-badge">${escapeHtml(meta.badge)}</span>
          <span class="card-link-arrow">↗</span>
        </div>
        <div class="card-link-title">${escapeHtml(item.title || meta.label)}</div>
        <div class="card-link-domain">${escapeHtml(meta.host)}</div>
      `;
      card.appendChild(wrap);
    }

    if (!item._temp) card.appendChild(createOverlay(item));

    card.onclick = () => {
      if (item._temp) return;
      if (selectMode) toggleSelected(item.id);
      else openDetail(item);
    };
    if (!item._temp) onLongPress(card, () => startSelection(item.id));
    card.classList.toggle('selected', selected.has(item.id));
    // 복구와 실시간 알림이 겹쳐도 같은 카드는 하나만
    grid.querySelector(`.card[data-id="${item.id}"]`)?.remove();
    if (prepend) grid.prepend(card);
    else grid.appendChild(card);
    return card;
  }

  // 카드 위 버튼: 좌측 상단 이동, 우측 상단 삭제
  function createOverlay(item) {
    const chip = (label, action) => {
      const b = document.createElement('button');
      b.className = 'overlay-chip';
      b.type = 'button';
      b.textContent = label;
      b.onclick = (e) => { e.stopPropagation(); action(item); };
      return b;
    };
    const ov = document.createElement('div');
    ov.className = 'card-overlay';
    const top = document.createElement('div');
    top.className = 'card-overlay-top';
    const delBtn = chip('삭제', deleteItem);
    delBtn.classList.add('delete');
    top.append(chip('분류', quickMoveItem), delBtn);
    ov.appendChild(top);
    if (item.kind === 'image') {
      const bot = document.createElement('div');
      bot.className = 'card-overlay-bot';
      const title = document.createElement('span');
      title.className = 'overlay-title';
      title.textContent = item.title || '';
      bot.appendChild(title);
      ov.appendChild(bot);
    }
    return ov;
  }

  // 휴지통에 먼저 기록한 뒤 보관함에서 제거
  async function removeItems(targets) {
    const rows = targets.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith('_'))));
    const done = [];
    try {
      for (const part of chunks(rows)) {
        const ids = part.map((r) => r.id);
        must(await sb.from('trash').upsert(part.map((r) => ({ id: r.id, data: r, deleted_at: new Date().toISOString() }))));
        const { error } = await sb.from('items').delete().in('id', ids);
        if (error) {
          await sb.from('trash').delete().in('id', ids);
          throw error;
        }
        done.push(...part);
      }
    } finally {
      if (done.length) {
        pushUndo('삭제', () => restoreRows(done));
        const gone = new Set(done.map((r) => r.id));
        document.querySelectorAll('#masonryGrid .card').forEach((card) => {
          if (gone.has(card.dataset.id)) card.remove();
        });
        items = items.filter((i) => !gone.has(i.id));
        offset = items.length;
        $('emptyState').classList.toggle('hidden', $('masonryGrid').children.length > 0);
      }
    }
    return done.length;
  }

  async function deleteItem(target) {
    try {
      await removeItems([target]);
    } catch (err) {
      return toast(`삭제 실패: ${errorText(err)}`);
    }
    $('detailModal').classList.add('hidden');
    toast('휴지통으로 옮겼습니다 · Ctrl+Z로 취소');
  }

  // 항목의 값 하나를 바꾸고 취소할 수 있게 기록
  async function changeItem(item, field, value, label) {
    const id = item.id;
    const previous = item[field] ?? (field === 'tags' ? [] : null);
    if (JSON.stringify(previous) === JSON.stringify(value)) return false;
    const { error } = await sb.from('items').update({ [field]: value }).eq('id', id);
    if (error) {
      toast(field === 'tags' && /tags/.test(error.message)
        ? '태그를 쓰려면 Supabase에서 tags.sql을 먼저 실행하세요.'
        : `저장 실패: ${error.message}`);
      return false;
    }
    item[field] = value;
    pushUndo(label, async () => {
      must(await sb.from('items').update({ [field]: previous }).eq('id', id));
      item[field] = previous;
    });
    return true;
  }

  function quickMoveItem(item) {
    if (!folders.length) return toast('먼저 폴더를 만들어 주세요.');
    const choose = (folder_id) => async () => {
      if (!(await changeItem(item, 'folder_id', folder_id, '분류'))) return;
      if (activeFolderId && folder_id !== activeFolderId) {
        document.querySelector(`.card[data-id="${item.id}"]`)?.remove();
      }
      toast('분류됨');
    };
    openSheet('분류할 폴더', [
      { label: '미분류', run: choose(null) },
      ...folders.map((f) => ({ label: f.name, run: choose(f.id) }))
    ]);
  }

  // Upload
  async function sha256(file) {
    const buf = await file.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function getImageDimensions(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight, url });
      img.onerror = () => resolve({ w: 0, h: 0, url });
      img.src = url;
    });
  }

  async function makeThumbBlob(file, maxW = 720) {
    return new Promise((resolve) => {
      const img = new Image();
      const obj = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, maxW / img.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(obj);
        canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(obj); resolve(null); };
      img.src = obj;
    });
  }

  async function handleFiles(fileList) {
    const files = [...fileList].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    $('emptyState').classList.add('hidden');
    for (const file of files) uploadSingleFile(file);
  }

  async function uploadSingleFile(file, existingCard = null, sourceUrl = null, customTitle = null) {
    const { w, h, url } = await getImageDimensions(file);
    let card = existingCard;
    if (!card) {
      card = await appendCard({ id: `tmp-${Math.random()}`, kind: 'image', width: w, height: h, _localUrl: url, _temp: true }, true);
    }
    const status = document.createElement('span');
    status.className = 'card-status';
    status.textContent = '저장 중';
    card.appendChild(status);

    try {
      const hash = await sha256(file);
      const { data: dup } = await sb.from('items').select('id').eq('user_id', user.id).eq('hash', hash).maybeSingle();
      if (dup) {
        status.textContent = '중복 생략';
        toast('이미 보관된 이미지입니다.');
        setTimeout(() => card.remove(), 900);
        return;
      }

      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const origPath = `${user.id}/${hash}.${ext}`;
      const thumbPath = `${user.id}/thumb_${hash}.webp`;

      const { error: upErr } = await sb.storage.from(BUCKET).upload(origPath, file, { upsert: true });
      if (upErr) throw upErr;

      const thumbBlob = await makeThumbBlob(file);
      let savedThumb = origPath;
      if (thumbBlob) {
        const { error: tErr } = await sb.storage.from(BUCKET).upload(thumbPath, thumbBlob, { contentType: 'image/webp', upsert: true });
        if (!tErr) savedThumb = thumbPath;
      }

      const { data: inserted, error: dbErr } = await sb.from('items').insert({
        user_id: user.id,
        folder_id: activeFolderId,
        kind: 'image',
        title: customTitle || file.name.replace(/\.[^.]+$/, ''),
        source_url: sourceUrl,
        path: origPath,
        thumb_path: savedThumb,
        hash: hash,
        width: w || null,
        height: h || null,
        bytes: file.size
      }).select().single();
      if (dbErr) throw dbErr;

      card.remove();
      allCache = null;
      items.unshift(inserted);
      await appendCard(inserted, true);
      toast('저장됨');
    } catch (err) {
      console.error(err);
      toast(`저장 실패: ${err.message || err}`);
      status.textContent = '재시도';
      status.classList.add('retry');
      status.onclick = (e) => {
        e.stopPropagation();
        status.remove();
        uploadSingleFile(file, card, sourceUrl, customTitle);
      };
    }
  }

  $('fileInput').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
    $('urlModal').classList.add('hidden');
  });

  // Drag & Drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!user || !e.dataTransfer?.types?.includes('Files')) return;
    dragDepth++;
    $('dropOverlay').classList.remove('hidden');
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('dropOverlay').classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dropOverlay').classList.add('hidden');
    if (user && e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
  });
  window.addEventListener('dragover', (e) => e.preventDefault());

  // URL Modal
  function openUrlModal(prefill = '') {
    closePopovers();
    pendingUrl = prefill;
    $('modalUrlInput').value = prefill;
    $('modalUrlTitle').value = '';
    $('urlStatusBox').classList.add('hidden');
    $('btnSaveUrlAsLink').classList.add('hidden');
    $('btnFallbackFile').classList.add('hidden');
    $('urlModal').classList.remove('hidden');
    $('modalUrlInput').focus();
  }
  $('popOpenUrl').addEventListener('click', () => openUrlModal());
  $('emptyUrlBtn').addEventListener('click', () => openUrlModal());
  $('mUrlBtn').addEventListener('click', () => openUrlModal());
  $('btnCloseUrlModal').addEventListener('click', () => $('urlModal').classList.add('hidden'));

  $('btnSubmitUrl').addEventListener('click', async () => {
    const u = $('modalUrlInput').value.trim();
    const title = $('modalUrlTitle').value.trim() || null;
    if (!/^https?:\/\//i.test(u)) return;
    pendingUrl = u;
    try {
      const res = await fetch(u, { mode: 'cors' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.startsWith('image/')) throw new Error('not_image');
      const blob = await res.blob();
      const file = new File([blob], 'web-image.' + (ct.split('/')[1] || 'jpg'), { type: ct });
      $('urlModal').classList.add('hidden');
      uploadSingleFile(file, null, u, title);
    } catch {
      $('urlStatusBox').textContent = '사이트 보안 정책(CORS) 또는 웹페이지 주소라 이미지를 직접 가져올 수 없습니다. 링크 카드로 보관하거나 이미지를 직접 업로드하세요.';
      $('urlStatusBox').classList.remove('hidden');
      $('btnSaveUrlAsLink').classList.remove('hidden');
      $('btnFallbackFile').classList.remove('hidden');
    }
  });

  $('btnSaveUrlAsLink').addEventListener('click', async () => {
    if (!pendingUrl) return;
    const title = $('modalUrlTitle').value.trim() || null;
    const { data, error } = await sb.from('items').insert({
      user_id: user.id,
      folder_id: activeFolderId,
      kind: 'link',
      title: title || pendingUrl,
      hash: await sha256(new Blob([pendingUrl])),
      source_url: pendingUrl
    }).select().single();
    if (error) toast(`저장 실패: ${error.message}`);
    if (!error && data) {
      allCache = null;
      items.unshift(data);
      await appendCard(data, true);
      $('emptyState').classList.add('hidden');
      toast('링크 카드로 보관됨');
    }
    $('urlModal').classList.add('hidden');
  });

  // Detail Modal
  async function openDetail(item) {
    activeDetailItem = item;
    const media = $('detailMedia');
    media.innerHTML = '';
    if (item.kind === 'image') {
      const img = document.createElement('img');
      img.src = await getSignedUrl(item.path);
      media.appendChild(img);
    } else {
      const meta = parseLinkMeta(item.source_url || '');
      media.innerHTML = `<div class="card-link" style="width:100%;max-width:340px;border-radius:14px;">
        <div class="card-link-top"><span class="card-link-badge">${escapeHtml(meta.badge)}</span><span>↗</span></div>
        <div class="card-link-title">${escapeHtml(item.title || meta.label)}</div>
        <div class="card-link-domain">${escapeHtml(meta.host)}</div>
      </div>`;
    }
    $('detailSourceUrl').value = item.source_url || '';
    $('detailTags').value = (item.tags || []).join(' ');
    $('tagSuggest').innerHTML = '';
    renderDetailFolderChips();
    renderDetailTagChips();
    loadTags().then(() => { if (activeDetailItem) renderDetailTagChips(); }).catch(() => {});
    const openA = $('detailOpenLink');
    if (item.source_url) { openA.href = item.source_url; openA.classList.remove('hidden'); }
    else openA.classList.add('hidden');
    $('detailMeta').textContent = item.width && item.height ? `${item.width} × ${item.height} px` : item.kind.toUpperCase();
    $('detailModal').classList.remove('hidden');
  }

  function renderDetailFolderChips() {
    const box = $('detailFolderChips');
    if (!box || !activeDetailItem) return;
    box.innerHTML = '';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'pill-chip add-chip';
    addBtn.textContent = '+폴더';
    addBtn.onclick = async () => {
      const name = prompt('새 폴더 이름');
      if (!name?.trim()) return;
      const { data, error } = await sb.from('folders').insert({ user_id: user.id, name: name.trim() }).select().single();
      if (error) return toast(`저장 실패: ${error.message}`);
      if (data) {
        folders.push(data);
        renderFolderTabs();
        if (await changeItem(activeDetailItem, 'folder_id', data.id, '분류')) {
          renderDetailFolderChips();
          toast('폴더 생성 및 분류됨');
        }
      }
    };
    box.appendChild(addBtn);

    const unsBtn = document.createElement('button');
    unsBtn.type = 'button';
    unsBtn.className = 'pill-chip' + (!activeDetailItem.folder_id ? ' active' : '');
    unsBtn.textContent = '미분류';
    unsBtn.onclick = async () => {
      if (!(await changeItem(activeDetailItem, 'folder_id', null, '분류'))) return;
      renderDetailFolderChips();
      if (activeFolderId && activeFolderId !== '__unsorted__') {
        document.querySelector(`.card[data-id="${activeDetailItem.id}"]`)?.remove();
      }
      toast('미분류로 이동됨');
    };
    box.appendChild(unsBtn);

    folders.forEach((f) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill-chip' + (activeDetailItem.folder_id === f.id ? ' active' : '');
      b.textContent = f.name;
      b.onclick = async () => {
        if (!(await changeItem(activeDetailItem, 'folder_id', f.id, '분류'))) return;
        renderDetailFolderChips();
        if (activeFolderId && activeFolderId !== f.id) {
          document.querySelector(`.card[data-id="${activeDetailItem.id}"]`)?.remove();
        }
        toast('분류됨');
      };
      box.appendChild(b);
    });
  }

  function renderDetailTagChips() {
    const box = $('tagChips');
    if (!box || !activeDetailItem) return;
    box.innerHTML = '';
    const current = new Set(Array.isArray(activeDetailItem.tags) ? activeDetailItem.tags.filter(Boolean) : []);
    const allSet = new Set(current);
    if (typeof knownTags !== 'undefined' && knownTags instanceof Map) {
      knownTags.forEach((_, t) => { if (t) allSet.add(t); });
    }
    const sorted = [...allSet].sort((a, b) => a.localeCompare(b, 'ko'));

    const unsBtn = document.createElement('button');
    unsBtn.type = 'button';
    unsBtn.className = 'pill-chip unassigned' + (current.size === 0 ? ' active' : '');
    unsBtn.textContent = '미지정';
    unsBtn.onclick = async () => {
      if (await changeItem(activeDetailItem, 'tags', [], '태그 변경')) {
        $('detailTags').value = '';
        renderDetailTagChips();
        toast('태그 해제됨');
      }
    };
    box.appendChild(unsBtn);

    sorted.forEach((tag) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill-chip' + (current.has(tag) ? ' active' : '');
      b.textContent = tag;
      b.onclick = async () => {
        const next = new Set(current);
        if (next.has(tag)) next.delete(tag);
        else next.add(tag);
        const arr = [...next];
        if (await changeItem(activeDetailItem, 'tags', arr, '태그 변경')) {
          $('detailTags').value = arr.join(' ');
          renderDetailTagChips();
          toast('태그 저장됨');
        }
      };
      box.appendChild(b);
    });
  }

  $('detailSourceUrl').addEventListener('change', async () => {
    if (!activeDetailItem) return;
    const source_url = $('detailSourceUrl').value.trim() || null;
    if (!(await changeItem(activeDetailItem, 'source_url', source_url, '링크 변경'))) return;
    const openA = $('detailOpenLink');
    if (source_url) { openA.href = source_url; openA.classList.remove('hidden'); }
    else openA.classList.add('hidden');
    toast('링크 저장됨');
  });

  $('detailTags').addEventListener('change', () => { tagSave = saveTags(); });
  async function saveTags() {
    if (!activeDetailItem) return;
    // 대소문자만 다른 태그는 기존 표기를 사용
    const existing = new Map([...knownTags.keys()].map((t) => [t.toLowerCase(), t]));
    const typed = words($('detailTags').value).map((t) => existing.get(t.toLowerCase()) || t.normalize('NFC'));
    const tags = [...new Set(typed)];
    $('detailTags').value = tags.join(' ');
    if (await changeItem(activeDetailItem, 'tags', tags, '태그 변경')) {
      toast('태그 저장됨');
      renderDetailTagChips();
      loadTags().catch(() => {});
    }
  }



  function closeDetail() {
    document.activeElement?.blur(); // 입력 중인 값 저장
    $('detailModal').classList.add('hidden');
  }
  $('btnCloseDetail').addEventListener('click', closeDetail);

  const KEEP_OPEN = 'input, select, textarea, button, a, img, label, .tag-chip-word, .card-link, #tagSuggest';
  let pressedBlank = false;
  $('detailModal').addEventListener('pointerdown', (e) => { pressedBlank = !e.target.closest(KEEP_OPEN); });
  $('detailModal').addEventListener('click', (e) => {
    if (pressedBlank && !e.target.closest(KEEP_OPEN)) closeDetail();
    pressedBlank = false;
  });

  function subscribeRealtime() {
    sb.channel('mosaic-sync')
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'items' }, (p) => {
        document.querySelector(`.card[data-id="${p.old.id}"]`)?.remove();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'items' }, (p) => {
        if (!document.querySelector(`.card[data-id="${p.new.id}"]`)) {
          allCache = null;
          if ((!activeFolderId || p.new.folder_id === activeFolderId) && matches(p.new)) appendCard(p.new, true);
        }
      })
      .subscribe();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  boot();
})();
