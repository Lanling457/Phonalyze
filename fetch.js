(() => {
  const $ = id => document.getElementById(id);
  const storeKey = 'phonalyze-fetch-tools';
  const native = window.phonalyzeDesktop;

  function loadPaths() {
    try {
      const parsed = JSON.parse(localStorage.getItem(storeKey) || '{}');
      return { ytdlp: String(parsed.ytdlp || ''), ffmpeg: String(parsed.ffmpeg || '') };
    } catch {
      return { ytdlp: '', ffmpeg: '' };
    }
  }
  function savePaths(paths) {
    try { localStorage.setItem(storeKey, JSON.stringify(paths)); } catch { /* optional */ }
  }
  function guessSongQuery(name) {
    if (!name || name === '暮色回声' || name === '麦克风录音' || name === '实时测音') return '';
    return String(name)
      .replace(/\s*[-_]\s*(ktv|翻唱|录音|现场|伴奏|cover|live|demo)\s*$/i, '')
      .replace(/\s*[([【（](ktv|翻唱|录音|现场|伴奏|cover|live|demo|纯享)[)\]】）]\s*/gi, ' ')
      .trim();
  }
  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '时长未知';
    const total = Math.round(sec);
    const m = Math.floor(total / 60), s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function headers() {
    return { 'X-Phonalyze': '1', 'Content-Type': 'application/json' };
  }

  globalThis.createOnlineFetch = function ({ s, studio, practice, showDialog, toast, dialog }) {
    const btn = $('onlineImport');
    if (native?.platform !== 'windows' || !btn) return { open() {} };
    btn.hidden = false;

    let busy = false;

    async function checkTools(paths) {
      const res = await fetch('/engine/fetch/check', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(paths)
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    }

    function open() {
      if (s.live) return toast('请先结束当前实时测音');
      const paths = loadPaths();
      const limit = Number(s.prefs?.biliLimit) || 20;
      const guessed = guessSongQuery(s.track?.name);
      const canPair = !!(s.track && !s.track.demo && !s.track.builtin && !s.take);
      const pairBox = canPair
        ? `<label class="fetch-pair"><input type="checkbox" id="fetchPairTake" checked><span>作为参考原唱，并与当前「<b></b>」自动开启双轨对比</span></label>`
        : '';
      showDialog(
        '在线原唱 · 搜 B站 / 视频链接',
        `<div class="fetch-status" id="fetchStatus">正在检测 yt-dlp 与 ffmpeg…</div>
        ${pairBox}
        <details class="fetch-paths" id="fetchPathsBox">
          <summary>工具路径设置（可选）</summary>
          <label class="pref">yt-dlp 路径<input id="fetchYtdlp" placeholder="留空自动从系统 PATH 查找"></label>
          <label class="pref">ffmpeg 路径<input id="fetchFfmpeg" placeholder="留空自动从系统 PATH 查找"></label>
          <div class="dialog-buttons"><button class="btn" id="fetchRecheck">保存并重新检测</button></div>
        </details>
        <section class="fetch-section">
          <h3>搜 B站原唱候选（逐条加载，最多 ${limit} 条）</h3>
          <div class="fetch-row">
            <input id="fetchQuery" placeholder="输入歌名（如：爱我还是他 陶喆）" autocomplete="off">
            <button class="btn primary" id="fetchSearch">搜索</button>
          </div>
          <div id="fetchSearchBar" class="fetch-search-bar" hidden>
            <span id="fetchSearchText"></span>
            <progress id="fetchSearchProg"></progress>
            <button class="btn" id="fetchSearchToggle">暂停</button>
          </div>
          <div id="fetchList" class="fetch-list"></div>
        </section>
        <section class="fetch-section">
          <h3>直接粘贴视频链接（兜底）</h3>
          <div class="fetch-row">
            <input id="fetchUrl" placeholder="https://www.bilibili.com/video/BV..." autocomplete="off">
            <button class="btn" id="fetchByUrl">提取分析</button>
          </div>
        </section>
        <div id="fetchJob" class="fetch-job" hidden>
          <span id="fetchJobText">正在提取音轨…</span>
          <progress max="1"></progress>
          <button class="btn" id="fetchCancel">取消</button>
        </div>`
      );

      $('fetchYtdlp').value = paths.ytdlp;
      $('fetchFfmpeg').value = paths.ffmpeg;
      $('fetchQuery').value = guessed;
      const pairEl = $('fetchPairTake');
      if (pairEl) pairEl.parentElement.querySelector('b').textContent = s.track.name;

      const statusEl = $('fetchStatus');
      const listEl = $('fetchList');
      const searchBar = $('fetchSearchBar');
      const searchText = $('fetchSearchText');
      const searchProg = $('fetchSearchProg');
      const searchToggle = $('fetchSearchToggle');
      const jobEl = $('fetchJob');
      const jobText = $('fetchJobText');
      let toolsOk = false;
      let activeSearchId = 0;
      let activeStage = 'idle';
      let renderedCount = 0;
      let pollTimer = null;

      function clearPoll() {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }

      function stopActiveSearch() {
        clearPoll();
        const sid = activeSearchId;
        activeSearchId = 0;
        activeStage = 'stopped';
        if (sid) {
          fetch('/engine/fetch/search/stop/' + sid, {
            method: 'POST',
            headers: { 'X-Phonalyze': '1' }
          }).catch(() => {});
        }
      }

      function appendItems(items) {
        if (!Array.isArray(items) || items.length <= renderedCount) return;
        const fresh = items.slice(renderedCount);
        for (const item of fresh) {
          const row = document.createElement('div');
          row.className = 'fetch-item';
          const info = document.createElement('div');
          info.className = 'fetch-meta';
          const title = document.createElement('b');
          title.textContent = item.title;
          title.title = item.title;
          const sub = document.createElement('small');
          sub.textContent = item.uploader + ' · ' + formatDuration(item.duration);
          info.append(title, sub);
          const pick = document.createElement('button');
          pick.className = 'btn';
          pick.textContent = '提取分析';
          pick.disabled = busy;
          pick.onclick = () => {
            stopActiveSearch();
            if (searchBar) searchBar.hidden = true;
            extract(item.url, item.title);
          };
          row.append(info, pick);
          listEl.append(row);
        }
        renderedCount = items.length;
      }

      function renderSearchState(st) {
        if (!$('fetchSearchBar')) return;
        activeStage = st.stage;
        appendItems(st.items);
        searchBar.hidden = false;
        if (st.stage === 'listing') {
          searchProg.hidden = false;
          searchProg.removeAttribute('value');
          searchText.textContent = '正在获取 B站候选列表…';
          searchToggle.hidden = false;
          searchToggle.textContent = '停止';
        } else if (st.stage === 'fetching') {
          searchProg.hidden = false;
          searchProg.max = Math.max(1, st.total);
          searchProg.value = st.done;
          searchText.textContent = '正在加载候选 ' + st.done + ' / ' + st.total + '…';
          searchToggle.hidden = false;
          searchToggle.textContent = '暂停';
        } else if (st.stage === 'paused') {
          searchProg.hidden = false;
          searchProg.max = Math.max(1, st.total);
          searchProg.value = st.done;
          searchText.textContent = '已暂停（已加载 ' + st.done + ' / ' + st.total + ' 条）';
          searchToggle.hidden = false;
          searchToggle.textContent = '继续';
        } else if (st.stage === 'done') {
          clearPoll();
          activeSearchId = 0;
          searchProg.hidden = true;
          searchToggle.hidden = true;
          searchText.textContent = st.items.length
            ? '搜索完成，共 ' + st.items.length + ' 条'
            : '没有找到相关结果，试试更完整的歌名和歌手。';
        } else if (st.stage === 'stopped') {
          clearPoll();
          activeSearchId = 0;
          searchProg.hidden = true;
          searchToggle.hidden = true;
          searchText.textContent = renderedCount
            ? '已停止搜索（已显示 ' + renderedCount + ' 条）'
            : '已停止搜索';
        } else if (st.stage === 'error') {
          clearPoll();
          activeSearchId = 0;
          searchProg.hidden = true;
          searchToggle.hidden = true;
          searchText.textContent = st.error || '搜索失败';
        }
      }

      async function refreshStatus() {
        const cur = { ytdlp: $('fetchYtdlp').value.trim(), ffmpeg: $('fetchFfmpeg').value.trim() };
        savePaths(cur);
        statusEl.textContent = '正在检测本机工具…';
        statusEl.className = 'fetch-status';
        try {
          const st = await checkTools(cur);
          toolsOk = !!st.ytdlp?.ok;
          const parts = [];
          parts.push(st.ytdlp?.ok ? 'yt-dlp ✓ ' + st.ytdlp.version : 'yt-dlp ✗ 未检测到');
          parts.push(st.ffmpeg?.ok ? 'ffmpeg ✓' : 'ffmpeg ✗ 未检测到（将尝试直下 M4A/WebM）');
          statusEl.textContent = parts.join('　·　');
          statusEl.classList.toggle('ok', st.ytdlp?.ok && st.ffmpeg?.ok);
          statusEl.classList.toggle('warn', !st.ytdlp?.ok);
          if (!st.ytdlp?.ok) {
            const hint = document.createElement('small');
            hint.textContent = '可在 PowerShell 执行：winget install --source winget yt-dlp.yt-dlp Gyan.FFmpeg';
            statusEl.append(document.createElement('br'), hint);
            $('fetchPathsBox').open = true;
          }
        } catch (err) {
          toolsOk = false;
          statusEl.className = 'fetch-status warn';
          statusEl.textContent = '检测失败：' + (err.message || err);
        }
      }

      function setBusy(on, text = '正在提取音轨…') {
        busy = on;
        if (!dialog.open || !$('fetchJob')) return;
        jobEl.hidden = !on;
        jobText.textContent = text;
        for (const id of ['fetchSearch', 'fetchByUrl', 'fetchRecheck']) {
          const el = $(id);
          if (el) el.disabled = on;
        }
        listEl.querySelectorAll('button').forEach(b => { b.disabled = on; });
      }

      async function extract(url, titleHint) {
        if (busy) return;
        stopActiveSearch();
        const cleanUrl = String(url || '').trim();
        if (!cleanUrl) return toast('请输入有效的视频链接');
        if (!toolsOk) return toast('提取音轨需要 yt-dlp，请先安装或在上方指定路径', 5000);
        const wantPair = !!(canPair && $('fetchPairTake')?.checked && practice?.attachTrackAsTake);
        const prevTrack = wantPair ? s.track : null;
        const cur = { ytdlp: $('fetchYtdlp').value.trim(), ffmpeg: $('fetchFfmpeg').value.trim() };
        setBusy(true, '正在提取音轨，请稍候…');
        try {
          const res = await fetch('/engine/fetch/download', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ url: cleanUrl, title: titleHint || '', ...cur })
          });
          if (!res.ok) throw new Error(await res.text());
          const encodedName = res.headers.get('X-Fetch-Filename') || 'online-reference.m4a';
          const filename = decodeURIComponent(encodedName);
          const mime = res.headers.get('Content-Type') || 'audio/mp4';
          const blob = await res.blob();
          const file = new File([blob], filename, { type: mime });
          if (dialog.open) dialog.close();
          toast('已获取 ' + filename + (prevTrack ? '，分析后将自动对比…' : '，开始分析…'), 3500);
          studio.enqueue([file], prevTrack ? { onReady: () => practice.attachTrackAsTake(prevTrack) } : {});
        } catch (err) {
          const msg = err.message || '提取失败';
          if (msg.includes('取消')) toast('已取消提取');
          else toast(msg, 6000);
        } finally {
          setBusy(false);
        }
      }

      async function search() {
        if (busy) return;
        const q = $('fetchQuery').value.trim();
        if (!q) return toast('请先输入歌名或关键词');
        stopActiveSearch();
        listEl.replaceChildren();
        renderedCount = 0;
        searchBar.hidden = false;
        searchProg.hidden = false;
        searchProg.removeAttribute('value');
        searchText.textContent = '正在获取 B站候选列表…';
        searchToggle.hidden = false;
        searchToggle.textContent = '停止';
        const limit = Number(s.prefs?.biliLimit) || 20;
        const cur = { ytdlp: $('fetchYtdlp').value.trim(), ffmpeg: $('fetchFfmpeg').value.trim() };
        try {
          const res = await fetch('/engine/fetch/search/start', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ query: q, limit, ytdlp: cur.ytdlp })
          });
          if (!res.ok) throw new Error(await res.text());
          const data = await res.json();
          const sid = Number(data.id) || 0;
          if (!sid) throw new Error('未能启动搜索任务');
          activeSearchId = sid;
          activeStage = 'listing';
          pollTimer = setInterval(async () => {
            if (!dialog.open || activeSearchId !== sid) {
              clearPoll();
              return;
            }
            try {
              const sr = await fetch('/engine/fetch/search/status/' + sid, {
                headers: { 'X-Phonalyze': '1' }
              });
              if (!sr.ok) return;
              const st = await sr.json();
              if (activeSearchId === sid) renderSearchState(st);
            } catch { /* ignore transient poll failure */ }
          }, 200);
        } catch (err) {
          searchProg.hidden = true;
          searchToggle.hidden = true;
          searchText.textContent = '搜索失败：' + (err.message || err);
        }
      }

      searchToggle.onclick = async () => {
        const sid = activeSearchId;
        if (!sid) return;
        if (activeStage === 'listing') {
          stopActiveSearch();
          renderSearchState({ stage: 'stopped', items: [], done: renderedCount, total: renderedCount });
          return;
        }
        const wantPause = activeStage !== 'paused';
        try {
          const res = await fetch('/engine/fetch/search/pause/' + sid, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ paused: wantPause })
          });
          if (res.ok) renderSearchState(await res.json());
        } catch { /* ignore */ }
      };

      dialog.addEventListener('close', stopActiveSearch, { once: true });
      $('fetchRecheck').onclick = refreshStatus;
      $('fetchSearch').onclick = search;
      $('fetchQuery').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); search(); } };
      $('fetchByUrl').onclick = () => extract($('fetchUrl').value, $('fetchQuery').value);
      $('fetchUrl').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); extract($('fetchUrl').value, $('fetchQuery').value); } };
      $('fetchCancel').onclick = () => {
        jobText.textContent = '正在取消…';
        fetch('/engine/fetch/cancel', { method: 'POST', headers: { 'X-Phonalyze': '1' } }).catch(() => {});
      };

      refreshStatus();
    }

    btn.onclick = open;
    return { open };
  };
})();
