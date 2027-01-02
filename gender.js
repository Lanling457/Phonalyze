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

    const roleAt = new Uint8Array(n);
    for (const seg of segments) {
      if (seg.role !== 'male' && seg.role !== 'female') continue;
      const code = seg.role === 'male' ? 1 : 2;
      const a = clamp(Math.round(seg.start * sampleRate), 0, n);
      const b = clamp(Math.round(seg.end * sampleRate), a, n);
      roleAt.fill(code, a, b);
    }

    const mPres = beta > 0 ? computePresenceEnv(maleAi, sampleRate, hop) : null;
    const fPres = beta > 0 ? computePresenceEnv(femaleAi, sampleRate, hop) : null;

    const maleOut = new Float32Array(n);
    const femaleOut = new Float32Array(n);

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

  function alignMonoLength(samples, targetLen) {
    if (samples.length === targetLen) return samples;
    const out = new Float32Array(targetLen);
    out.set(samples.subarray(0, Math.min(samples.length, targetLen)));
    return out;
  }

  function percentile(arr, a, b, q) {
    if (b <= a) return -90;
    const slice = Array.from(arr.subarray(a, b)).sort((x, y) => x - y);
    const idx = clamp(Math.floor((slice.length - 1) * q), 0, slice.length - 1);
    return slice[idx];
  }

  function viterbiSegment(voice, maleAi, femaleAi, sampleRate, opts = {}) {
    const n = Math.min(voice?.length || 0, maleAi?.length || 0, femaleAi?.length || 0);
    if (!n || !sampleRate) return [];
    const hop = Math.max(1, Math.round(sampleRate * 0.05)); // 50ms frames
    const nFrames = Math.floor(n / hop);
    if (nFrames < 4) {
      return [{
        index: 0,
        start: 0,
        end: n / sampleRate,
        text: '第 1 段',
        fromLyrics: false,
        role: 'duet',
        maleDb: Math.round(rmsDbSlice(maleAi, 0, n) * 10) / 10,
        femaleDb: Math.round(rmsDbSlice(femaleAi, 0, n) * 10) / 10,
      }];
    }

    const switchCost = Number(opts.switchCost ?? 16.0);
    const soloMarginDb = Number(opts.soloMarginDb ?? 10.5);
    const oppSilentDb = Number(opts.oppSilentDb ?? -33.0);

    const vDb = new Float64Array(nFrames);
    const mDb = new Float64Array(nFrames);
    const fDb = new Float64Array(nFrames);
    for (let t = 0; t < nFrames; t++) {
      const a = t * hop;
      const b = a + hop;
      vDb[t] = rmsDbSlice(voice, a, b);
      mDb[t] = rmsDbSlice(maleAi, a, b);
      fDb[t] = rmsDbSlice(femaleAi, a, b);
    }

    const dp = new Float64Array(nFrames * 3);
    const back = new Uint8Array(nFrames * 3);

    const emitAt = (t, out) => {
      if (vDb[t] < -44) {
        out[0] = 0; out[1] = 0; out[2] = 0;
        return;
      }
      const diff = mDb[t] - fDb[t];
      const fActive = Math.max(0, (fDb[t] - oppSilentDb) / 3);
      const mActive = Math.max(0, (mDb[t] - oppSilentDb) / 3);
      const fStrong = Math.pow(Math.max(0, (fDb[t] - -29) / 2.5), 1.5);
      const mStrong = Math.pow(Math.max(0, (mDb[t] - -29) / 2.5), 1.5);

      out[0] = Math.max(0, (soloMarginDb - diff) / 4) + 3.2 * fActive + 4.0 * fStrong + (mDb[t] < -40 ? 5 : 0);
      out[1] = Math.max(0, (soloMarginDb + diff) / 4) + 3.2 * mActive + 4.0 * mStrong + (fDb[t] < -40 ? 5 : 0);

      const onlyM = Math.max(0, (diff - soloMarginDb) / 4.5) * (fDb[t] < oppSilentDb ? 1 : 0);
      const onlyF = Math.max(0, (-diff - soloMarginDb) / 4.5) * (mDb[t] < oppSilentDb ? 1 : 0);
      out[2] = 0.30 + 1.5 * (onlyM + onlyF);
    };

    const e = [0, 0, 0];
    emitAt(0, e);
    dp[0] = e[0]; dp[1] = e[1]; dp[2] = e[2];

    for (let t = 1; t < nFrames; t++) {
      emitAt(t, e);
      const pen = switchCost * (vDb[t] < -40 ? 0.20 : (vDb[t] < -32 ? 0.55 : 1.0));
      const pBase = (t - 1) * 3;
      const cBase = t * 3;
      for (let s = 0; s < 3; s++) {
        let bestP = s;
        let bestV = dp[pBase + s];
        for (let p = 0; p < 3; p++) {
          if (p === s) continue;
          const val = dp[pBase + p] + pen;
          if (val < bestV) {
            bestV = val;
            bestP = p;
          }
        }
        dp[cBase + s] = bestV + e[s];
        back[cBase + s] = bestP;
      }
    }

    const states = new Uint8Array(nFrames);
    const lastBase = (nFrames - 1) * 3;
    let cur = 0;
    if (dp[lastBase + 1] < dp[lastBase + cur]) cur = 1;
    if (dp[lastBase + 2] < dp[lastBase + cur]) cur = 2;
    states[nFrames - 1] = cur;
    for (let t = nFrames - 2; t >= 0; t--) {
      cur = back[(t + 1) * 3 + cur];
      states[t] = cur;
    }

    const names = ['male', 'female', 'duet'];
    const segs = [];
    let runState = states[0];
    let startF = 0;
    for (let t = 1; t <= nFrames; t++) {
      if (t === nFrames || states[t] !== runState) {
        segs.push({ startF, endF: t, role: names[runState] });
        if (t < nFrames) {
          runState = states[t];
          startF = t;
        }
      }
    }

    // Merge tiny micro-islands (< 0.9s) sandwiched between matching neighbors unless minority voice is active
    let changed = true;
    while (changed && segs.length > 2) {
      changed = false;
      for (let i = 1; i < segs.length - 1; i++) {
        const dur = (segs[i].endF - segs[i].startF) * 0.05;
        if (dur < 0.9 && segs[i - 1].role === segs[i + 1].role) {
          const parent = segs[i - 1].role;
          if (parent === 'female' && percentile(mDb, segs[i].startF, segs[i].endF, 0.85) > -28) continue;
          if (parent === 'male' && percentile(fDb, segs[i].startF, segs[i].endF, 0.85) > -28) continue;
          segs[i - 1].endF = segs[i + 1].endF;
          segs.splice(i, 2);
          changed = true;
          break;
        }
      }
    }

    // Silence-snap every boundary to the quietest vocal frame within +/- 0.55s (11 frames)
    for (let i = 0; i < segs.length - 1; i++) {
      const b = segs[i].endF;
      const lo = Math.max(segs[i].startF + 2, b - 11);
      const hi = Math.min(segs[i + 1].endF - 2, b + 11);
      if (lo < hi) {
        let best = lo;
        let bestCost = Infinity;
        for (let k = lo; k < hi; k++) {
          const cost = vDb[k] + 0.35 * Math.abs(k - b);
          if (cost < bestCost) {
            bestCost = cost;
            best = k;
          }
        }
        if (vDb[best] < -32) {
          segs[i].endF = best;
          segs[i + 1].startF = best;
        }
      }
    }

    const duration = n / sampleRate;
    return segs.map((seg, idx) => {
      const start = (seg.startF * hop) / sampleRate;
      const end = idx === segs.length - 1 ? duration : (seg.endF * hop) / sampleRate;
      const a = Math.round(start * sampleRate);
      const b = Math.round(end * sampleRate);
      return {
        index: idx,
        start,
        end,
        text: `第 ${idx + 1} 段`,
        fromLyrics: false,
        role: seg.role,
        maleDb: Math.round(rmsDbSlice(maleAi, a, b) * 10) / 10,
        femaleDb: Math.round(rmsDbSlice(femaleAi, a, b) * 10) / 10,
      };
    });
  }

  const DuetGender = {
    buildSegments,
    classifySegments,
    viterbiSegment,
    remixStems,
    makeSubtract,
    unpackDuetBinary,
    alignMonoLength,
  };
  globalThis.DuetGender = DuetGender;
  if (typeof module !== 'undefined') module.exports = DuetGender;

  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const esc = s => String(s || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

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
    const bar = $('duetBar');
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
        const lyricSegs = Array.isArray(lrc) && lrc.length >= 2
          ? buildSegments(track.voice, track.sampleRate, lrc, delay)
          : [];
        const classified = lyricSegs.length && lyricSegs[0].fromLyrics
          ? classifySegments(lyricSegs, d.maleAi, d.femaleAi, track.sampleRate)
          : viterbiSegment(track.voice, d.maleAi, d.femaleAi, track.sampleRate);
        if (!forceRebuildSegments && Array.isArray(d.roles) && d.roles.length === classified.length) {
          classified.forEach((seg, i) => {
            if (['male', 'female', 'duet'].includes(d.roles[i])) seg.role = d.roles[i];
          });
        }
        d.segments = classified;
        d.roles = classified.map(x => x.role);
      }
      const prefFid = Number(s.prefs.duetFidelity);
      const fidelity = Number.isFinite(d.fidelity) ? d.fidelity : (Number.isFinite(prefFid) ? prefFid : 0.1);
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

    function renderBar() {
      if (!bar) return;
      const track = s.track;
      const hasDuet = !!track?.voice && !track.demo && !s.live && !!track?.duet?.maleAi;
      bar.hidden = !hasDuet;
      if (!hasDuet) return;

      const stem = studio.monitor.currentStem();
      const fid = track.duet.fidelity ?? 0.1;
      const segs = track.duet.segments || [];
      const nMale = segs.filter(x => x.role === 'male').length;
      const nFemale = segs.filter(x => x.role === 'female').length;
      const nDuet = segs.filter(x => x.role === 'duet').length;

      bar.innerHTML = `
        <div class="db-group">
          <span class="db-label">男女声部</span>
          <div class="db-pills" role="group" aria-label="男女分轨试听">
            <button type="button" data-gstem="male" aria-pressed="${stem === 'male'}" title="试听纯男声并切到男声音高曲线">纯男声</button>
            <button type="button" data-gstem="female" aria-pressed="${stem === 'female'}" title="试听纯女声并切到女声音高曲线">纯女声</button>
            <button type="button" data-gstem="practice-male" aria-pressed="${stem === 'practice-male'}" title="播放伴奏+女声，画布和复盘仅评估男声与合唱">练男声</button>
            <button type="button" data-gstem="practice-female" aria-pressed="${stem === 'practice-female'}" title="播放伴奏+男声，画布和复盘仅评估女声与合唱">练女声</button>
          </div>
        </div>
        <div class="db-group">
          <span class="db-label">合唱保真</span>
          <div class="db-pills" role="group" aria-label="合唱保真度">
            <button type="button" data-fid="0.2" aria-pressed="${Math.abs(fid - 0.2) < 0.03}" title="自然饱满，背景留极轻对声部">保真 20%</button>
            <button type="button" data-fid="0.1" aria-pressed="${Math.abs(fid - 0.1) < 0.03}" title="均衡隔离与音色厚度">均衡 10%</button>
            <button type="button" data-fid="0" aria-pressed="${fid < 0.03}" title="纯 AI 极致隔离">隔离 0%</button>
          </div>
        </div>
        <div class="db-group">
          <button type="button" class="db-btn" id="dbRoles" title="按歌词或乐句查看并修改男/女/合声部">逐句标轨 <small>${nMale}/${nFemale}/${nDuet}</small></button>
          <button type="button" class="db-btn" id="dbManage" title="重新拆分、导入现成男/女声 WAV 或清除分轨">管理…</button>
        </div>`;

      for (const b of bar.querySelectorAll('[data-gstem]')) {
        b.onclick = () => {
          const target = b.dataset.gstem;
          // Clicking an already-selected duet stem returns cleanly to 原曲 (mix)
          studio.monitor.switchTo(stem === target ? 'mix' : target);
        };
      }
      for (const fb of bar.querySelectorAll('[data-fid]')) {
        fb.onclick = () => {
          const val = Number(fb.dataset.fid);
          track.duet.fidelity = val;
          s.prefs.duetFidelity = val;
          try { localStorage.setItem('phonalyze-prefs', JSON.stringify(s.prefs)); } catch {}
          ensureRemixed(track, false);
          studio.monitor.refreshStem();
          studio.saveTrack?.(track);
          renderBar();
          onDuetUpdated?.(track);
          toast('已切换合唱保真度并实时重混', 1800);
        };
      }
      $('dbRoles').onclick = () => openRoleDialog(track);
      $('dbManage').onclick = () => openSetupDialog(track);
    }

    function updateButton() {
      const track = s.track;
      const eligible = !!track?.voice && !track.demo && !s.live;
      const hasDuet = eligible && !!track.duet?.maleAi;
      // Show compact trigger beside #stems only BEFORE split (or while splitting); once split, #duetBar takes over!
      if (host && btn) {
        host.hidden = !eligible || (hasDuet && !busy);
        btn.classList.toggle('busy', busy);
        btn.querySelector('span').textContent = busy ? '男女分离中…' : '男女分轨';
      }
      updateExportButtons();
      renderBar();
    }

    async function decodeStemToTrackRate(file, targetRate, targetLen) {
      const bytes = await file.arrayBuffer();
      const ctx = new OfflineAudioContext(1, 1, targetRate);
      const buf = await ctx.decodeAudioData(bytes);
      // Resample if sampleRate differs
      let outBuf = buf;
      if (buf.sampleRate !== targetRate) {
        const resampledLen = Math.max(1, Math.round(buf.duration * targetRate));
        const off = new OfflineAudioContext(1, resampledLen, targetRate);
        const src = off.createBufferSource();
        src.buffer = buf;
        src.connect(off.destination);
        src.start(0);
        outBuf = await off.startRendering();
      }
      const ch = outBuf.numberOfChannels;
      const mono = new Float32Array(outBuf.length);
      for (let c = 0; c < ch; c++) {
        const data = outBuf.getChannelData(c);
        for (let i = 0; i < mono.length; i++) mono[i] += data[i] / ch;
      }
      return alignMonoLength(mono, targetLen);
    }

    async function importExistingStems(track, maleFile, femaleFile) {
      if (!track?.voice || !maleFile || !femaleFile) return;
      if (busy || studio.isBusy()) return toast('请等待当前分析任务完成');
      busy = true;
      updateButton();
      const ctl = new AbortController();
      activeAbort = ctl;

      showDialog('正在载入男 / 女声分轨', `
        <div class="duet-prog">
          <p id="duetImpText">正在解码男声与女声音频…</p>
          <progress id="duetImpBar" max="1" value="0.1"></progress>
        </div>
        <div class="dialog-buttons"><button type="button" class="btn" id="duetImpCancel">取消</button></div>`);
      $('duetImpCancel').onclick = () => { ctl.abort(); $('dialog').close(); };

      try {
        const sr = track.sampleRate;
        const len = track.voice.length;
        const [maleAi, femaleAi] = await Promise.all([
          decodeStemToTrackRate(maleFile, sr, len),
          decodeStemToTrackRate(femaleFile, sr, len),
        ]);
        ctl.signal.throwIfAborted();

        if ($('duetImpText')) $('duetImpText').textContent = '正在提取男声音高曲线…';
        if ($('duetImpBar')) $('duetImpBar').value = 0.35;
        const maleInfo = await studio.run({ samples: maleAi, sampleRate: sr }, 'dry', ctl.signal, p => {
          if ($('duetImpBar')) $('duetImpBar').value = 0.35 + p * 0.3;
        });
        ctl.signal.throwIfAborted();

        if ($('duetImpText')) $('duetImpText').textContent = '正在提取女声音高曲线…';
        if ($('duetImpBar')) $('duetImpBar').value = 0.65;
        const femaleInfo = await studio.run({ samples: femaleAi, sampleRate: sr }, 'dry', ctl.signal, p => {
          if ($('duetImpBar')) $('duetImpBar').value = 0.65 + p * 0.3;
        });
        ctl.signal.throwIfAborted();

        track.duet = {
          maleAi,
          femaleAi,
          maleFrames: maleInfo.frames || [],
          femaleFrames: femaleInfo.frames || [],
          hop: maleInfo.hop || track.hop,
          modelName: '外部导入 WAV',
          device: 'import',
          elapsedMs: 0,
          fidelity: Number.isFinite(Number(s.prefs.duetFidelity)) ? Number(s.prefs.duetFidelity) : 0.1,
          segments: null,
          roles: null,
        };
        ensureRemixed(track, true);
        await studio.saveTrack?.(track);
        if ($('dialog').open) $('dialog').close();
        if (s.track === track) {
          updateButton();
          onDuetUpdated?.(track);
        }
        toast('已载入现成男 / 女声分轨并提取音高，可直接在下方声部栏切换试听', 4500);
      } catch (e) {
        if (!ctl.signal.aborted) {
          console.error(e);
          toast('导入男 / 女声失败 · ' + (e.message || '请确认音频格式正确'), 5500);
        }
        if ($('dialog').open) $('dialog').close();
      } finally {
        busy = false;
        activeAbort = null;
        updateButton();
      }
    }

    function openSetupDialog(track) {
      if (!track?.voice) return;
      if (busy) {
        showDialog('男女声分离进行中', `
          <div class="duet-prog">
            <p id="gmProgText">正在分离男女声…</p>
            <progress id="gmProgBar" max="1" value="0"></progress>
          </div>
          <div class="dialog-buttons"><button type="button" class="btn" id="gmCancel">取消分离</button></div>`);
        $('gmCancel').onclick = () => { cancelActive(); $('dialog').close(); };
        return;
      }

      const hasDuet = !!track.duet?.maleAi;
      let pickedMale = null, pickedFemale = null;

      showDialog(hasDuet ? '管理男女声分轨' : '男女合唱分轨', `
        <div class="duet-choices">
          ${isWinDesktop ? `
            <button type="button" class="duet-choice primary" id="dcRunAi">
              <span><b>${hasDuet ? '重新 AI 拆分男女声' : 'AI 拆分男女声（本地 GPU）'}</b><small>复用当前纯人声，自动启用去混响 + 男女声定位 + 合唱精细分离（含维特比无歌词独唱切分）</small></span>
            </button>
            <button type="button" class="duet-choice" id="dcRunProbe">
              <span><b>先 3 秒检测是否合唱再拆分</b><small>单人独唱自动跳过，确认是男女合唱再跑完整分离</small></span>
            </button>` : ''}
        </div>
        <div class="duet-import-box">
          <div class="db-label">直接载入现成男 / 女声 WAV（免重跑 AI，快速测 UI）</div>
          <div class="duet-file-row">
            <button type="button" class="btn" id="pickMaleWav">选择男声 WAV…</button>
            <span id="maleWavName">未选择</span>
          </div>
          <div class="duet-file-row">
            <button type="button" class="btn" id="pickFemaleWav">选择女声 WAV…</button>
            <span id="femaleWavName">未选择</span>
          </div>
          <div class="dialog-buttons">
            <button type="button" class="btn primary" id="confirmImportWav" disabled>载入这两轨</button>
          </div>
          <input type="file" id="maleWavInput" accept="audio/*,.wav,.mp3,.flac,.m4a" hidden>
          <input type="file" id="femaleWavInput" accept="audio/*,.wav,.mp3,.flac,.m4a" hidden>
        </div>
        <div class="dialog-buttons">
          ${hasDuet ? '<button type="button" class="btn" id="dcClear">清除分轨</button>' : ''}
          <button type="button" class="btn" id="dcClose">关闭</button>
        </div>`);

      if ($('dcRunAi')) $('dcRunAi').onclick = () => { $('dialog').close(); startSplit(track, false); };
      if ($('dcRunProbe')) $('dcRunProbe').onclick = () => { $('dialog').close(); startSplit(track, true); };
      const refreshReady = () => { $('confirmImportWav').disabled = !(pickedMale && pickedFemale); };
      $('pickMaleWav').onclick = () => $('maleWavInput').click();
      $('pickFemaleWav').onclick = () => $('femaleWavInput').click();
      $('maleWavInput').onchange = e => {
        pickedMale = e.target.files?.[0] || null;
        $('maleWavName').textContent = pickedMale ? pickedMale.name : '未选择';
        refreshReady();
      };
      $('femaleWavInput').onchange = e => {
        pickedFemale = e.target.files?.[0] || null;
        $('femaleWavName').textContent = pickedFemale ? pickedFemale.name : '未选择';
        refreshReady();
      };
      $('confirmImportWav').onclick = () => importExistingStems(track, pickedMale, pickedFemale);
      if ($('dcClear')) {
        $('dcClear').onclick = async () => {
          track.duet = null;
          studio.monitor.switchTo('mix');
          await studio.saveTrack?.(track);
          $('dialog').close();
          updateButton();
          onDuetUpdated?.(track);
          toast('已清除当前歌曲的男女声分轨');
        };
      }
      $('dcClose').onclick = () => $('dialog').close();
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
            renderBar();
            onDuetUpdated?.(track);
            renderRows();
          };
        }
      };

      const sourceHint = segs[0]?.fromLyrics ? '按当前同步歌词分句' : '当前无歌词，已通过全局维特比算法自动识别独唱与合唱段';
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
        renderBar();
        onDuetUpdated?.(track);
        openRoleDialog(track);
        toast('已按最新歌词与能量重新识别声部');
      };
      $('roleDone').onclick = () => $('dialog').close();
    }

    function closeMenu() { /* no popover menu anymore */ }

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
          fidelity: Number.isFinite(Number(s.prefs.duetFidelity)) ? Number(s.prefs.duetFidelity) : 0.1,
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
        toast(`男女声分离完成（${sec}s），已在播放栏上方展开「男女声部」工具条`, 5000);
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
      }
    }

    if (btn) {
      btn.onclick = () => {
        hideMenus?.();
        openSetupDialog(s.track);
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
        renderBar();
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
