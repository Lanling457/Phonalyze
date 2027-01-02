(() => {
  'use strict';

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function rmsDbSlice(arr, startIdx, endIdx) {
    const a = Math.max(0, startIdx | 0);
    const b = Math.min(arr.length, endIdx | 0);
    if (b <= a) return -90;
    let sum = 0;
    for (let i = a; i < b; i++) {
      const v = arr[i];
      sum += v * v;
    }
    return 20 * Math.log10(Math.max(Math.sqrt(sum / (b - a)), 1e-9));
  }

  function buildSegments(voice, sampleRate, lyricLines = [], lyricDelayMs = 0) {
    const duration = voice && sampleRate ? voice.length / sampleRate : 0;
    if (!duration) return [];

    // 1. Prefer lyrics when available
    if (Array.isArray(lyricLines) && lyricLines.length >= 2) {
      const filtered = globalThis.Review?.filterLyricLines
        ? globalThis.Review.filterLyricLines(lyricLines, true).lines
        : lyricLines;
      if (filtered.length >= 2) {
        const segs = [];
        for (let i = 0; i < filtered.length; i++) {
          const line = filtered[i];
          const start = clamp((line.start + lyricDelayMs) / 1000, 0, duration);
          const rawEnd = Number.isFinite(line.end)
            ? (line.end + lyricDelayMs) / 1000
            : (filtered[i + 1] ? (filtered[i + 1].start + lyricDelayMs) / 1000 : duration);
          const end = clamp(Math.min(rawEnd, start + 18), start, duration);
          if (end - start < 0.25) continue;
          segs.push({
            index: segs.length,
            start,
            end,
            text: String(line.text || '').trim() || `第 ${segs.length + 1} 句`,
            fromLyrics: true,
            role: 'duet',
          });
        }
        if (segs.length) return segs;
      }
    }

    // 2. Fallback without lyrics: split on vocal silence pauses (>= 0.45s below -44 dB)
    const hop = Math.max(1, Math.round(sampleRate * 0.05)); // 50 ms blocks
    const nBlocks = Math.floor(voice.length / hop);
    const active = new Uint8Array(nBlocks);
    for (let b = 0; b < nBlocks; b++) {
      if (rmsDbSlice(voice, b * hop, (b + 1) * hop) > -44) active[b] = 1;
    }
    const minGapBlocks = 9; // 0.45s
    const minPhraseBlocks = 8; // 0.40s
    const segs = [];
    let inSeg = false, segStart = 0, gapCount = 0, lastActive = 0;
    for (let b = 0; b < nBlocks; b++) {
      if (active[b]) {
        if (!inSeg) {
          inSeg = true;
          segStart = b;
        }
        lastActive = b;
        gapCount = 0;
      } else if (inSeg) {
        gapCount++;
        if (gapCount >= minGapBlocks) {
          if (lastActive - segStart + 1 >= minPhraseBlocks) {
            segs.push({
              index: segs.length,
              start: (segStart * hop) / sampleRate,
              end: Math.min(duration, ((lastActive + 1) * hop) / sampleRate),
              text: `第 ${segs.length + 1} 段`,
              fromLyrics: false,
              role: 'duet',
            });
          }
          inSeg = false;
          gapCount = 0;
        }
      }
    }
    if (inSeg && lastActive - segStart + 1 >= minPhraseBlocks) {
      segs.push({
        index: segs.length,
        start: (segStart * hop) / sampleRate,
        end: Math.min(duration, ((lastActive + 1) * hop) / sampleRate),
        text: `第 ${segs.length + 1} 段`,
        fromLyrics: false,
        role: 'duet',
      });
    }
    return segs;
  }

  function classifySegments(segments, maleAi, femaleAi, sampleRate) {
    if (!Array.isArray(segments) || !maleAi || !femaleAi || !sampleRate) return [];
    return segments.map(seg => {
      const a = Math.round(seg.start * sampleRate);
      const b = Math.round(seg.end * sampleRate);
      const maleDb = rmsDbSlice(maleAi, a, b);
      const femaleDb = rmsDbSlice(femaleAi, a, b);
      let role = 'duet';
      // Dual condition: strong ratio (>= 10 dB) AND opposite stem near silence (< -34 dB)
      if (maleDb > -40 && maleDb - femaleDb >= 10 && femaleDb < -34) role = 'male';
      else if (femaleDb > -40 && femaleDb - maleDb >= 10 && maleDb < -34) role = 'female';
      return { ...seg, maleDb: Math.round(maleDb * 10) / 10, femaleDb: Math.round(femaleDb * 10) / 10, role };
    });
  }

  function computePresenceEnv(arr, sampleRate, hopSamples) {
    const nFrames = Math.ceil(arr.length / hopSamples);
    const env = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      const db = rmsDbSlice(arr, f * hopSamples, (f + 1) * hopSamples);
      // Only active when this voice itself is above -34 dB (smooth ramp -36..-28 dB)
      env[f] = clamp((db + 36) / 8, 0, 1);
    }
    // Gentle 3-frame smoothing (~60ms) to avoid crackle
    const smooth = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      const a = env[Math.max(0, f - 1)];
      const b = env[f];
      const c = env[Math.min(nFrames - 1, f + 1)];
      smooth[f] = (a + 2 * b + c) * 0.25;
    }
    return smooth;
  }

  function remixStems(voice, maleAi, femaleAi, sampleRate, opts = {}) {
    const n = Math.min(voice.length, maleAi.length, femaleAi.length);
    const beta = clamp(Number(opts.fidelity ?? 0.2), 0, 0.35);
    const segments = Array.isArray(opts.segments) ? opts.segments : [];
    const fadeSamples = Math.max(1, Math.round(sampleRate * 0.045)); // 45ms smooth crossfade
    const hop = Math.max(1, Math.round(sampleRate * 0.02)); // 20ms presence envelope

    // Role map per sample: 0 = duet (AI), 1 = male solo passthrough, 2 = female solo passthrough
    const roleAt = new Uint8Array(n);
    for (const seg of segments) {
      if (seg.role !== 'male' && seg.role !== 'female') continue;
      const code = seg.role === 'male' ? 1 : 2;
      const a = clamp(Math.round(seg.start * sampleRate), 0, n);
      const b = clamp(Math.round(seg.end * sampleRate), a, n);
      roleAt.fill(code, a, b);
    }

    // Self-gated presence envelopes so fidelity restore NEVER leaks opposite voice into silence
    const mPres = beta > 0 ? computePresenceEnv(maleAi, sampleRate, hop) : null;
    const fPres = beta > 0 ? computePresenceEnv(femaleAi, sampleRate, hop) : null;

    const maleOut = new Float32Array(n);
    const femaleOut = new Float32Array(n);

    // Track smoothed weights (wm, wf) with linear ramp over fadeSamples
    let wm = roleAt[0] === 1 ? 1 : 0;
    let wf = roleAt[0] === 2 ? 1 : 0;
    const step = 1 / fadeSamples;

    for (let i = 0; i < n; i++) {
      const code = roleAt[i];
      const tm = code === 1 ? 1 : 0;
      const tf = code === 2 ? 1 : 0;
      if (wm < tm) wm = Math.min(tm, wm + step);
      else if (wm > tm) wm = Math.max(tm, wm - step);
      if (wf < tf) wf = Math.min(tf, wf + step);
      else if (wf > tf) wf = Math.max(tf, wf - step);

      const wAi = Math.max(0, 1 - wm - wf);
      const v = voice[i];
      const ma = maleAi[i];
      const fa = femaleAi[i];

      let mc = ma;
      let fc = fa;
      if (beta > 0 && wAi > 0) {
        const fi = (i / hop) | 0;
        const bm = beta * mPres[fi];
        const bf = beta * fPres[fi];
        mc = (1 - bm) * ma + bm * v;
        fc = (1 - bf) * fa + bf * v;
      }

      const mo = wAi * mc + wm * v;
      const fo = wAi * fc + wf * v;
      maleOut[i] = mo > 0.99 ? 0.99 : mo < -0.99 ? -0.99 : mo;
      femaleOut[i] = fo > 0.99 ? 0.99 : fo < -0.99 ? -0.99 : fo;
    }

    return { maleOut, femaleOut };
  }

  function makeSubtract(voice, partnerVocal) {
    const n = Math.min(voice.length, partnerVocal.length);
    const sub = new Float32Array(n);
    for (let i = 0; i < n; i++) sub[i] = voice[i] - partnerVocal[i];
    return sub;
  }

  function unpackDuetBinary(buffer) {
    const view = new DataView(buffer);
    const headerLen = view.getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLen)));
    if (header.status !== 'ok' || !header.is_duet) {
      return { header, maleAi: null, femaleAi: null };
    }
    const offset = 4 + headerLen;
    const len = header.length;
    const maleAi = new Float32Array(buffer.slice(offset, offset + len * 4));
    const femaleAi = new Float32Array(buffer.slice(offset + len * 4, offset + len * 8));
    return { header, maleAi, femaleAi };
  }

  const DuetGender = {
    buildSegments,
    classifySegments,
    remixStems,
    makeSubtract,
    unpackDuetBinary,
  };
  globalThis.DuetGender = DuetGender;
  if (typeof module !== 'undefined') module.exports = DuetGender;

  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const esc = s => String(s || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

  const MODE_LABELS = {
    mix: '男女分轨',
    vocal: '男女分轨',
    backing: '男女分轨',
    male: '纯男声',
    female: '纯女声',
    'practice-male': '练男声',
    'practice-female': '练女声',
  };

  globalThis.createGenderController = function ({
    s,
    studio,
    lyrics,
    toast,
    showDialog,
    hideMenus,
    seek,
    onVoicePartChange,
    onDuetUpdated,
  }) {
    const isWinDesktop = window.phonalyzeDesktop?.platform === 'windows';
    const host = $('genderHost');
    const btn = $('genderBtn');
    const menu = $('genderMenu');
    let busy = false;
    let activeJobId = 0;
    let activeAbort = null;
    let envCache = null;

    function voicePartForStem(stem) {
      if (stem === 'male' || stem === 'practice-male') return 'male';
      if (stem === 'female' || stem === 'practice-female') return 'female';
      return 'all';
    }

    function ensureRemixed(track, forceRebuildSegments = false) {
      if (!track?.duet?.maleAi || !track?.duet?.femaleAi || !track?.voice) return;
      const d = track.duet;
      if (forceRebuildSegments || !Array.isArray(d.segments) || !d.segments.length) {
        const lrc = lyrics?.getLines?.() || [];
        const delay = lyrics?.getDelay?.() || 0;
        const raw = buildSegments(track.voice, track.sampleRate, lrc, delay);
        const classified = classifySegments(raw, d.maleAi, d.femaleAi, track.sampleRate);
        // Preserve manual overrides if segment count matches
        if (!forceRebuildSegments && Array.isArray(d.roles) && d.roles.length === classified.length) {
          classified.forEach((seg, i) => {
            if (['male', 'female', 'duet'].includes(d.roles[i])) seg.role = d.roles[i];
          });
        }
        d.segments = classified;
        d.roles = classified.map(x => x.role);
      }
      const fidelity = Number.isFinite(d.fidelity) ? d.fidelity : (Number(s.prefs.duetFidelity) || 0.2);
      d.fidelity = fidelity;
      const { maleOut, femaleOut } = remixStems(track.voice, d.maleAi, d.femaleAi, track.sampleRate, {
        fidelity,
        segments: d.segments,
      });
      d.maleOut = maleOut;
      d.femaleOut = femaleOut;
    }

    async function checkEnv(force = false) {
      if (!isWinDesktop) return { ready: false, message: '当前平台暂不支持本地男女声 AI 分离' };
      if (envCache && !force) return envCache;
      try {
        const res = await fetch('/engine/duet/check', {
          method: 'POST',
          headers: { 'X-Phonalyze': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ dir: s.prefs.duetDir || '' }),
        });
        if (!res.ok) throw new Error(await res.text());
        envCache = await res.json();
        return envCache;
      } catch (e) {
        return { ready: false, message: e.message || '引擎检测失败' };
      }
    }

    function updateExportButtons() {
      const hasDuet = !!s.track?.duet?.maleOut;
      for (const el of document.querySelectorAll('[data-save=male],[data-save=female],[data-save=practice-male],[data-save=practice-female]')) {
        el.hidden = !hasDuet;
      }
    }

    function updateButton() {
      if (!host || !btn) return;
      const track = s.track;
      const canShow = isWinDesktop && !!track?.voice && !track.demo && !s.live;
      host.hidden = !canShow;
      updateExportButtons();
      if (!canShow) return;
      const stem = studio.monitor.currentStem();
      const hasDuet = !!track.duet?.maleAi;
      const isGenderStem = ['male', 'female', 'practice-male', 'practice-female'].includes(stem);
      btn.classList.toggle('active', isGenderStem);
      btn.classList.toggle('busy', busy);
      const label = busy
        ? '男女分离中…'
        : isGenderStem
          ? MODE_LABELS[stem]
          : hasDuet
            ? '男女分轨 ✓'
            : '男女分轨';
      btn.querySelector('span').textContent = label;
    }

    function renderMenu() {
      if (!menu) return;
      const track = s.track;
      if (!track?.voice) {
        menu.innerHTML = '<p class="gm-hint">请先使用 AI 人声分离处理带伴奏歌曲。</p>';
        return;
      }
      if (busy) {
        menu.innerHTML = `
          <div class="gm-progress">
            <p id="gmProgText">正在分离男女声…</p>
            <progress id="gmProgBar" max="1" value="0"></progress>
            <div class="gm-actions"><button type="button" id="gmCancel">取消分离</button></div>
          </div>`;
        $('gmCancel').onclick = () => cancelActive();
        return;
      }
      if (!track.duet?.maleAi) {
        menu.innerHTML = `
          <div class="gm-section">
            <div class="gm-title">男女合唱分轨</div>
            <p class="gm-hint">复用当前纯人声，用本地 BS-RoFormer 拆分男声与女声，解锁「练男声 / 练女声」陪练伴奏与分声部音高复盘。</p>
            <div class="gm-actions">
              <button type="button" class="primary" id="gmStart">拆分男女声 (AI)</button>
            </div>
            <div class="gm-actions">
              <button type="button" id="gmAutoStart">先检测是否合唱再拆分</button>
            </div>
          </div>`;
        $('gmStart').onclick = () => { closeMenu(); startSplit(track, false); };
        $('gmAutoStart').onclick = () => { closeMenu(); startSplit(track, true); };
        return;
      }

      const stem = studio.monitor.currentStem();
      const fid = track.duet.fidelity ?? 0.2;
      const segs = track.duet.segments || [];
      const nMale = segs.filter(x => x.role === 'male').length;
      const nFemale = segs.filter(x => x.role === 'female').length;
      const nDuet = segs.filter(x => x.role === 'duet').length;

      menu.innerHTML = `
        <div class="gm-section">
          <div class="gm-title">试听与参考声部</div>
          <button type="button" class="gm-opt" data-gstem="mix" aria-pressed="${!['male', 'female', 'practice-male', 'practice-female'].includes(stem)}"><span>合轨原音</span><small>全部音高</small></button>
          <button type="button" class="gm-opt" data-gstem="male" aria-pressed="${stem === 'male'}"><span>纯男声</span><small>男声音高</small></button>
          <button type="button" class="gm-opt" data-gstem="female" aria-pressed="${stem === 'female'}"><span>纯女声</span><small>女声音高</small></button>
          <button type="button" class="gm-opt" data-gstem="practice-male" aria-pressed="${stem === 'practice-male'}"><span>练男声伴奏</span><small>伴奏+女声 · 评男声</small></button>
          <button type="button" class="gm-opt" data-gstem="practice-female" aria-pressed="${stem === 'practice-female'}"><span>练女声伴奏</span><small>伴奏+男声 · 评女声</small></button>
        </div>
        <div class="gm-divider"></div>
        <div class="gm-section">
          <div class="gm-title">合唱保真度（实时生效）</div>
          <div class="gm-seg">
            <button type="button" data-fid="0.2" aria-pressed="${Math.abs(fid - 0.2) < 0.03}">自然保真</button>
            <button type="button" data-fid="0.1" aria-pressed="${Math.abs(fid - 0.1) < 0.03}">均衡</button>
            <button type="button" data-fid="0" aria-pressed="${fid < 0.03}">极致隔离</button>
          </div>
        </div>
        <div class="gm-divider"></div>
        <p class="gm-hint">声部统计：男独唱 ${nMale} · 女独唱 ${nFemale} · 合唱 ${nDuet}</p>
        <div class="gm-actions">
          <button type="button" id="gmRoles">逐句声部标轨…</button>
          <button type="button" id="gmResplit">重拆</button>
        </div>`;

      for (const opt of menu.querySelectorAll('[data-gstem]')) {
        opt.onclick = () => {
          const next = opt.dataset.gstem;
          studio.monitor.switchTo(next);
          closeMenu();
        };
      }
      for (const fb of menu.querySelectorAll('[data-fid]')) {
        fb.onclick = () => {
          const val = Number(fb.dataset.fid);
          track.duet.fidelity = val;
          s.prefs.duetFidelity = val;
          try { localStorage.setItem('phonalyze-prefs', JSON.stringify(s.prefs)); } catch {}
          ensureRemixed(track, false);
          studio.monitor.refreshStem();
          studio.saveTrack?.(track);
          renderMenu();
          toast('已切换保真度并实时重混', 1800);
        };
      }
      $('gmRoles').onclick = () => { closeMenu(); openRoleDialog(track); };
      $('gmResplit').onclick = () => { closeMenu(); startSplit(track, false); };
    }

    function openRoleDialog(track) {
      if (!track?.duet) return;
      ensureRemixed(track, false);
      const segs = track.duet.segments || [];
      if (!segs.length) return toast('当前歌曲未识别出可分段的乐句');

      const renderRows = () => {
        const list = $('roleList');
        if (!list) return;
        list.innerHTML = segs.map((seg, idx) => `
          <div class="role-row">
            <div class="role-meta">
              <button type="button" class="role-time" data-jump="${seg.start}" title="点击跳转试听">${Music.time(seg.start, false)}</button>
              <span class="role-text" title="${esc(seg.text)}">${esc(seg.text)}</span>
            </div>
            <div class="role-btns" role="group" aria-label="声部角色">
              <button type="button" data-idx="${idx}" data-role="male" aria-pressed="${seg.role === 'male'}">男</button>
              <button type="button" data-idx="${idx}" data-role="female" aria-pressed="${seg.role === 'female'}">女</button>
              <button type="button" data-idx="${idx}" data-role="duet" aria-pressed="${seg.role === 'duet'}">合</button>
            </div>
          </div>`).join('');

        for (const tbtn of list.querySelectorAll('[data-jump]')) {
          tbtn.onclick = () => seek(Number(tbtn.dataset.jump));
        }
        for (const rbtn of list.querySelectorAll('[data-role]')) {
          rbtn.onclick = () => {
            const idx = Number(rbtn.dataset.idx);
            const role = rbtn.dataset.role;
            segs[idx].role = role;
            track.duet.roles = segs.map(x => x.role);
            ensureRemixed(track, false);
            studio.monitor.refreshStem();
            studio.saveTrack?.(track);
            onDuetUpdated?.(track);
            renderRows();
          };
        }
      };

      const sourceHint = segs[0]?.fromLyrics ? '按当前同步歌词分句' : '当前无歌词，已按人声停顿自动分段';
      showDialog('逐句声部标轨（男 / 女 / 合）', `
        <div class="role-head">
          <small>${sourceHint} · 独唱句直通无损原人声，合唱句走 AI 分离</small>
          <button type="button" class="btn" id="roleAutoReset">恢复自动识别</button>
        </div>
        <div class="role-list" id="roleList"></div>
        <div class="dialog-buttons"><button type="button" class="btn primary" id="roleDone">完成</button></div>`);
      renderRows();
      $('roleAutoReset').onclick = () => {
        ensureRemixed(track, true);
        studio.monitor.refreshStem();
        studio.saveTrack?.(track);
        onDuetUpdated?.(track);
        openRoleDialog(track);
        toast('已按最新歌词与能量重新识别声部');
      };
      $('roleDone').onclick = () => $('dialog').close();
    }

    function closeMenu() {
      if (menu) menu.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function cancelActive() {
      if (activeAbort) activeAbort.abort();
      if (activeJobId) {
        fetch('/engine/duet/cancel/' + activeJobId, { method: 'POST', headers: { 'X-Phonalyze': '1' } }).catch(() => {});
      }
    }

    async function startSplit(track, autoCheck = false) {
      if (!isWinDesktop || !track?.voice || track.demo) return;
      if (busy) {
        if (!autoCheck) toast('已有男女声分离任务运行中');
        return;
      }
      const env = await checkEnv(true);
      if (!env.ready) {
        if (!autoCheck) toast(env.message, 5500);
        return;
      }

      busy = true;
      const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      activeJobId = id;
      const ctl = new AbortController();
      activeAbort = ctl;
      updateButton();
      if (menu && !menu.hidden) renderMenu();

      const progBanner = $('jobs');
      const showJob = (stageText, p) => {
        if ($('gmProgText')) $('gmProgText').textContent = stageText;
        if ($('gmProgBar')) $('gmProgBar').value = p;
        if (!studio.isBusy() && progBanner) {
          progBanner.hidden = false;
          $('jobName').textContent = track.name + ' · 男女分轨';
          $('jobStage').textContent = stageText + ' ' + Math.round(p * 100) + '%';
          $('jobProgress').value = p;
          $('jobCancel').disabled = false;
        }
      };

      const prevCancelHandler = $('jobCancel').onclick;
      if (!studio.isBusy()) $('jobCancel').onclick = () => cancelActive();

      let pollBusy = false, finished = false;
      const timer = setInterval(async () => {
        if (pollBusy || finished) return;
        pollBusy = true;
        try {
          const r = await fetch('/engine/duet/status/' + id, { headers: { 'X-Phonalyze': '1' } });
          if (r.ok) {
            const st = await r.json();
            if (!finished && st.message) showJob(st.message, Number(st.progress) || 0);
          }
        } catch {}
        finally { pollBusy = false; }
      }, 350);

      try {
        showJob(autoCheck ? '正在传输人声并检测是否为合唱…' : '正在传输纯人声到分离引擎…', 0.01);
        const voice = track.voice;
        const totalBytes = voice.byteLength;
        const begin = await fetch(`/engine/duet/begin/${id}/${track.sampleRate}/${totalBytes}`, {
          method: 'POST',
          headers: { 'X-Phonalyze': '1' },
          signal: ctl.signal,
        });
        if (!begin.ok) throw new Error(await begin.text());

        const chunkBytes = 4 * 1024 * 1024;
        let seq = 0;
        for (let off = 0; off < totalBytes; off += chunkBytes) {
          ctl.signal.throwIfAborted();
          const len = Math.min(chunkBytes, totalBytes - off);
          const slice = new Uint8Array(voice.buffer, voice.byteOffset + off, len).slice();
          const up = await fetch(`/engine/duet/append/${id}/${seq++}`, {
            method: 'POST',
            headers: { 'X-Phonalyze': '1' },
            body: slice,
            signal: ctl.signal,
          });
          if (!up.ok) throw new Error(await up.text());
        }

        const runRes = await fetch('/engine/duet/run/' + id, {
          method: 'POST',
          headers: { 'X-Phonalyze': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            auto_check: !!autoCheck,
            dir: s.prefs.duetDir || '',
            overlap: 2,
          }),
          signal: ctl.signal,
        });
        if (!runRes.ok) throw new Error(await runRes.text());

        const body = await runRes.arrayBuffer();
        const { header, maleAi, femaleAi } = unpackDuetBinary(body);
        if (header.status === 'skipped') {
          toast(header.reason || '检测到单人演唱，已自动跳过男女声分离', 4200);
          return;
        }
        if (!maleAi || !femaleAi) throw new Error('男女声分离未返回有效音轨');

        track.duet = {
          maleAi,
          femaleAi,
          maleFrames: header.male_frames || [],
          femaleFrames: header.female_frames || [],
          hop: header.hop || track.hop,
          modelName: header.model_name || '',
          device: header.device || '',
          elapsedMs: header.elapsed_ms || 0,
          fidelity: Number.isFinite(Number(s.prefs.duetFidelity)) ? Number(s.prefs.duetFidelity) : 0.2,
          segments: null,
          roles: null,
        };
        ensureRemixed(track, true);
        await studio.saveTrack?.(track);
        if (s.track === track) {
          updateButton();
          onDuetUpdated?.(track);
        }
        const sec = ((header.elapsed_ms || 0) / 1000).toFixed(1);
        toast(`男女声分离完成（${sec}s），可点击「男女分轨」切换纯男声 / 纯女声 / 练男声伴奏`, 5000);
      } catch (e) {
        if (ctl.signal.aborted) {
          toast('已取消男女声分离');
        } else {
          console.error(e);
          toast('男女声分离失败 · ' + (e.message || '未知错误'), 5500);
        }
      } finally {
        finished = true;
        clearInterval(timer);
        busy = false;
        activeJobId = 0;
        activeAbort = null;
        if (!studio.isBusy() && progBanner) {
          progBanner.hidden = true;
          $('jobCancel').onclick = prevCancelHandler;
        }
        updateButton();
        if (menu && !menu.hidden) renderMenu();
      }
    }

    if (btn && menu) {
      btn.onclick = () => {
        const show = menu.hidden;
        hideMenus?.();
        if (show) renderMenu();
        menu.hidden = !show;
        btn.setAttribute('aria-expanded', String(show));
      };
    }

    function onStemChanged(stem) {
      updateButton();
      const part = voicePartForStem(stem);
      if (s.track) {
        s.track.activeVoicePart = part;
        onVoicePartChange?.(part, stem);
      }
    }

    function load(track) {
      closeMenu();
      if (track) {
        track.activeVoicePart = 'all';
        if (track.duet?.maleAi && !track.duet.maleOut) ensureRemixed(track, false);
      }
      updateButton();
    }

    function lyricsChanged(track) {
      if (track?.duet?.maleAi) {
        ensureRemixed(track, true);
        studio.monitor.refreshStem();
        onDuetUpdated?.(track);
      }
    }

    return {
      load,
      closeMenu,
      updateButton,
      onStemChanged,
      lyricsChanged,
      startSplit,
      checkEnv,
      ensureRemixed,
      isBusy: () => busy,
    };
  };
})();
