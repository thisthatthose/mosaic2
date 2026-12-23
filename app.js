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
  let items = [];
  let offset = 0;
  let hasMore = true;
  let isLoading = false;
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
    purgeTrash().catch((err) => console.warn(err));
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

  // Popovers
  function closePopovers() {
    $('addPopover').classList.add('hidden');
    $('morePopover').classList.add('hidden');
  }
  $('btnAddMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = $('addPopover').classList.contains('hidden');
    closePopovers();
    if (open) $('addPopover').classList.remove('hidden');
  });
  $('btnMoreMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = $('morePopover').classList.contains('hidden');
    closePopovers();
    if (open) $('morePopover').classList.remove('hidden');
  });
  document.addEventListener('click', closePopovers);

  // 취소하기 (Ctrl+Z)
  const undoStack = [];
  let undoing = false;

  function pushUndo(label, run) {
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

  async function purgeTrash() {
    const due = readTrash().filter((t) => Date.now() - t.at > TRASH_TTL);
    for (const entry of due) {
      let failed = false;
      for (const path of entry.paths) {
        // 다시 저장했거나 복구한 항목이 쓰는 파일은 지우지 않음
        const results = await Promise.all(['path', 'thumb_path'].map((column) =>
          sb.from('items').select('id').eq(column, path).limit(1)));
        if (results.some((r) => r.error)) { failed = true; continue; }
        if (results.some((r) => r.data.length)) continue;
        const { error } = await sb.storage.from(BUCKET).remove([path]);
        if (error) failed = true;
      }
      if (!failed) writeTrash(readTrash().filter((t) => t.at !== entry.at));
    }
  }

  // Folders
  async function loadFolders() {
    const { data } = await sb.from('folders').select('*').order('created_at', { ascending: true });
    folders = data || [];
    renderFolderTabs();
  }

  function renderFolderTabs() {
    const nav = $('folderTabs');
    nav.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.className = 'folder-pill' + (activeFolderId === null ? ' active' : '');
    allBtn.textContent = '전체';
    allBtn.onclick = () => selectFolder(null);
    nav.appendChild(allBtn);

    folders.forEach((f) => {
      const b = document.createElement('button');
      b.className = 'folder-pill' + (activeFolderId === f.id ? ' active' : '');
      b.textContent = f.name;
      b.onclick = () => selectFolder(f.id);
      nav.appendChild(b);
    });

    const cur = folders.find((f) => f.id === activeFolderId);
    $('mFolderBtn').textContent = (cur ? cur.name : '전체') + ' ▾';
  }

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

  $('btnNewFolder').addEventListener('click', async () => {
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

  $('menuRenameFolder').addEventListener('click', async () => {
    closePopovers();
    if (!activeFolderId) return toast('전체 탭은 이름을 바꿀 수 없습니다.');
    const cur = folders.find((f) => f.id === activeFolderId);
    const name = prompt('새 폴더 이름', cur?.name || '');
    if (!name?.trim()) return;
    const id = activeFolderId;
    const oldName = cur.name;
    const { error } = await sb.from('folders').update({ name: name.trim() }).eq('id', id);
    if (!error) {
      pushUndo('폴더 이름 변경', async () => {
        must(await sb.from('folders').update({ name: oldName }).eq('id', id));
        const f = folders.find((x) => x.id === id);
        if (f) f.name = oldName;
      });
      cur.name = name.trim();
      renderFolderTabs();
      toast('폴더 이름 변경됨');
    }
  });

  $('menuDeleteFolder').addEventListener('click', async () => {
    closePopovers();
    if (!activeFolderId) return toast('전체 탭은 삭제할 수 없습니다.');
    if (!confirm('이 폴더를 삭제할까요? 안의 자료는 전체 보관함에 남습니다.')) return;
    const id = activeFolderId;
    const folder = folders.find((f) => f.id === id);
    const members = await sb.from('items').select('id').eq('folder_id', id);
    if (members.error) return toast(`삭제 실패: ${members.error.message}`);
    const { error } = await sb.from('folders').delete().eq('id', id);
    if (!error) {
      pushUndo('폴더 삭제', async () => {
        must(await sb.from('folders').upsert(folder));
        const ids = members.data.map((m) => m.id);
        for (let i = 0; i < ids.length; i += 100) {
          must(await sb.from('items').update({ folder_id: id }).in('id', ids.slice(i, i + 100)));
        }
        if (!folders.some((f) => f.id === id)) folders.push(folder);
        folders.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      });
      folders = folders.filter((f) => f.id !== activeFolderId);
      await selectFolder(null);
      toast('폴더 삭제됨');
    }
  });

  // Search
  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = e.target.value.trim();
      resetAndLoadItems();
    }, 220);
  });

  // Items pagination
  async function resetAndLoadItems() {
    items = [];
    offset = 0;
    hasMore = true;
    $('masonryGrid').innerHTML = '';
    await loadMoreItems();
  }

  async function loadMoreItems() {
    if (isLoading || !hasMore) return;
    isLoading = true;
    let q = sb.from('items')
      .select('*')
      .order('created_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);
    if (activeFolderId) q = q.eq('folder_id', activeFolderId);
    if (searchQuery) q = q.ilike('title', `%${searchQuery}%`);

    const { data, error } = await q;
    isLoading = false;
    if (error || !data) return;

    if (data.length < PAGE_SIZE) hasMore = false;
    offset += data.length;
    items.push(...data);
    for (const item of data) {
      await appendCard(item);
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

    card.onclick = () => { if (!item._temp) openDetail(item); };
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

  async function deleteItem(target) {
    const row = Object.fromEntries(Object.entries(target).filter(([k]) => !k.startsWith('_')));
    const { error } = await sb.from('items').delete().eq('id', row.id);
    if (error) return toast(`삭제 실패: ${error.message}`);

    const paths = [...new Set([row.path, row.thumb_path].filter(Boolean))];
    const at = Date.now() + Math.random();
    if (paths.length) writeTrash([...readTrash(), { at, paths }]);
    pushUndo('삭제', async () => {
      const folder_id = folders.some((f) => f.id === row.folder_id) ? row.folder_id : null;
      must(await sb.from('items').insert({ ...row, folder_id }));
      writeTrash(readTrash().filter((t) => t.at !== at));
    });

    document.querySelector(`.card[data-id="${row.id}"]`)?.remove();
    items = items.filter((i) => i.id !== row.id);
    offset = Math.max(0, offset - 1);
    $('emptyState').classList.toggle('hidden', $('masonryGrid').children.length > 0);
    $('detailModal').classList.add('hidden');
    toast('삭제됨 · Ctrl+Z로 취소');
  }

  // 항목의 값 하나를 바꾸고 취소할 수 있게 기록
  async function changeItem(item, field, value, label) {
    const id = item.id;
    const previous = item[field] ?? null;
    if (previous === value) return false;
    const { error } = await sb.from('items').update({ [field]: value }).eq('id', id);
    if (error) { toast(`저장 실패: ${error.message}`); return false; }
    item[field] = value;
    pushUndo(label, async () => {
      must(await sb.from('items').update({ [field]: previous }).eq('id', id));
      item[field] = previous;
    });
    return true;
  }

  async function quickMoveItem(item) {
    if (!folders.length) return toast('먼저 폴더를 만들어 주세요.');
    const list = folders.map((f, i) => `${i + 1}. ${f.name}`).join('\n');
    const pick = prompt(`분류할 폴더 번호 입력 (0 = 전체/미분류)\n${list}`);
    if (pick === null) return;
    const idx = Number(pick.trim());
    const folder_id = idx === 0 ? null : folders[idx - 1]?.id;
    if (idx !== 0 && !folder_id) return;
    if (await changeItem(item, 'folder_id', folder_id, '분류')) {
      if (activeFolderId && folder_id !== activeFolderId) {
        document.querySelector(`.card[data-id="${item.id}"]`)?.remove();
      }
      toast('분류됨');
    }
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
    $('detailTitle').value = item.title || '';
    $('detailSourceUrl').value = item.source_url || '';
    const sel = $('detailFolder');
    sel.innerHTML = `<option value="">전체 / 미분류</option>` +
      folders.map((f) => `<option value="${f.id}" ${item.folder_id === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('');
    const openA = $('detailOpenLink');
    if (item.source_url) { openA.href = item.source_url; openA.classList.remove('hidden'); }
    else openA.classList.add('hidden');
    $('detailMeta').textContent = item.width && item.height ? `${item.width} × ${item.height} px` : item.kind.toUpperCase();
    $('detailModal').classList.remove('hidden');
  }

  $('detailTitle').addEventListener('change', async () => {
    if (!activeDetailItem) return;
    const title = $('detailTitle').value.trim() || null;
    // 제목 열은 비울 수 없으므로 빈 문자열로 저장
    if (await changeItem(activeDetailItem, 'title', title || '', '제목 변경')) toast('제목 저장됨');
  });

  $('detailSourceUrl').addEventListener('change', async () => {
    if (!activeDetailItem) return;
    const source_url = $('detailSourceUrl').value.trim() || null;
    if (!(await changeItem(activeDetailItem, 'source_url', source_url, '링크 변경'))) return;
    const openA = $('detailOpenLink');
    if (source_url) { openA.href = source_url; openA.classList.remove('hidden'); }
    else openA.classList.add('hidden');
    toast('링크 저장됨');
  });

  $('detailFolder').addEventListener('change', async () => {
    if (!activeDetailItem) return;
    const folder_id = $('detailFolder').value || null;
    if (!(await changeItem(activeDetailItem, 'folder_id', folder_id, '분류'))) return;
    if (activeFolderId && folder_id !== activeFolderId) {
      document.querySelector(`.card[data-id="${activeDetailItem.id}"]`)?.remove();
    }
    toast('분류됨');
  });

  $('btnDeleteItem').addEventListener('click', () => {
    if (activeDetailItem && confirm('삭제할까요?')) deleteItem(activeDetailItem);
  });

  $('btnCloseDetail').addEventListener('click', () => $('detailModal').classList.add('hidden'));

  function subscribeRealtime() {
    sb.channel('mosaic-sync')
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'items' }, (p) => {
        document.querySelector(`.card[data-id="${p.old.id}"]`)?.remove();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'items' }, (p) => {
        if (!document.querySelector(`.card[data-id="${p.new.id}"]`)) {
          if (!activeFolderId || p.new.folder_id === activeFolderId) appendCard(p.new, true);
        }
      })
      .subscribe();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  boot();
})();
