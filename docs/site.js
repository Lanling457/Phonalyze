(() => {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = id => document.getElementById(id);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const isBlackKey = n => [1, 3, 6, 8, 10].includes(((n % 12) + 12) % 12);
  const midiToFreq = m => 440 * 2 ** ((m - 69) / 12);
  const freqToMidi = f => 69 + 12 * Math.log2(f / 440);
  const midiToName = m => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const fmtTime = (sec, hundredths = true) => {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    if (!hundredths) return `${String(m).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const r = (s - m * 60).toFixed(2).padStart(5, '0');
    return `${String(m).padStart(2, '0')}:${r}`;
  };

  /* ===================================================================
     1. UNIFIED 3-THEME ENGINE (Upcoming Prism Aurora / VFD / Chromatic)
     =================================================================== */
  const ThemeEngine = (() => {
    const presets = {
      aurora: {
        name: '棱镜极光', fullName: '棱镜极光 · Prism Aurora',
        sub: '悬浮光场 · 默认', family: 'aurora', shot: 'assets/theme-aurora.webp',
        bg: '#05060d', card: '#0e111d', raised: '#15192b', fg: '#f5f7ff', muted: '#939cbe',
        accent: '#a98bff', signal: '#48f5d6', take: '#ffb85c', wave: '#495273',
        spectrum: ['#060711', '#1b1138', '#331d66', '#215ea8', '#1fb8cf', '#48f5d6', '#e058b8', '#f5c79e', '#fff5d6']
      },
      vfd: {
        name: '荧光示波台 · 钛金', fullName: '荧光示波台 · VFD Titanium（钛金暗夜）',
        sub: '硬件机架 · 双机身', family: 'vfd', shot: 'assets/theme-vfd-titanium.webp',
        bg: '#15171d', card: '#1e2129', raised: '#262a34', fg: '#eceef4', muted: '#929aaf',
        accent: '#ff703d', signal: '#00f5d4', take: '#ffb703', wave: '#4a5366',
        spectrum: ['#06080c', '#081b1e', '#0a3335', '#007a6f', '#00c4ab', '#00f5d4', '#ffb703', '#ff5a1f', '#ffd8b0']
      },
      'vfd-ceramic': {
        name: '荧光示波台 · 陶瓷银', fullName: '荧光示波台 · VFD Titanium（博朗陶瓷银）',
        sub: '硬件机架 · 陶瓷银', family: 'vfd', light: true, shot: 'assets/theme-vfd-ceramic.webp',
        bg: '#dfded8', card: '#f3f2ed', raised: '#e5e4dd', fg: '#16171a', muted: '#545861',
        accent: '#c93c0a', signal: '#00746a', take: '#9f5800', wave: '#9c9b93',
        spectrum: ['#080b10', '#0a2628', '#005e56', '#00a896', '#00f5d4', '#ffb703', '#ff5a1f', '#ffd4a3', '#fff4e0']
      },
      chromatic: {
        name: '流体画廊 · 宣白', fullName: '流体画廊 · Chromatic（昼光宣白）',
        sub: '十二音联觉 · 昼夜双境', family: 'chromatic', light: true, shot: 'assets/theme-chromatic-day.webp',
        bg: '#f4f1ea', card: '#faf8f3', raised: '#ece7dc', fg: '#161514', muted: '#5e5850',
        accent: '#6d28d9', signal: '#0f766e', take: '#c8373e', wave: '#b5afa3',
        spectrum: ['#f5f1e8', '#e6def4', '#c9d7f5', '#a8dfd8', '#79c2b8', '#7c3aed', '#d97706', '#e5484d', '#581c87']
      },
      'chromatic-velvet': {
        name: '流体画廊 · 夜幕', fullName: '流体画廊 · Chromatic（丝绒夜幕）',
        sub: '十二音联觉 · 丝绒夜幕', family: 'chromatic', shot: 'assets/theme-chromatic-velvet.webp',
        bg: '#0e0d12', card: '#1b1924', raised: '#242130', fg: '#f4f1ea', muted: '#a59eb8',
        accent: '#b47aff', signal: '#2dd4bf', take: '#ff5c77', wave: '#504a63',
        spectrum: ['#121118', '#251c3d', '#3e2d6e', '#2d5794', '#16879c', '#2dd4bf', '#a855f7', '#ff5c77', '#ffe2e8']
      }
    };
    const baseNames = ['aurora', 'vfd', 'chromatic'];
    const order = ['aurora', 'vfd', 'vfd-ceramic', 'chromatic', 'chromatic-velvet'];
    const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const hex = vals => '#' + vals.map(x => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, '0')).join('');
    const mix = (a, b, f) => {
      const t = rgb(b);
      return hex(rgb(a).map((x, i) => x + (t[i] - x) * f));
    };
    const lum = c => {
      const [r, g, b] = rgb(c).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const x = lum(a) + 0.05, y = lum(b) + 0.05;
      return Math.max(x, y) / Math.min(x, y);
    };
    const valid = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
    const readable = (color, bg, fg, min) => {
      for (let i = 0; i <= 20; i++) {
        const cand = mix(color, fg, i / 20);
        if (ratio(cand, bg) >= min) return cand;
      }
      return fg;
    };
    function palette(id, customPitch = null) {
      const p = presets[id] || presets.aurora;
      const { accent, signal, fg, bg, card, take, light = false } = p;
      const pitch = valid(customPitch) ? readable(customPitch, card, fg, 4.5) : signal;
      const onAccent = light ? '#ffffff' : (ratio(accent, '#090814') >= 4.5 ? '#090814' : '#ffffff');
      const keyBlack = mix('#0a0b11', accent, 0.08);
      return {
        ...p, id, light, pitch, onAccent, black: '#000000', white: '#ffffff',
        line: mix(card, fg, 0.2),
        border: mix(card, fg, 0.13),
        secondary: mix(fg, card, 0.2),
        hover: mix(card, fg, 0.09),
        selected: mix(card, accent, 0.19),
        accentHover: mix(accent, fg, 0.1),
        accentSoft: mix(accent, light ? '#000000' : fg, 0.18),
        accentDeep: mix(accent, light ? '#00103c' : bg, 0.32),
        danger: light ? '#b32c48' : '#ffa1b0',
        grid: light ? '#fbfaf6' : mix(card, bg, 0.15),
        gridAlt: light ? '#f0ece3' : mix(card, bg, 0.72),
        keyWhite: mix('#ffffff', accent, 0.08),
        keyEdge: mix('#b9c2cf', accent, 0.14),
        keyBlack,
        keyShade: mix(keyBlack, accent, 0.13),
        movieGlow: mix(bg, accent, 0.16),
        movieFade: mix(bg, signal, 0.12),
        block: mix(card, accent, light ? 0.24 : 0.48),
        blockActive: mix(card, accent, light ? 0.40 : 0.68),
        adjusted: valid(customPitch) && pitch.toLowerCase() !== customPitch.toLowerCase(),
        contrast: ratio(pitch, card)
      };
    }

    let siteMode = 'aurora', previewMode = 'aurora', pitchColor = null;
    let current = palette(siteMode, pitchColor);
    let preview = palette(previewMode, pitchColor);

    function applySite(id, custom = pitchColor) {
      siteMode = order.includes(id) ? id : 'aurora';
      pitchColor = valid(custom) ? custom : null;
      current = palette(siteMode, pitchColor);
      const root = document.documentElement;
      for (const [k, v] of Object.entries(current)) {
        if (valid(v)) root.style.setProperty('--' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()), v);
      }
      root.dataset.theme = siteMode;
      root.style.colorScheme = current.light ? 'light' : 'dark';
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = current.bg;
      if ($('headerThemeLabel')) $('headerThemeLabel').textContent = current.name;
      document.querySelectorAll('[data-set-theme]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.setTheme === siteMode)));
      document.querySelectorAll('[data-ap-theme]').forEach(b => {
        const match = b.dataset.apTheme === siteMode || (b.dataset.apTheme === current.family && !order.includes(b.dataset.apTheme));
        b.setAttribute('aria-pressed', String(b.dataset.apTheme === current.family || b.dataset.apTheme === siteMode));
      });
      if ($('wsApHex')) $('wsApHex').textContent = current.pitch.toUpperCase();
      if ($('wsApColor')) $('wsApColor').value = pitchColor || current.pitch;
      syncLabels();
      window.dispatchEvent(new Event('phonalyze-theme'));
    }

    function setPreview(id, syncSite = false) {
      previewMode = order.includes(id) ? id : 'aurora';
      preview = palette(previewMode, pitchColor);
      document.querySelectorAll('[data-theme-card]').forEach(c => {
        const on = c.dataset.themeCard === preview.family;
        c.classList.toggle('is-active', on);
        c.setAttribute('aria-checked', String(on));
      });
      document.querySelectorAll('[data-variant]').forEach(v => {
        const fam = presets[v.dataset.variant]?.family;
        if (fam === preview.family) v.classList.toggle('is-on', v.dataset.variant === previewMode);
      });
      if ($('vfdCardThumb') && preview.family === 'vfd') $('vfdCardThumb').src = preview.shot;
      if ($('chromaticCardThumb') && preview.family === 'chromatic') $('chromaticCardThumb').src = preview.shot;
      const shotImg = $('tpShotImg'), wrap = $('tpPreviewWrap');
      if (shotImg && shotImg.getAttribute('src') !== preview.shot) {
        wrap?.classList.add('switching');
        setTimeout(() => {
          shotImg.src = preview.shot;
          shotImg.alt = `${preview.fullName} 高清桌面原型`;
          wrap?.classList.remove('switching');
        }, 110);
      }
      if (syncSite) applySite(previewMode, pitchColor);
      syncLabels();
      drawThemePreview();
    }

    function syncLabels() {
      if ($('tpThemeName')) $('tpThemeName').textContent = preview.fullName;
      if ($('tpThemeDesc')) {
        $('tpThemeDesc').textContent = previewMode === siteMode
          ? 'Phonalyze 2.0 · 已同步至全站、工作台与频谱渲染管线'
          : '轮播预览中 · 点击任一主题卡即可同步至全站';
      }
      if ($('tpContrastBadge')) $('tpContrastBadge').textContent = `对比度 ${preview.contrast.toFixed(1)}∶1`;
      if ($('tpPitchHex')) {
        $('tpPitchHex').textContent = pitchColor
          ? `${preview.pitch.toUpperCase()}${preview.adjusted ? ' · 已自动校准亮度' : ' · 自定义色'}`
          : `${preview.pitch.toUpperCase()} · 跟随主题`;
      }
    }

    function resolve(choice) {
      return !choice || choice === 'follow' ? current : palette(choice, null);
    }

    return {
      baseNames, order, presets, palette, resolve, applySite, setPreview,
      get current() { return current; },
      get preview() { return preview; },
      get siteMode() { return siteMode; },
      get previewMode() { return previewMode; },
      get pitchColor() { return pitchColor; }
    };
  })();

  /* ===================================================================
     2. AUTHENTIC 《暮色回声》 SVG COVER & APPEARANCE POPOVER THUMBNAILS
     =================================================================== */
  let demoCoverImage = null;
  function buildCoverSvg() {
    let seed = 8;
    const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    let stars = '', ranges = '', reflections = '';
    for (let j = 0; j < 85; j++) {
      stars += `<circle cx="${(rand() * 180).toFixed(1)}" cy="${(rand() * 82).toFixed(1)}" r="${(rand() * 0.72 + 0.25).toFixed(2)}" opacity="${(rand() * 0.75 + 0.2).toFixed(2)}" fill="#fff"/>`;
    }
    ['#9c6fbb', '#805db1', '#503e85', '#312761', '#1e1a44'].forEach((fill, i) => {
      const lake = i > 2;
      let y = 0, d = 'M0 180';
      for (let x = 0; x <= 180; x += 2) {
        y = y * 0.94 + (rand() - 0.5) * 2.4;
        const height = (lake ? 157 : 101) + i * 3 - (lake ? 0.78 : 0.46) * Math.abs(84 - x) + 9 * Math.sin(x * 0.064 + i * 1.84) + y;
        d += ` L${x} ${height.toFixed(1)}`;
      }
      ranges += `<path fill="${fill}" d="${d} V180Z"/>`;
      if (i === 2) ranges += '<rect y="110" width="180" height="70" fill="url(#dLake)"/>';
    });
    for (let j = 0; j < 105; j++) {
      const y = 111 + rand() * 55;
      reflections += `<rect x="${(88 + (rand() - 0.5) * (y - 95) - 8).toFixed(1)}" y="${y.toFixed(1)}" width="${(rand() * 18).toFixed(1)}" height="1.2" opacity="${(rand() * 0.65).toFixed(2)}" fill="#fff3ce"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180"><defs>
      <linearGradient id="dSky" x2="0" y2="1"><stop stop-color="#393088"/><stop offset=".27" stop-color="#8968d7"/><stop offset=".44" stop-color="#f19ac2"/><stop offset=".6" stop-color="#ffcf93"/></linearGradient>
      <linearGradient id="dLake" x2="0" y2="1"><stop stop-color="#f4a0c1"/><stop offset="1" stop-color="#543596"/></linearGradient>
      <radialGradient id="dSun"><stop stop-color="#ffef99"/><stop offset="1" stop-color="#ff9da2" stop-opacity="0"/></radialGradient>
    </defs><rect fill="url(#dSky)" width="180" height="180"/>${stars}
    <path stroke="#ffebff" stroke-width="1.6" d="M123 21l-17 10M39 33v8m-4-4h8"/>
    <circle cx="90" cy="78" r="59" fill="url(#dSun)"/><circle cx="90" cy="78" r="15" fill="#fff1ca"/>
    ${ranges}${reflections}</svg>`;
  }

  function initCoverAndAppearancePop() {
    const svg = buildCoverSvg();
    if ($('demoCover')) $('demoCover').innerHTML = svg;
    const img = new Image();
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    img.onload = () => { demoCoverImage = img; };

    // SVG thumbnails for the 3 upcoming flagship themes
    const grid = $('wsApChoices');
    if (grid) {
      for (const id of ThemeEngine.baseNames) {
        const p = ThemeEngine.palette(id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ph-ap-card';
        btn.dataset.apTheme = id;
        btn.setAttribute('aria-pressed', String(id === 'aurora'));
        btn.innerHTML = `<svg viewBox="0 0 150 58" aria-hidden="true" fill="none">
          <rect width="150" height="58" fill="${p.grid}"/>
          <path d="M0 14H150M0 29H150M0 44H150M45 0V58M105 0V58" stroke="${p.line}" opacity=".55"/>
          <path d="M10 39H38M47 28H68M77 18H104M113 32H140" stroke="${p.accent}" stroke-width="8" stroke-linecap="round" opacity=".58"/>
          <path d="M7 41Q12 36 18 39T32 39Q40 41 45 29T55 28H66Q70 29 76 19T88 18H103Q107 18 112 31T120 32H142" stroke="${p.pitch}" stroke-width="2" stroke-linecap="round"/>
          <path d="M87 0V58" stroke="${p.fg}" opacity=".8"/>
          <circle cx="87" cy="18" r="3" fill="${p.pitch}" stroke="${p.fg}"/>
        </svg><span><b>${p.name.split(' · ')[0]}</b><small>${p.sub}</small><i class="ck" aria-hidden="true">✓</i></span>`;
        grid.append(btn);
      }
    }
  }

  /* ===================================================================
     3. AUTHENTIC 《暮色回声》 SCORE, STATS, DSP SYNTH & MULTIRES STFT
     =================================================================== */
  const DEMO = (() => {
    const sampleRate = 24000, hop = 0.01, beat = 0.8, bar = 4 * beat;
    const duration = 17 * bar; // 54.40 s
    const tau = Math.PI * 2;
    const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
    const melody = [
      [0,0, 1.6,64, 2.9,67, 4,69, 6.45,67, 7.2,0],
      [0,71, 1.5,69, 2.55,67, 4.35,64, 5.5,62, 6.7,0],
      [0,60, 0.9,64, 2,67, 4.2,64, 5.1,62, 5.9,64, 7.1,0, 7.6,67],
      [0.6,69, 2.55,72, 3.65,71, 4.4,69, 7.5,0],
      [0.15,65, 1.55,64, 2.4,62, 4.1,60, 4.95,62, 6.4,0, 7,65],
      [0,67, 1.9,69, 2.95,67, 4.55,64, 5.65,62, 7.25,0],
      [0,64, 1,67, 2.6,71, 4.1,72, 6.1,71],
      [0,69, 1.45,67, 2.3,64, 4.4,59, 6.6,0],
      [0.5,64, 1.45,67, 2.6,69, 4.2,72, 5.55,74, 6.45,72],
      [0,71, 1.6,69, 2.6,67, 4.6,64, 5.55,62, 6.65,0, 7.4,67],
      [0.35,69, 1.15,71, 2.15,76, 4.65,74, 5.95,71, 7.1,0, 7.6,67],
      [0.6,69, 2.6,72, 3.7,71, 4.5,69, 7.35,0],
      [0,74, 1.45,72, 2.6,69, 4.05,65, 5.55,67, 6.65,69],
      [0,71, 1.9,69, 2.9,67, 4.5,62, 6,64, 7.1,0],
      [0,64, 1.55,67, 2.6,71, 4.1,74, 5.8,71, 6.7,67, 7.5,0],
      [0,72, 1.5,71, 2.55,67, 3.75,69, 7.9,0]
    ];
    const events = [];
    melody.forEach((line, b) => {
      for (let i = 0; i < line.length; i += 2) {
        events.push({ at: b * bar + line[i] * beat / 2, midi: line[i + 1] });
      }
    });

    const blocks = [];
    for (let i = 0; i < events.length - 1; i++) {
      const ev = events[i];
      if (!ev.midi) continue;
      const end = events[i + 1].at;
      const dur = end - ev.at;
      const h = Math.sin(i * 12.9898) * 43758.5453;
      const frac = h - Math.floor(h);
      const conf = dur < 0.34 ? Math.round(44 + frac * 32) : dur < 0.52 ? Math.round(72 + frac * 20) : Math.round(90 + frac * 10);
      blocks.push({ start: ev.at, end, dur, midi: ev.midi, conf, name: midiToName(ev.midi) });
    }

    const totalFrames = Math.round(duration / hop);
    const frames = new Array(totalFrames);
    const gainEnv = new Float32Array(totalFrames);
    let n = 0, bIdx = 0;
    for (let i = 0; i < totalFrames; i++) {
      const time = i * hop;
      while (events[n + 1]?.at <= time) n++;
      while (blocks[bIdx + 1] && blocks[bIdx].end <= time) bIdx++;
      const { at, midi } = events[n];
      if (!midi || n >= events.length - 1) {
        frames[i] = { t: time, midi: 0, hz: 0, takeMidi: 0, conf: 0, blockConf: 0 };
        continue;
      }
      const prev = events[n - 1]?.midi || 0;
      const next = events[n + 1]?.midi || 0;
      const age = time - at, left = events[n + 1].at - time;
      const glide = interval => 0.089 + 0.018 * Math.abs(interval);
      let pitch = midi;
      if (!prev) pitch -= (0.7 + 0.55 * Math.cos(n)) * smooth(1 - age / 0.135);
      else pitch += (prev - midi) * (1 - smooth(0.55 + age / glide(prev - midi)));
      if (!next) pitch -= 0.42 * smooth(1 - left / 0.113);
      else pitch += (next - midi) * smooth(0.55 - left / glide(next - midi));
      const wobble = tau * 5.18 * time + 0.53 * Math.sin(4.8 * time);
      pitch += (0.045 + 0.13 * smooth((age - 0.09) / 0.35)) * Math.sin(wobble)
        + 0.055 * Math.cos(time * 14.1) + 0.019 * Math.sin(time * 47.2)
        + 0.12 * Math.sin(23 * age) * Math.exp(-6 * age);
      const attack = prev ? 0.79 + 0.21 * smooth(age / 0.09) : smooth(age / 0.102);
      const release = next ? 0.79 + 0.21 * smooth(left / 0.08) : smooth(left / 0.14);
      gainEnv[i] = attack * release * (0.234 + 0.021 * Math.sin(3.5 * time)
        + 0.009 * Math.sin(wobble) + 0.021 * Math.sin(1.1 * n));
      const drift = 0.33 * Math.sin(time * 1.45) + 0.23 * Math.cos(time * 2.9 + 0.7) + 0.13 * Math.sin(time * 6.4);
      const blk = blocks[bIdx] && time >= blocks[bIdx].start && time < blocks[bIdx].end ? blocks[bIdx] : null;
      frames[i] = { t: time, midi: pitch, hz: midiToFreq(pitch), takeMidi: pitch + drift, conf: blk ? blk.conf : 92, blockConf: blk ? blk.conf : 0 };
    }

    // Compute real statistics for Insights view & Duet banner
    let within50 = 0, centSum = 0, validPairs = 0;
    const noteSeconds = new Map();
    const centBins = new Float32Array(41); // -50..+50 step 2.5 ct
    let voicedFrames = 0;
    for (let i = 0; i < totalFrames; i++) {
      const f = frames[i];
      if (!f.midi) continue;
      voicedFrames++;
      const near = Math.round(f.midi);
      noteSeconds.set(near, (noteSeconds.get(near) || 0) + hop);
      const ct = (f.midi - near) * 100;
      const bin = clamp(Math.round((ct + 50) / 2.5), 0, 40);
      centBins[bin]++;
      const diff = Math.abs((f.takeMidi - f.midi) * 100);
      validPairs++;
      centSum += diff;
      if (diff <= 50) within50++;
    }
    const voicedSec = voicedFrames * hop;
    const longestBlock = blocks.reduce((best, b) => (!best || b.dur > best.dur ? b : best), null);
    const noteBestAt = new Map();
    for (const b of blocks) {
      const cur = noteBestAt.get(b.midi);
      if (!cur || b.dur > cur.dur) noteBestAt.set(b.midi, b);
    }
    const minNote = 59, maxNote = 76; // B3..E5
    // 5th-95th percentile range
    let acc = 0, mainLow = minNote, mainHigh = maxNote;
    for (let m = minNote; m <= maxNote; m++) {
      const s = noteSeconds.get(m) || 0;
      if (acc / voicedSec < 0.05 && (acc + s) / voicedSec >= 0.05) mainLow = m;
      acc += s;
      if (acc / voicedSec >= 0.95 && mainHigh === maxNote) mainHigh = m;
    }
    const rankedNotes = [...noteSeconds.entries()]
      .filter(([m]) => m >= minNote && m <= maxNote)
      .sort((a, b) => b[1] - a[1]);

    const duetStats = {
      accuracy: Math.round(within50 / Math.max(1, validPairs) * 100),
      avgCent: Math.round(centSum / Math.max(1, validPairs))
    };

    const waveBins = Array.from({ length: 210 }, (_, i) => {
      const t = (i / 210) * duration;
      const fr = frames[Math.min(totalFrames - 1, Math.floor(t / hop))];
      const beatPulse = 0.22 + 0.17 * Math.abs(Math.sin(Math.PI * t / beat));
      const lead = fr.midi ? 0.44 + 0.34 * Math.abs(Math.sin(t * 4.2 + i * 0.23)) : 0.07;
      return clamp(beatPulse + lead * (t < 51 ? 0.86 : 0.24), 0.06, 0.96);
    });

    const lyrics = [
      ['风过长堤',640,1160,1600,2580],
      ['吹薄了晚霞',3200,3800,4220,4940,5400],
      ['我把你的名字',6400,6760,7200,8080,8440,8760],
      ['唱给月亮听',9440,9840,10620,11060,11360],
      ['汽笛响两声',12860,13420,13760,14440,14780],
      ['小船慢慢远行',15600,16000,16760,17180,17820,18260],
      ['对岸有扇窗',19200,19600,20240,20840,21640],
      ['亮到天明',22400,22980,23320,24160],
      ['晚风啊请慢些',25800,26180,26640,27280,27820,28180],
      ['让回声停靠',28800,29440,29840,30640,31020],
      ['在那一座小桥',31760,32140,32460,32860,33860,34380],
      ['等你来听潮',35040,35440,36240,36680,37000],
      ['我把你的名字',38400,38980,39440,40020,40620,41060],
      ['唱给月亮听',41600,42360,42760,43400,44000],
      ['湖面漾起星星',44800,45420,45840,46440,47120,47480],
      ['一闪一明',48000,48600,49020,49500]
    ].map(([text, ...times]) => ({ text, start: times[0] / 1000, times: times.map(x => x / 1000) }));

    // Asynchronous full 24 kHz DSP synthesis (verbatim from demo.js) + 3-band STFT spectrogram!
    let pcmMix = null, pcmVoice = null, spectrogram = null;
    function synthesizeAsync(onReady) {
      setTimeout(() => {
        const stride = Math.round(hop * sampleRate);
        const samples = new Float32Array(Math.round(17 * bar * sampleRate));
        let seed = 15437;
        const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648);
        const reed = new Float32Array(8192);
        for (let i = 0; i < 8192; i++) {
          const p = tau * i / 8192;
          reed[i] = Math.sin(p) + 0.25 * Math.sin(2 * p + 0.4) + 0.13 * Math.sin(3 * p)
            + 0.063 * Math.sin(4 * p) + 0.036 * Math.sin(5 * p + 0.7);
        }
        let phase = 0, air = 0;
        for (let i = 0; i < frames.length - 1; i++) {
          const f = frames[i].hz || frames[i + 1].hz;
          if (!f) continue;
          const delta = ((frames[i + 1].hz || f) - f) / stride;
          const swell = (gainEnv[i + 1] - gainEnv[i]) / stride;
          for (let j = 0; j < stride; j++) {
            phase += (f + j * delta) * 8192 / sampleRate;
            air += 0.29 * (noise() - air);
            samples[i * stride + j] = (gainEnv[i] + j * swell) * (reed[phase & 8191] + air * 0.033);
          }
        }
        const voice = samples.slice();
        // Soft electric piano
        const chords = [
          [41,57,60,64,67], [43,55,59,62,69], [40,55,59,62,64], [45,55,59,60,64],
          [38,53,57,60,64], [43,52,57,59,62], [36,52,55,59,62], [40,52,57,59,62]
        ];
        const sine = Float32Array.from({ length: 8192 }, (_, i) => Math.sin(tau * i / 8192));
        const strike = (at, m, level, len, bass = false) => {
          const st = Math.round(at * sampleRate), cnt = Math.round(len * sampleRate);
          const spd = midiToFreq(m) * 8192 / sampleRate;
          const dec = Math.exp(-(bass ? 0.67 : 1.17) / sampleRate);
          const tint = Math.exp(-4.6 / sampleRate);
          let fund = level, bell = bass ? 0.09 : 0.46;
          for (let i = 0; i < cnt && st + i < samples.length; i++) {
            const p = i * spd;
            const w = sine[p & 8191] + (0.19 + bell) * sine[(p * 2.003) & 8191]
              + 0.12 * sine[(p * 3.007) & 8191] + bell * 0.52 * sine[(p * 4.035) & 8191];
            samples[st + i] += w * fund * Math.min(1, i / 280, (cnt - i) / 6500);
            fund *= dec; bell *= tint;
          }
        };
        for (let b = 0; b < 16; b++) {
          const ch = chords[b === 14 ? 2 : b === 15 ? 3 : b % 8];
          const t = b * bar;
          strike(t, ch[0], 0.17, b === 15 ? 4.5 : bar, true);
          for (let k = 1; k < 5; k++) strike(t + 0.031 * k, ch[k], 0.059, 3.7);
          strike(t + 1.55 * beat, ch[2] + 12, 0.032, 2.6);
          strike(t + 2 * beat, ch[4], 0.043, 2.8);
          strike(t + 2.54 * beat, ch[1] + 12, 0.034, 2.7);
          if (b < 15) strike(t + 3.04 * beat, ch[3], 0.037, 2.3);
          if (b >= 4 && b < 15) strike(t + 2.53 * beat, ch[0] + 12, 0.085, 1.03, true);
        }
        // Damped FDN reverb + subtle percussion
        const wet = new Float32Array(samples.length);
        const echo = Math.round(0.75 * beat * sampleRate);
        for (let i = echo; i < samples.length; i++) wet[i] = samples[i - echo] * 0.15;
        const delay = new Float32Array(1193);
        for (const size of [727, 1013]) {
          delay.fill(0);
          let st = 0, j = 0;
          for (let i = 0; i < samples.length; i++) {
            st += 0.66 * (delay[j] - st);
            delay[j] = samples[i] * 0.06 + st * 0.78;
            wet[i] += st;
            if (++j === size) j = 0;
          }
        }
        for (let i = 0; i < samples.length; i++) samples[i] += wet[i];
        let peak = 0;
        for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
        const sc = 0.9 / (peak || 1);
        for (let i = 0; i < samples.length; i++) {
          const lv = sc * smooth((samples.length - i) / sampleRate);
          samples[i] *= lv;
          voice[i] *= lv;
        }
        pcmMix = samples;
        pcmVoice = voice;
        spectrogram = createMultiresSpectrogram(voice, sampleRate);
        if (onReady) onReady();
      }, 24);
    }

    function frameAt(t) {
      return frames[clamp(Math.round(t / hop), 0, totalFrames - 1)];
    }

    return {
      sampleRate, hop, beat, bar, duration, blocks, frames, waveBins, lyrics,
      minNote, maxNote, mainLow, mainHigh, voicedSec, longestBlock, noteSeconds,
      noteBestAt, rankedNotes, centBins, duetStats, frameAt, synthesizeAsync,
      get pcmMix() { return pcmMix; },
      get pcmVoice() { return pcmVoice; },
      get spectrogram() { return spectrogram; }
    };
  })();

  /* ===================================================================
     4. REAL 3-BAND MULTIRESOLUTION STFT SPECTROGRAM (spectrogram.js)
     =================================================================== */
  function createMultiresSpectrogram(samples, sampleRate) {
    const N = 256, ROWS = 180, COLS = 128, tau = Math.PI * 2;
    const hann = Float32Array.from({ length: N }, (_, i) => (1 - Math.cos(tau * i / N)) * 2 / N);
    const cosine = Float32Array.from({ length: N / 2 }, (_, i) => Math.cos(tau * i / N));
    const sine = Float32Array.from({ length: N / 2 }, (_, i) => -Math.sin(tau * i / N));
    const reverse = new Uint8Array(N);
    for (let i = 1; i < N; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) << 7);

    function transform(frame, re, im) {
      im.fill(0);
      for (let i = 0; i < N; i++) re[reverse[i]] = frame[i] * hann[i];
      for (let half = 1; half < N; half *= 2) {
        const step = N / (2 * half);
        for (let i = 0; i < N; i += half * 2) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const z = j + half;
            const r = re[z] * cosine[k] - im[z] * sine[k];
            const s = re[z] * sine[k] + im[z] * cosine[k];
            re[z] = re[j] - r; im[z] = im[j] - s;
            re[j] += r; im[j] += s;
          }
        }
      }
      for (let i = 0; i <= N / 2; i++) re[i] = re[i] ** 2 + im[i] ** 2;
    }

    const lowpass = stride => {
      if (stride === 1) return [1];
      const rad = 4 * stride;
      return Float32Array.from({ length: 2 * rad + 1 }, (_, i) => {
        const t = Math.PI * (i - rad) / stride;
        return (t ? Math.sin(t) / t : 1) * (1 + Math.cos(t / 4)) / (2 * stride);
      });
    };

    let lastPal = '';
    const rgbaLut = new Uint8ClampedArray(256 * 4);
    const rgb32 = new Uint32Array(rgbaLut.buffer);
    const cache = new Map();

    function recolor(stops) {
      const key = stops.join('');
      if (key === lastPal) return;
      lastPal = key;
      cache.clear();
      const cols = stops.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
      for (let i = 0; i < 256; i++) {
        const pos = i * (cols.length - 1) / 255;
        const j = Math.min(cols.length - 2, Math.floor(pos));
        for (let k = 0; k < 3; k++) rgbaLut[i * 4 + k] = cols[j][k] + (cols[j + 1][k] - cols[j][k]) * (pos - j);
        rgbaLut[i * 4 + 3] = 255;
      }
    }

    const duration = samples.length / sampleRate;
    let peak = 0;
    for (let i = 0; i < samples.length; i += 256) peak = Math.max(peak, Math.abs(samples[i]));
    const gainDb = Math.max(0, Math.min(24, 20 * Math.log10(0.6 / (peak || 1))));
    const bands = [1500, 4200, 11000].map(rate => {
      const stride = Math.max(1, Math.floor(sampleRate / rate));
      return { stride, taps: lowpass(stride), rows: [] };
    });
    for (let y = 0; y < ROWS; y++) {
      const hz = 4096 * (65 / 4096) ** ((y + 0.5) / ROWS);
      const mid = clamp((hz - 340) / 160, 0, 1);
      const high = clamp((hz - 1020) / 420, 0, 1);
      [1 - mid, mid - high, high].forEach((weight, i) => {
        const pos = hz * N * bands[i].stride / sampleRate;
        if (weight > 0 && pos < N / 2) {
          const bin = Math.floor(pos);
          bands[i].rows.push({ y, bin, fraction: pos - bin, weight });
        }
      });
    }
    const re = new Float32Array(N), im = new Float32Array(N);
    const power = new Float32Array(COLS * ROWS);

    function tile(index, density) {
      const key = `${density}:${index}`;
      if (cache.has(key)) return cache.get(key);
      const cv = document.createElement('canvas');
      cv.width = COLS; cv.height = ROWS;
      const c = cv.getContext('2d');
      const img = c.createImageData(COLS, ROWS);
      const out = new Uint32Array(img.data.buffer);
      power.fill(0);
      for (const { stride, taps, rows } of bands) {
        const hopS = sampleRate / (stride * density);
        const start = (index * COLS + 0.5) * hopS;
        const frame = new Float32Array(N);
        for (let x = 0; x < COLS; x++) {
          const offset = Math.round(start + x * hopS) - N / 2;
          for (let j = 0; j < N; j++) {
            const idx = (offset + j) * stride - (taps.length >> 1);
            let v = 0;
            const end = Math.min(taps.length, samples.length - idx);
            for (let k = Math.max(0, -idx); k < end; k++) v += samples[idx + k] * taps[k];
            frame[j] = v;
          }
          transform(frame, re, im);
          for (const row of rows) {
            const a = re[row.bin], b = re[row.bin + 1];
            power[row.y * COLS + x] += (a + (b - a) * row.fraction) * row.weight;
          }
        }
      }
      for (let i = 0; i < out.length; i++) {
        const db = 10 * Math.log10(power[i] + 1e-12) + gainDb;
        out[i] = rgb32[clamp(Math.round((db + 68) * 255 / 58), 0, 255)];
      }
      c.putImageData(img, 0, 0);
      cache.set(key, cv);
      if (cache.size > 28) cache.delete(cache.keys().next().value);
      return cv;
    }

    return {
      draw(ctx, x, y, width, height, startSec, endSec, stops) {
        recolor(stops);
        const span = endSec - startSec;
        if (span <= 0 || width <= 0 || height <= 0) return;
        ctx.save();
        ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
        ctx.fillStyle = stops[0];
        ctx.fillRect(x, y, width, height);
        const st = Math.max(0, startSec), en = Math.min(duration, endSec);
        if (en > st) {
          const density = clamp(2 ** Math.round(Math.log2(Math.min(width, 1200) / span)), 16, 128);
          const first = Math.floor(st * density / COLS);
          const last = Math.ceil(en * density / COLS);
          const tileDur = COLS / density;
          for (let idx = first; idx < last; idx++) {
            const tx = x + ((idx * tileDur - startSec) / span) * width;
            const tw = (tileDur / span) * width + 0.6;
            ctx.drawImage(tile(idx, density), tx, y, tw, height);
          }
        }
        ctx.restore();
      }
    };
  }

  /* ===================================================================
     5. REAL SAMPLE-ACCURATE WEB AUDIO ENGINE + LIVE MIC PITCH TRACKER
     =================================================================== */
  const AudioEngine = (() => {
    let ctx = null, master = null, vocalGain = null, backingGain = null;
    let voiceBuf = null, backingBuf = null, vNode = null, bNode = null;
    let startedAt = 0, offsetSec = 0, active = false;
    let volume = 0.7, stem = 'mix';

    // Live microphone pitch detector state
    let micStream = null, micAnalyser = null, micBuf = null, micActive = false;

    function ensure() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = volume * 0.85;
        master.connect(ctx.destination);
        vocalGain = ctx.createGain();
        backingGain = ctx.createGain();
        vocalGain.connect(master);
        backingGain.connect(master);
        applyStem();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      if (!voiceBuf && DEMO.pcmMix && DEMO.pcmVoice) {
        const len = DEMO.pcmMix.length;
        voiceBuf = ctx.createBuffer(1, len, DEMO.sampleRate);
        backingBuf = ctx.createBuffer(1, len, DEMO.sampleRate);
        voiceBuf.getChannelData(0).set(DEMO.pcmVoice);
        const back = backingBuf.getChannelData(0);
        for (let i = 0; i < len; i++) back[i] = DEMO.pcmMix[i] - DEMO.pcmVoice[i];
      }
      return true;
    }

    function applyStem() {
      if (!ctx || !vocalGain) return;
      const now = ctx.currentTime;
      vocalGain.gain.setTargetAtTime(stem === 'backing' ? 0 : 1, now, 0.02);
      backingGain.gain.setTargetAtTime(stem === 'vocal' ? 0 : 1, now, 0.02);
    }

    function stopNodes() {
      for (const n of [vNode, bNode]) {
        if (n) { try { n.stop(); n.disconnect(); } catch {} }
      }
      vNode = bNode = null;
      active = false;
    }

    function startAt(sec) {
      if (!ensure()) return;
      stopNodes();
      offsetSec = clamp(sec, 0, DEMO.duration - 0.05);
      startedAt = ctx.currentTime;
      active = true;
      if (voiceBuf && backingBuf) {
        vNode = ctx.createBufferSource();
        bNode = ctx.createBufferSource();
        vNode.buffer = voiceBuf;
        bNode.buffer = backingBuf;
        vNode.connect(vocalGain);
        bNode.connect(backingGain);
        vNode.start(0, offsetSec);
        bNode.start(0, offsetSec);
      }
    }

    function currentTime() {
      if (!active || !ctx) return offsetSec;
      const t = offsetSec + (ctx.currentTime - startedAt);
      if (t >= DEMO.duration) {
        startAt(0);
        return 0;
      }
      return t;
    }

    function playKey(midi) {
      if (!ensure()) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.value = midiToFreq(midi);
      osc2.frequency.value = midiToFreq(midi) * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.18;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.26, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
      osc.connect(env); osc2.connect(g2); g2.connect(env); env.connect(master);
      osc.start(now); osc2.start(now);
      osc.stop(now + 0.95); osc2.stop(now + 0.95);
    }

    function playTick(accent = false) {
      if (!ensure()) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(accent ? 1320 : 920, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.032);
      env.gain.setValueAtTime(accent ? 0.22 : 0.12, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);
      osc.connect(env); env.connect(master);
      osc.start(now); osc.stop(now + 0.055);
    }

    // YIN-style normalized difference pitch tracker for live microphone mode!
    async function toggleMic() {
      if (micActive) {
        stopMic();
        return false;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        toast('当前浏览器环境不支持麦克风捕获');
        return false;
      }
      try {
        ensure();
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }
        });
        const src = ctx.createMediaStreamSource(micStream);
        micAnalyser = ctx.createAnalyser();
        micAnalyser.fftSize = 2048;
        micBuf = new Float32Array(micAnalyser.fftSize);
        src.connect(micAnalyser);
        micActive = true;
        return true;
      } catch {
        toast('未能启用麦克风权限，可继续体验内置《暮色回声》');
        return false;
      }
    }

    function stopMic() {
      if (micStream) micStream.getTracks().forEach(t => t.stop());
      micStream = null; micAnalyser = null; micActive = false;
    }

    function sampleMicPitch() {
      if (!micActive || !micAnalyser || !ctx) return { hz: 0, conf: 0, rms: 0 };
      micAnalyser.getFloatTimeDomainData(micBuf);
      const n = micBuf.length, sr = ctx.sampleRate;
      let rms = 0;
      for (let i = 0; i < n; i++) rms += micBuf[i] * micBuf[i];
      rms = Math.sqrt(rms / n);
      if (rms < 0.008) return { hz: 0, conf: 0, rms };

      const minLag = Math.max(2, Math.floor(sr / 1250));
      const maxLag = Math.min(n >> 1, Math.ceil(sr / 58));
      const diff = new Float32Array(maxLag + 1);
      let running = 0;
      diff[0] = 1;
      for (let tau = 1; tau <= maxLag; tau++) {
        let s = 0;
        for (let i = 0; i < maxLag; i++) {
          const d = micBuf[i] - micBuf[i + tau];
          s += d * d;
        }
        running += s;
        diff[tau] = running > 0 ? (s * tau) / running : 1;
      }
      let bestTau = -1;
      for (let tau = minLag; tau < maxLag; tau++) {
        if (diff[tau] < 0.18) {
          while (tau + 1 < maxLag && diff[tau + 1] < diff[tau]) tau++;
          bestTau = tau;
          break;
        }
      }
      if (bestTau < 0) {
        let minVal = 1;
        for (let tau = minLag; tau < maxLag; tau++) {
          if (diff[tau] < minVal) { minVal = diff[tau]; bestTau = tau; }
        }
        if (minVal > 0.36) return { hz: 0, conf: 0, rms };
      }
      const y1 = diff[Math.max(1, bestTau - 1)], y2 = diff[bestTau], y3 = diff[Math.min(maxLag, bestTau + 1)];
      const denom = 2 * (2 * y2 - y1 - y3);
      const refined = denom ? bestTau + (y1 - y3) / denom : bestTau;
      const hz = sr / refined;
      const conf = Math.round(clamp((1 - y2) * 100, 35, 99));
      return hz >= 58 && hz <= 1250 ? { hz, conf, rms } : { hz: 0, conf: 0, rms };
    }

    return {
      ensure, startAt, stop: stopNodes, currentTime, playKey, playTick,
      toggleMic, stopMic, sampleMicPitch,
      get isMic() { return micActive; },
      onBufferReady() { if (active) startAt(currentTime()); },
      setVolume(v) {
        volume = clamp(v, 0, 1);
        if (master && ctx) master.gain.setTargetAtTime(volume * 0.85, ctx.currentTime, 0.02);
      },
      setStem(s) { stem = s; applyStem(); }
    };
  })();

  /* ===================================================================
     6. WORKSTATION STATE & 1:1 FAITHFUL PHONALYZE RENDERERS
     =================================================================== */
  const state = {
    view: 'pitch', // 'pitch' | 'stats' | 'video'
    time: 17.95,   // Iconic 《暮色回声》 frame from assets/workspace.png!
    playing: false,
    showCurve: true,
    showBlocks: true,
    showSpec: true,
    showPct: false,
    showDuet: false,
    overview: false,
    minConf: 0,
    hover: null,
    heroVisible: true,
    lastBeatIdx: -1,
    // Video Studio options
    vsAspect: 'wide',
    vsTheme: 'aurora',
    vsLyric: true,
    vsSpec: true,
    vsCover: true,
    vsConf: false,
    // Live mic trail
    micStart: 0,
    micTrail: [],
    liveEnergy: 0
  };

  function fitCanvas(canvas, fixedW = 0, fixedH = 0) {
    if (fixedW && fixedH) {
      if (canvas.width !== fixedW || canvas.height !== fixedH) {
        canvas.width = fixedW;
        canvas.height = fixedH;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return { ctx, w: fixedW, h: fixedH };
    }
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  function rrect(ctx, x, y, w, h, r, fill, stroke = null) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
  }

  /* ---------- 1:1 roll.js Pitch Roll + Natural Piano + Multires STFT ---------- */
  function drawHeroRoll() {
    const canvas = $('heroRollCanvas');
    if (!canvas || state.view !== 'pitch') return;
    const { ctx, w, h } = fitCanvas(canvas);
    const paint = ThemeEngine.current;
    const small = w < 640;
    const keyboard = small ? 28 : 50;
    const left = small ? 58 : 96;
    const ruler = small ? 28 : 33;
    const live = AudioEngine.isMic;
    const specH = (state.showSpec && !live) ? Math.round(clamp((h - ruler) * 0.255, 64, 120)) : 0;
    const bottom = h - specH;
    const lo = 57, hi = 77; // A3..F5 with headroom for 2-line badges
    const row = (bottom - ruler) / (hi - lo + 1);
    const yOf = n => ruler + (hi - n + 0.5) * row;

    const span = live ? 9.0 : state.overview ? DEMO.duration : (small ? 5.6 : 9.2);
    const nowT = live ? (performance.now() - state.micStart) / 1000 : state.time;
    const startT = live ? Math.max(0, nowT - span * 0.88) : state.overview ? 0 : clamp(nowT - span * 0.45, 0, DEMO.duration - span);
    const endT = startT + span;
    const px = (w - left) / span;
    const xOf = sec => left + (sec - startT) * px;

    // Determine currently active note
    let activeMidi = -1, curFr = null;
    if (live) {
      const last = state.micTrail.at(-1);
      if (last && last.midi && nowT - last.t < 0.12) {
        activeMidi = Math.round(last.midi);
        curFr = last;
      }
    } else {
      curFr = DEMO.frameAt(state.time);
      if (curFr && curFr.midi && (state.minConf === 0 || curFr.blockConf >= state.minConf)) {
        activeMidi = Math.round(curFr.midi);
      }
    }

    // 1. Semitone lanes + Active row gradient ribbon + Left Piano & Note Gutter (roll.js piano())
    ctx.save();
    ctx.beginPath(); ctx.rect(0, ruler, w, bottom - ruler); ctx.clip();
    ctx.fillStyle = paint.raised;
    ctx.fillRect(0, ruler, left, bottom - ruler);
    for (let n = lo; n <= hi; n++) {
      const top = Math.round(yOf(n) - row * 0.5);
      ctx.fillStyle = isBlackKey(n) ? paint.gridAlt : paint.grid;
      ctx.fillRect(left, top, w - left, Math.ceil(row));
      ctx.fillStyle = n % 12 === 11 ? paint.line : paint.fg + '08';
      ctx.fillRect(left, top, w - left, 1);
      if (n === activeMidi) {
        const glow = ctx.createLinearGradient(left, 0, w, 0);
        glow.addColorStop(0, paint.accent + '2e');
        glow.addColorStop(0.52, paint.accent + '1c');
        glow.addColorStop(1, paint.accent + '0c');
        ctx.fillStyle = glow;
        ctx.fillRect(left, top, w - left, Math.ceil(row));
        ctx.fillStyle = paint.selected;
        ctx.fillRect(0, top, left, Math.ceil(row));
      }
      if ((n === activeMidi || !isBlackKey(n)) && (row >= 9 || n % 12 === 0 || n === activeMidi)) {
        ctx.fillStyle = n === activeMidi ? paint.accentSoft : n % 12 === 0 ? paint.fg : paint.muted;
        ctx.font = `${n === activeMidi ? 700 : 500} ${small ? 9.5 : 11}px ${getComputedStyle(document.documentElement).getPropertyValue('--num')}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(midiToName(n), keyboard + (left - keyboard) / 2, yOf(n));
      }
    }
    // Natural white keys meeting midway between semitones
    for (let n = lo - 1; n <= hi + 1; n++) {
      if (isBlackKey(n)) continue;
      const t = Math.round(yOf(n) - row * (isBlackKey(n + 1) ? 1 : 0.5));
      const b = Math.round(yOf(n) + row * (isBlackKey(n - 1) ? 1 : 0.5));
      const gr = ctx.createLinearGradient(0, t, keyboard, b);
      gr.addColorStop(0, n === activeMidi ? paint.accentDeep : paint.keyEdge);
      gr.addColorStop(1, n === activeMidi ? paint.accentSoft : paint.keyWhite);
      rrect(ctx, -1, t, keyboard + 1, b - t - 1.1, [0, 2, 2, 0], gr);
    }
    // Beveled black accidentals
    for (let n = lo; n <= hi; n++) {
      if (!isBlackKey(n)) continue;
      const kh = row * 0.91;
      rrect(ctx, -2, yOf(n) - kh / 2, keyboard * 0.64 + 2, kh, [0, 3, 3, 0], n === activeMidi ? paint.accent : paint.keyBlack);
      rrect(ctx, -2, yOf(n) - kh / 2 + 1, keyboard * 0.64, kh * 0.64, 2, n === activeMidi ? paint.accentSoft : paint.keyShade);
    }
    ctx.restore();

    // 2. Real Multiresolution STFT Spectrogram (or analytic fallback during initial 150ms)
    if (specH > 0) {
      if (DEMO.spectrogram) {
        DEMO.spectrogram.draw(ctx, left, bottom, w - left, specH, startT, endT, paint.spectrum);
      } else {
        ctx.fillStyle = paint.spectrum[0];
        ctx.fillRect(left, bottom, w - left, specH);
      }
      ctx.fillStyle = paint.card;
      ctx.fillRect(0, bottom, left, specH);
      ctx.font = `500 ${small ? 9.5 : 10.5}px ${getComputedStyle(document.documentElement).getPropertyValue('--num')}`;
      ctx.fillStyle = paint.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const f of [4096, 1024, 256, 65]) {
        const yy = clamp(h - specH + specH * Math.log(4096 / f) / Math.log(4096 / 65), h - specH + 10, h - 10);
        ctx.fillText(f > 1000 ? `${f / 1024} kHz` : `${f} Hz`, left / 2, yy);
      }
    }

    // 3. Top Millimeter Time Ruler & Vertical Grid Lines (roll.js grid())
    ctx.fillStyle = paint.card;
    ctx.fillRect(0, 0, w, ruler);
    ctx.fillStyle = paint.raised;
    ctx.fillRect(0, 0, left, ruler);
    ctx.fillStyle = paint.muted;
    ctx.font = `500 ${small ? 10 : 11.5}px ${getComputedStyle(document.documentElement).getPropertyValue('--sans')}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('音名', left / 2, ruler / 2);

    const step = [0.5, 1, 2, 5, 10, 15].find(dt => dt * px >= (small ? 56 : 78)) || 10;
    const pillHalf = small ? 28 : 34;
    const stampX = clamp(xOf(nowT), left + pillHalf + 2, w - pillHalf - 2);
    ctx.save();
    ctx.beginPath(); ctx.rect(left, 0, w - left, h); ctx.clip();
    for (let i = Math.floor(startT / step); i <= Math.ceil(endT / step); i++) {
      const t = i * step;
      const xx = Math.round(xOf(t));
      ctx.fillStyle = paint.fg + '10';
      ctx.fillRect(xx, ruler, 1, bottom - ruler);
      if (specH > 0) {
        ctx.fillStyle = paint.fg + '0a';
        ctx.fillRect(xx, bottom, 1, specH);
      }
      if (t >= 0 && xx > left + 20 && xx < w - 20 && Math.abs(xx - stampX) > pillHalf + 22) {
        ctx.fillStyle = paint.muted;
        ctx.font = `500 ${small ? 10 : 11.5}px ${getComputedStyle(document.documentElement).getPropertyValue('--num')}`;
        ctx.fillText(fmtTime(t, false), xx, ruler * 0.42);
      }
      for (let k = 0; k < 10; k++) {
        const len = k === 0 ? 7 : k === 5 ? 5 : 3;
        ctx.fillStyle = k === 0 ? paint.wave : paint.line;
        ctx.fillRect(Math.round(xOf(t + k * step / 10)), ruler - len, 1, len);
      }
    }
    ctx.restore();
    ctx.fillStyle = paint.line;
    ctx.fillRect(0, ruler - 1, w, 1);
    ctx.fillRect(left - 1, 0, 1, h);
    if (specH > 0) ctx.fillRect(0, bottom, w, 1);

    // 4. Note Blocks + Collision-Free Badges + 3-Pass Bloom Pitch Curve (roll.js melody())
    ctx.save();
    ctx.beginPath(); ctx.rect(left, ruler, w - left, bottom - ruler); ctx.clip();

    if (!live && (state.showBlocks || (state.showCurve && state.showPct))) {
      const bh = Math.max(5, row * 0.9);
      const placed = [];
      for (const blk of DEMO.blocks) {
        if (blk.end < startT || blk.start > endT) continue;
        if (blk.conf < state.minConf) continue;
        const l = xOf(blk.start) + 0.7;
        const bw = Math.max(1.5, xOf(blk.end) - l - 0.7);
        const cy = yOf(blk.midi);
        const on = !state.overview && state.time >= blk.start && state.time < blk.end;
        if (state.showBlocks) {
          const gr = ctx.createLinearGradient(0, cy - bh / 2, 0, cy + bh / 2);
          gr.addColorStop(0, on ? paint.accent : paint.blockActive);
          gr.addColorStop(0.4, on ? paint.blockActive : paint.block);
          gr.addColorStop(1, on ? paint.block : paint.block + '96');
          rrect(ctx, l, cy - bh / 2, bw, bh, Math.min(4, row / 4), gr, on ? paint.accentSoft : paint.accent + 'ad');
        }
        const visL = Math.max(left, l), visR = Math.min(w, l + bw);
        if (!state.overview && visR - visL >= (state.showPct ? 14 : 22)) {
          const name = state.showBlocks ? blk.name : '';
          const pct = state.showPct ? `${blk.conf}%` : '';
          const lineH = small ? 11 : 13;
          const boxH = (name && pct ? 2 : 1) * lineH + 3;
          const half = Math.max(name.length, pct.length) * 3.8 + 5;
          const cx = clamp((visL + visR) / 2, left + half, w - half);
          let top = cy - bh / 2 - 4 - boxH;
          while (placed.length && placed[0].right < cx - half - 10) placed.shift();
          for (const p of placed) {
            if (p.right > cx - half && p.top < top + boxH + 2 && p.top + boxH + 2 > top) top = p.top - boxH - 2;
          }
          if (top >= ruler + 1) {
            if (state.showPct) rrect(ctx, cx - half, top, half * 2, boxH, 4, on ? paint.selected : paint.card + 'e8');
            ctx.font = `600 ${lineH - 2}px ${getComputedStyle(document.documentElement).getPropertyValue('--num')}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            if (pct) { ctx.fillStyle = paint.signal; ctx.fillText(pct, cx, top + (lineH + 3) / 2); }
            if (name) { ctx.fillStyle = on ? paint.accentSoft : paint.accent; ctx.fillText(name, cx, top + boxH - (lineH + 3) / 2); }
            placed.push({ right: cx + half + 3, top });
          }
        }
      }
    }

    // Optional Duet Take Curve
    if (!live && state.showDuet) {
      ctx.beginPath();
      let prev = null;
      const i0 = Math.max(0, Math.floor(startT / DEMO.hop));
      const i1 = Math.min(DEMO.frames.length - 1, Math.ceil(endT / DEMO.hop));
      for (let i = i0; i <= i1; i++) {
        const f = DEMO.frames[i];
        if (f.takeMidi && (state.minConf === 0 || f.blockConf >= state.minConf)) {
          if (!prev || Math.abs(f.takeMidi - prev.takeMidi) > 2.4 || f.t - prev.t > 0.08) ctx.moveTo(xOf(f.t), yOf(f.takeMidi));
          else ctx.lineTo(xOf(f.t), yOf(f.takeMidi));
          prev = f;
        } else prev = null;
      }
      ctx.save();
      ctx.strokeStyle = paint.take;
      ctx.lineWidth = 2.1;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.restore();
    }

    // 3-Pass Oscilloscope-Bloom Continuous Pitch Curve
    if (state.showCurve || live) {
      ctx.beginPath();
      let prev = null;
      if (live) {
        for (const pt of state.micTrail) {
          if (pt.t < startT - 0.1) continue;
          if (pt.midi) {
            if (!prev || Math.abs(pt.midi - prev.midi) > 2.6 || pt.t - prev.t > 0.12) ctx.moveTo(xOf(pt.t), yOf(pt.midi));
            else ctx.lineTo(xOf(pt.t), yOf(pt.midi));
            prev = pt;
          } else prev = null;
        }
      } else {
        const stepIdx = state.overview ? 3 : 1;
        const i0 = Math.max(0, Math.floor(startT / DEMO.hop));
        const i1 = Math.min(DEMO.frames.length - 1, Math.ceil(endT / DEMO.hop));
        for (let i = i0; i <= i1; i += stepIdx) {
          const f = DEMO.frames[i];
          if (f.midi && (state.minConf === 0 || f.blockConf >= state.minConf)) {
            if (!prev || Math.abs(f.midi - prev.midi) > 2.5 || f.t - prev.t > 0.09) ctx.moveTo(xOf(f.t), yOf(f.midi));
            else ctx.lineTo(xOf(f.t), yOf(f.midi));
            prev = f;
          } else prev = null;
        }
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (!state.overview) {
        ctx.strokeStyle = paint.pitch + '16';
        ctx.lineWidth = 9.5;
        ctx.stroke();
        ctx.strokeStyle = paint.pitch + '36';
        ctx.lineWidth = small ? 4.2 : 5.2;
        ctx.stroke();
      }
      ctx.strokeStyle = paint.pitch;
      ctx.lineWidth = state.overview ? 1.5 : (small ? 2.0 : 2.45);
      ctx.stroke();
    }
    ctx.restore();

    // 5. Playhead Needle, Timestamp Pill & Glowing Active Bead
    const pxNow = xOf(nowT);
    if (pxNow >= left && pxNow <= w) {
      ctx.fillStyle = paint.fg;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(pxNow - 0.75, ruler, 1.5, h - ruler);
      ctx.globalAlpha = 1;

      rrect(ctx, stampX - pillHalf, 4, pillHalf * 2, ruler - 8, 6, paint.accent);
      ctx.fillStyle = paint.onAccent;
      ctx.font = `700 ${small ? 9.5 : 10.5}px ${getComputedStyle(document.documentElement).getPropertyValue('--mono')}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtTime(nowT), stampX, ruler / 2);

      if (curFr && curFr.midi && activeMidi > 0) {
        const py = yOf(curFr.midi);
        const rad = ctx.createRadialGradient(pxNow, py, 1, pxNow, py, 15);
        rad.addColorStop(0, paint.pitch);
        rad.addColorStop(1, paint.pitch + '00');
        ctx.fillStyle = rad;
        ctx.beginPath(); ctx.arc(pxNow, py, 15, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(pxNow, py, 3.6, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Hover crosshair
    if (state.hover && state.hover.x >= left && !live) {
      ctx.save();
      ctx.strokeStyle = paint.pitch + '66';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(state.hover.x, ruler);
      ctx.lineTo(state.hover.x, bottom);
      ctx.stroke();
      ctx.restore();
    }

    canvas._geom = { left, keyboard, ruler, bottom, lo, hi, startT, span, w, h };
  }

  /* ---------- Overview Pill Waveform ---------- */
  function drawHeroWave() {
    const canvas = $('heroWaveCanvas');
    if (!canvas) return;
    const { ctx, w, h } = fitCanvas(canvas);
    const p = ThemeEngine.current;
    ctx.clearRect(0, 0, w, h);
    const bins = DEMO.waveBins;
    const step = w / bins.length;
    const cy = h / 2;
    const prog = clamp(state.time / DEMO.duration, 0, 1);

    if (!AudioEngine.isMic) {
      const winDur = state.overview ? DEMO.duration : (w < 560 ? 5.6 : 9.2);
      const ws = state.overview ? 0 : clamp(state.time - winDur * 0.45, 0, DEMO.duration - winDur) / DEMO.duration;
      const we = ws + winDur / DEMO.duration;
      rrect(ctx, ws * w, 2, Math.max(8, (we - ws) * w), h - 4, 6, p.accent + '18', p.accent + '68');
    }

    for (let i = 0; i < bins.length; i++) {
      const x = i * step + step * 0.2;
      const bw = Math.max(1.5, step * 0.56);
      const bh = Math.max(3, bins[i] * (h - 8));
      rrect(ctx, x, cy - bh / 2, bw, bh, 2, (i / bins.length) <= prog ? p.accent : p.wave);
    }
    ctx.fillStyle = p.fg;
    ctx.fillRect(prog * w - 1, 1, 2, h - 2);
  }

  /* ---------- Workspace View 2: Insights Histogram & Live Active Highlight ---------- */
  function initInsightsView() {
    $('isMainRange').textContent = `${midiToName(DEMO.mainLow)} – ${midiToName(DEMO.mainHigh)}`;
    $('isVoicedTime').textContent = fmtTime(DEMO.voicedSec);
    $('isVoicedPct').textContent = `${(DEMO.voicedSec / DEMO.duration * 100).toFixed(1)}%`;
    if (DEMO.longestBlock) {
      $('isLongestNote').innerHTML = `${DEMO.longestBlock.name} <small>${DEMO.longestBlock.dur.toFixed(2)} s</small>`;
    }

    const chart = $('isBarChart');
    const maxSec = DEMO.rankedNotes[0]?.[1] || 1;
    chart.innerHTML = '';
    for (let m = DEMO.minNote; m <= DEMO.maxNote; m++) {
      const sec = DEMO.noteSeconds.get(m) || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'is-col-btn' + (m < DEMO.mainLow || m > DEMO.mainHigh ? ' outer' : '');
      btn.dataset.midiCol = m;
      const pctH = sec > 0 ? Math.max(4, Math.round((sec / maxSec) * 100)) : 1;
      btn.style.setProperty('--bar-h', `${pctH}%`);
      btn.title = `${midiToName(m)} · ${sec.toFixed(2)}s (${(sec / DEMO.voicedSec * 100).toFixed(1)}%)`;
      btn.innerHTML = `<i></i><span>${midiToName(m)}</span>`;
      btn.addEventListener('click', () => jumpToNote(m));
      chart.append(btn);
    }

    const rankList = $('isRankList');
    rankList.innerHTML = '';
    DEMO.rankedNotes.slice(0, 4).forEach(([m, sec]) => {
      const pct = (sec / DEMO.voicedSec * 100);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ph-is-rank-row';
      row.dataset.midiRank = m;
      row.innerHTML = `<b>${midiToName(m)}</b><span class="rk-bar"><i style="width:${(sec / maxSec * 100).toFixed(1)}%"></i></span><span>${sec.toFixed(2)} s</span><em>${pct.toFixed(1)}%</em>`;
      row.addEventListener('click', () => jumpToNote(m));
      rankList.append(row);
    });
  }

  function jumpToNote(midi) {
    const best = DEMO.noteBestAt.get(midi);
    if (!best) { AudioEngine.playKey(midi); return; }
    if (AudioEngine.isMic) stopMicMode();
    seekTo(best.start + 0.08);
    if (!state.playing) setPlaying(true);
    toast(`已定位至 ${midiToName(midi)} 最长持续乐句 (${fmtTime(best.start)})`);
  }

  function drawInsightsCentHistogram() {
    const cv = $('isCentCanvas');
    if (!cv || state.view !== 'stats') return;
    const { ctx, w, h } = fitCanvas(cv);
    const p = ThemeEngine.current;
    ctx.clearRect(0, 0, w, h);
    const bins = DEMO.centBins;
    const maxB = Math.max(...bins, 1);
    const step = w / bins.length;
    for (let i = 0; i < bins.length; i++) {
      const bh = Math.max(2, (bins[i] / maxB) * (h - 6));
      rrect(ctx, i * step + 1, h - bh, Math.max(1.5, step - 1.8), bh, 1.5, i === 20 ? p.signal : p.accent);
    }
  }

  function syncInsightsActive(activeMidi) {
    if (state.view !== 'stats') return;
    document.querySelectorAll('[data-midi-col]').forEach(el => el.classList.toggle('current', Number(el.dataset.midiCol) === activeMidi));
    document.querySelectorAll('[data-midi-rank]').forEach(el => el.classList.toggle('current', Number(el.dataset.midiRank) === activeMidi));
  }

  /* ---------- Workspace View 3: Live Video Studio Scene (video-scene.js) ---------- */
  function drawVideoStudioMovie() {
    const cv = $('wsMovieCanvas');
    if (!cv || state.view !== 'video') return;
    const portrait = state.vsAspect === 'tall';
    const W = portrait ? 360 : 640;
    const H = portrait ? 640 : 360;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { ctx } = fitCanvas(cv, Math.round(W * dpr), Math.round(H * dpr));
    ctx.scale(dpr, dpr);
    cv.style.aspectRatio = portrait ? '9 / 16' : '16 / 9';

    const paint = ThemeEngine.resolve(state.vsTheme);
    const t = state.time;
    const fr = DEMO.frameAt(t);
    const active = fr && fr.midi && (state.minConf === 0 || fr.blockConf >= state.minConf);
    const nearest = active ? Math.round(fr.midi) : 0;
    const cents = active ? Math.round((fr.midi - nearest) * 100) : 0;

    // Backdrop radial gradients (exact video-scene.js)
    const field = ctx.createRadialGradient(0, 0, 0, 0, 0, W * 0.9);
    field.addColorStop(0, paint.movieGlow);
    field.addColorStop(0.55, paint.card);
    field.addColorStop(1, paint.bg);
    ctx.fillStyle = field;
    ctx.fillRect(0, 0, W, H);

    const pad = portrait ? 18 : 22;
    // Header
    if (state.vsCover && demoCoverImage) {
      ctx.save();
      ctx.beginPath(); ctx.roundRect(pad, 14, 38, 38, 7); ctx.clip();
      ctx.drawImage(demoCoverImage, pad, 14, 38, 38);
      ctx.restore();
    }
    const tx = state.vsCover ? pad + 48 : pad;
    ctx.fillStyle = paint.fg;
    ctx.font = '700 16px "Segoe UI", "PingFang SC", sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('暮色回声', tx, 25);
    ctx.fillStyle = paint.secondary;
    ctx.font = '500 10px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText('A 小调  ·  75 BPM  ·  B3 – E5', tx, 42);

    ctx.fillStyle = paint.accent;
    ctx.font = '700 12px "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('Phonalyze', W - pad, 25);
    ctx.fillStyle = paint.muted;
    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    ctx.fillText(paint.name, W - pad, 41);

    // Roll panel & Note rail panel
    const rollBox = portrait
      ? { x: pad, y: 64, w: W - pad * 2, h: 310 }
      : { x: pad, y: 64, w: Math.round((W - pad * 2) * 0.71), h: 214 };
    const railBox = portrait
      ? { x: pad, y: 386, w: W - pad * 2, h: 148 }
      : { x: rollBox.x + rollBox.w + 10, y: 64, w: W - pad - (rollBox.x + rollBox.w + 10), h: 214 };

    rrect(ctx, rollBox.x, rollBox.y, rollBox.w, rollBox.h, 10, paint.gridAlt, paint.line);
    rrect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, paint.card, paint.line);

    // Mini roll inside movie frame
    const spH = state.vsSpec ? Math.round(rollBox.h * 0.25) : 0;
    const rBot = rollBox.y + rollBox.h - spH;
    const span = portrait ? 5.4 : 7.2;
    const st = clamp(t - span / 2, 0, DEMO.duration - span);
    const lo = 58, hi = 76;
    const xM = s => rollBox.x + ((s - st) / span) * rollBox.w;
    const yM = m => rollBox.y + 14 + ((hi - m) / (hi - lo)) * (rBot - rollBox.y - 22);

    ctx.save();
    ctx.beginPath(); ctx.rect(rollBox.x + 1, rollBox.y + 1, rollBox.w - 2, rollBox.h - 2); ctx.clip();
    for (let m = lo; m <= hi; m += 2) {
      ctx.fillStyle = paint.fg + '0a';
      ctx.fillRect(rollBox.x, yM(m), rollBox.w, 1);
    }
    for (const blk of DEMO.blocks) {
      if (blk.end < st || blk.start > st + span || blk.conf < state.minConf) continue;
      const bx = xM(blk.start), bw = Math.max(2, xM(blk.end) - bx);
      const on = t >= blk.start && t < blk.end;
      rrect(ctx, bx, yM(blk.midi) - 4, bw, 8, 2.5, on ? paint.blockActive : paint.block);
      if (bw > 14) {
        ctx.fillStyle = paint.fg;
        ctx.font = '600 8.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        const lbl = state.vsConf ? `${blk.name} ${blk.conf}%` : blk.name;
        ctx.fillText(lbl, bx + bw / 2, yM(blk.midi) - 9);
      }
    }
    ctx.beginPath();
    let prev = null;
    for (let i = Math.max(0, Math.floor(st / DEMO.hop)); i < Math.min(DEMO.frames.length, Math.ceil((st + span) / DEMO.hop)); i++) {
      const f = DEMO.frames[i];
      if (f.midi && (state.minConf === 0 || f.blockConf >= state.minConf)) {
        if (!prev || Math.abs(f.midi - prev.midi) > 2.5 || f.t - prev.t > 0.09) ctx.moveTo(xM(f.t), yM(f.midi));
        else ctx.lineTo(xM(f.t), yM(f.midi));
        prev = f;
      } else prev = null;
    }
    ctx.strokeStyle = paint.pitch + '38'; ctx.lineWidth = 5; ctx.stroke();
    ctx.strokeStyle = paint.pitch; ctx.lineWidth = 2; ctx.stroke();

    if (spH > 0 && DEMO.spectrogram) {
      DEMO.spectrogram.draw(ctx, rollBox.x, rBot, rollBox.w, spH, st, st + span, paint.spectrum);
    }
    const px = xM(t);
    ctx.fillStyle = paint.fg;
    ctx.fillRect(px - 0.75, rollBox.y, 1.5, rollBox.h);
    if (active) {
      ctx.fillStyle = paint.pitch;
      ctx.beginPath(); ctx.arc(px, yM(fr.midi), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // Right / Bottom Note Readout Card
    const rMid = railBox.x + (portrait ? railBox.w * 0.32 : railBox.w / 2);
    const rTop = railBox.y + (portrait ? 22 : 24);
    ctx.fillStyle = paint.muted;
    ctx.font = '500 9.5px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('当前音高', rMid, rTop);
    ctx.fillStyle = active ? paint.signal : paint.muted;
    ctx.font = '700 32px "Segoe UI", sans-serif';
    ctx.fillText(active ? midiToName(nearest) : '—', rMid, rTop + 31);
    ctx.fillStyle = paint.fg;
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.fillText(active ? `${fr.hz.toFixed(1)} Hz` : '', rMid, rTop + 56);

    // Cent tick gauge
    const gy = rTop + 76;
    for (let i = -8; i <= 8; i++) {
      const len = i === 0 ? 10 : i % 4 === 0 ? 7 : 4;
      ctx.fillStyle = i === 0 ? paint.signal : paint.wave;
      ctx.fillRect(rMid + i * 5 - 0.75, gy - len / 2, 1.5, len);
    }
    if (active) {
      ctx.fillStyle = Math.abs(cents) > 30 ? paint.take : paint.signal;
      ctx.beginPath(); ctx.arc(rMid + clamp(cents, -45, 45) * 0.85, gy, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = paint.muted;
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillText(active ? `${cents > 0 ? '+' : ''}${cents} ct` : '0 ct', rMid, gy + 15);

    // Mini distribution inside rail
    const distX = portrait ? railBox.x + railBox.w * 0.56 : railBox.x + 14;
    const distW = portrait ? railBox.w * 0.38 : railBox.w - 28;
    const distY = portrait ? railBox.y + 34 : railBox.y + 138;
    const distH = portrait ? 86 : 56;
    const maxS = DEMO.rankedNotes[0]?.[1] || 1;
    const cols = DEMO.maxNote - DEMO.minNote + 1;
    for (let m = DEMO.minNote; m <= DEMO.maxNote; m++) {
      const s = DEMO.noteSeconds.get(m) || 0;
      const bh = Math.max(2, (s / maxS) * distH);
      const cw = distW / cols;
      rrect(ctx, distX + (m - DEMO.minNote) * cw + 1, distY + distH - bh, Math.max(2, cw - 2), bh, 1.5, m === nearest ? paint.signal : paint.accent);
    }

    // Lyrics & bottom progress waveform
    if (state.vsLyric) {
      let idx = -1;
      for (let i = 0; i < DEMO.lyrics.length; i++) if (t >= DEMO.lyrics[i].start - 0.15) idx = i;
      const line = DEMO.lyrics[Math.max(0, idx)];
      const lyY = portrait ? H - 68 : H - 50;
      ctx.fillStyle = paint.signal;
      ctx.font = '700 13.5px "Segoe UI", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(line ? line.text : '', W / 2, lyY);
    }
    const wy = H - 20, wx = pad + 42, ww = W - (pad + 42) * 2;
    const ratio = clamp(t / DEMO.duration, 0, 1);
    ctx.fillStyle = paint.signal;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left'; ctx.fillText(fmtTime(t, false), pad, wy);
    ctx.fillStyle = paint.muted;
    ctx.textAlign = 'right'; ctx.fillText('00:54', W - pad, wy);
    const stepW = ww / 70;
    for (let i = 0; i < 70; i++) {
      const amp = DEMO.waveBins[Math.floor(i / 70 * DEMO.waveBins.length)];
      const bh = 2 + amp * 14;
      ctx.fillStyle = (i / 70) <= ratio ? paint.signal : paint.wave;
      ctx.fillRect(wx + i * stepW, wy - bh / 2, Math.max(1.4, stepW * 0.6), bh);
    }
  }

  /* ---------- Update Numeric Readouts & Synced Lyrics ---------- */
  function updateReadouts() {
    let hz = 0, midi = 0, conf = 0;
    if (AudioEngine.isMic) {
      const last = state.micTrail.at(-1);
      if (last && last.hz) { hz = last.hz; midi = last.midi; conf = last.conf; }
      $('wsCurTime').textContent = fmtTime((performance.now() - state.micStart) / 1000);
    } else {
      $('wsCurTime').textContent = fmtTime(state.time);
      const fr = DEMO.frameAt(state.time);
      if (fr && fr.midi && (state.minConf === 0 || fr.blockConf >= state.minConf)) {
        hz = fr.hz; midi = fr.midi; conf = fr.conf;
      }
    }

    const activeMidi = midi ? Math.round(midi) : -1;
    if (hz > 0) {
      const cents = Math.round((midi - activeMidi) * 100);
      $('wsNote').textContent = midiToName(activeMidi);
      $('wsHz').textContent = hz.toFixed(1);
      $('wsMidi').textContent = activeMidi;
      $('wsCent').textContent = (cents > 0 ? '+' : '') + cents;
      $('wsConf').textContent = `${conf}%`;
      $('wsGaugeNeedle').style.left = `${clamp(50 + cents * 0.9, 5, 95)}%`;
      if ($('scrollNote') && (state.playing || AudioEngine.isMic)) {
        $('scrollNote').textContent = `${midiToName(activeMidi)} · ${hz.toFixed(1)} Hz`;
      }
    } else {
      $('wsNote').textContent = '—';
      $('wsHz').textContent = '—';
      $('wsMidi').textContent = '—';
      $('wsCent').textContent = '0';
      $('wsConf').textContent = AudioEngine.isMic ? '监听中' : '换气';
      $('wsGaugeNeedle').style.left = '50%';
    }

    syncInsightsActive(activeMidi);

    if (AudioEngine.isMic) {
      $('wsLyricKind').textContent = '麦克风';
      $('wsLyricLine').innerHTML = `<span class="syl sung">${hz > 0 ? `正在追踪实时基频 · ${midiToName(activeMidi)} (${hz.toFixed(1)} Hz)` : '请对着麦克风哼唱或发声…'}</span>`;
      $('wsLyricNext').textContent = '本地实时自相关检测';
      return;
    }

    $('wsLyricKind').textContent = '练习词';
    let curIdx = -1;
    for (let i = 0; i < DEMO.lyrics.length; i++) {
      if (state.time >= DEMO.lyrics[i].start - 0.15) curIdx = i;
    }
    const line = DEMO.lyrics[Math.max(0, curIdx)];
    const next = DEMO.lyrics[Math.max(0, curIdx) + 1];
    if (line) {
      $('wsLyricLine').innerHTML = [...line.text].map((ch, idx) => {
        const lit = curIdx >= 0 && state.time >= (line.times[idx] ?? line.start);
        return `<span class="syl${lit ? ' sung' : ''}">${ch}</span>`;
      }).join('');
    }
    $('wsLyricNext').textContent = next ? next.text : '尾奏 · 暮色渐沉';

    const beatIdx = Math.floor(state.time / DEMO.beat);
    if (state.playing && beatIdx !== state.lastBeatIdx) {
      state.lastBeatIdx = beatIdx;
      const dot = document.querySelector('.bpm-dot');
      if (dot) {
        dot.classList.add('beat');
        setTimeout(() => dot.classList.remove('beat'), 110);
      }
    }
  }

  /* ===================================================================
     7. HIGH-CRAFT ANIMATED BENTO CANVASES & THEME STUDIO CANVAS
     =================================================================== */
  let bentoMinConf = 0, bentoSepMode = 'ai', bentoPhase = 0;

  function drawBentoPitch() {
    const cv = $('bentoPitchCanvas');
    if (!cv) return;
    const { ctx, w, h } = fitCanvas(cv);
    const p = ThemeEngine.current;
    ctx.fillStyle = p.gridAlt;
    ctx.fillRect(0, 0, w, h);
    const rollH = h * 0.76;
    for (let r = 1; r < 6; r++) {
      ctx.fillStyle = p.fg + '0c';
      ctx.fillRect(0, (rollH / 6) * r, w, 1);
    }
    const notes = [
      { x: 0.04, bw: 0.07, y: 0.70, conf: 46, n: 'C4' },
      { x: 0.13, bw: 0.12, y: 0.56, conf: 93, n: 'E4' },
      { x: 0.27, bw: 0.06, y: 0.48, conf: 58, n: 'F#4' },
      { x: 0.35, bw: 0.15, y: 0.38, conf: 96, n: 'G4' },
      { x: 0.52, bw: 0.16, y: 0.25, conf: 99, n: 'A4' },
      { x: 0.70, bw: 0.07, y: 0.34, conf: 68, n: 'G4' },
      { x: 0.79, bw: 0.16, y: 0.45, conf: 92, n: 'E4' }
    ];
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const kept = [];
    for (const s of notes) {
      const pass = s.conf >= bentoMinConf;
      const bx = s.x * w, bw = s.bw * w, by = s.y * rollH;
      if (pass) {
        kept.push({ x1: bx, x2: bx + bw, y: by });
        rrect(ctx, bx, by - 7, bw, 14, 4, s.conf >= 90 ? p.blockActive : p.block, p.accentSoft);
        ctx.fillStyle = p.fg;
        ctx.fillText(s.n, bx + bw / 2, by - 13);
        ctx.fillStyle = p.signal;
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillText(`${s.conf}%`, bx + bw / 2, by + 18);
        ctx.font = '600 10px "JetBrains Mono", monospace';
      } else {
        ctx.strokeStyle = p.muted + '40';
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(bx, by - 7, bw, 14);
        ctx.setLineDash([]);
      }
    }
    if (kept.length > 1) {
      const path = () => {
        ctx.beginPath();
        kept.forEach((k, i) => {
          if (i === 0) ctx.moveTo(k.x1, k.y);
          else ctx.bezierCurveTo(kept[i - 1].x2 + 8, kept[i - 1].y, k.x1 - 8, k.y, k.x1, k.y);
          ctx.lineTo(k.x2, k.y - 0.8);
        });
      };
      path(); ctx.strokeStyle = p.pitch + '2e'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();
      path(); ctx.strokeStyle = p.pitch; ctx.lineWidth = 2.3; ctx.stroke();
    }
    // Mini STFT footer strip
    const sy = rollH + 4, sh = h - sy;
    for (let x = 0; x < w; x += 4) {
      const u = x / w;
      const lv = 0.22 + 0.72 * Math.abs(Math.sin(u * 8.4) * Math.cos(u * 3.1));
      ctx.fillStyle = p.spectrum[Math.floor(lv * (p.spectrum.length - 1))];
      ctx.fillRect(x, sy + sh * (1 - lv), 3.5, sh * lv);
    }
  }

  function drawBentoStemAndDuet() {
    // 1. Stem Separation Mask Canvas
    const scv = $('bentoStemCanvas');
    if (scv) {
      const { ctx, w, h } = fitCanvas(scv);
      const p = ThemeEngine.current;
      ctx.fillStyle = p.gridAlt;
      ctx.fillRect(0, 0, w, h);
      const mid = h / 2;
      ctx.fillStyle = p.border;
      ctx.fillRect(0, mid, w, 1);

      const cols = 44, cw = w / cols;
      for (let i = 0; i < cols; i++) {
        const u = i / cols;
        const vAmp = (0.2 + 0.72 * Math.abs(Math.sin(u * 9 + bentoPhase))) * (bentoSepMode === 'ai' ? 1 : bentoSepMode === 'fast' ? 0.86 : 0.95);
        const bAmp = bentoSepMode === 'raw'
          ? 0.08
          : (0.18 + 0.68 * Math.abs(Math.cos(u * 6.5 - bentoPhase * 0.8))) * (bentoSepMode === 'ai' ? 1 : 0.62);
        const vh = vAmp * (mid - 14);
        const bh = bAmp * (mid - 14);
        rrect(ctx, i * cw + 1.5, mid - 5 - vh, Math.max(2, cw - 3), vh, 2, p.pitch);
        rrect(ctx, i * cw + 1.5, mid + 5, Math.max(2, cw - 3), bh, 2, bentoSepMode === 'raw' ? p.line : p.accent);
      }
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = p.pitch; ctx.textAlign = 'left'; ctx.fillText('VOCAL STEM', 8, 12);
      ctx.fillStyle = bentoSepMode === 'raw' ? p.muted : p.accentSoft;
      ctx.fillText(bentoSepMode === 'raw' ? 'DIRECT MIX (NO STEM)' : 'BACKING STEM', 8, h - 7);
    }

    // 2. Dual-Track Phase & Error Band Scope
    const dcv = $('bentoDuetCanvas');
    if (dcv) {
      const { ctx, w, h } = fitCanvas(dcv);
      const p = ThemeEngine.current;
      ctx.fillStyle = p.gridAlt;
      ctx.fillRect(0, 0, w, h);
      for (let r = 1; r < 4; r++) {
        ctx.fillStyle = p.fg + '0b';
        ctx.fillRect(0, (h / 4) * r, w, 1);
      }
      const refY = x => h * 0.54 - Math.sin(x * 0.024) * 22 - Math.cos(x * 0.011) * 10;
      const takeY = x => refY(x) + Math.sin(x * 0.042 + bentoPhase) * 9 + 3;

      // Shaded error ribbon between reference and take
      ctx.beginPath();
      for (let x = 8; x <= w - 8; x += 4) {
        if (x === 8) ctx.moveTo(x, refY(x)); else ctx.lineTo(x, refY(x));
      }
      for (let x = w - 8; x >= 8; x -= 4) ctx.lineTo(x, takeY(x));
      ctx.closePath();
      ctx.fillStyle = p.take + '22';
      ctx.fill();

      // Reference curve
      ctx.beginPath();
      for (let x = 8; x <= w - 8; x += 3) {
        if (x === 8) ctx.moveTo(x, refY(x)); else ctx.lineTo(x, refY(x));
      }
      ctx.strokeStyle = p.signal; ctx.lineWidth = 2.3; ctx.stroke();

      // Singing take curve
      ctx.beginPath();
      for (let x = 8; x <= w - 8; x += 3) {
        if (x === 8) ctx.moveTo(x, takeY(x)); else ctx.lineTo(x, takeY(x));
      }
      ctx.save();
      ctx.strokeStyle = p.take; ctx.lineWidth = 2; ctx.setLineDash([5, 3]); ctx.stroke();
      ctx.restore();

      const scanX = 24 + ((bentoPhase * 28) % (w - 48));
      ctx.fillStyle = p.fg + '88';
      ctx.fillRect(scanX, 8, 1.2, h - 16);
      ctx.fillStyle = p.signal;
      ctx.beginPath(); ctx.arc(scanX, refY(scanX), 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = p.take;
      ctx.beginPath(); ctx.arc(scanX, takeY(scanX), 3.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawThemePreview() {
    const cv = $('themePreviewCanvas');
    if (!cv) return;
    const { ctx, w, h } = fitCanvas(cv);
    const p = ThemeEngine.preview;
    const keyW = 36, left = 68, rollH = Math.round(h * 0.72);
    ctx.fillStyle = p.gridAlt;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = p.raised;
    ctx.fillRect(0, 0, left, rollH);
    const rows = 8, rh = rollH / rows;
    for (let r = 0; r < rows; r++) {
      const m = 72 - r;
      ctx.fillStyle = isBlackKey(m) ? p.gridAlt : p.grid;
      ctx.fillRect(left, r * rh, w - left, rh);
      if (r === 3) {
        ctx.fillStyle = p.accent + '24';
        ctx.fillRect(left, r * rh, w - left, rh);
        ctx.fillStyle = p.selected;
        ctx.fillRect(0, r * rh, left, rh);
      }
      rrect(ctx, 0, r * rh + 0.5, isBlackKey(m) ? keyW * 0.64 : keyW, rh - 1.2, [0, 2, 2, 0], r === 3 ? p.accent : isBlackKey(m) ? p.keyBlack : p.keyWhite);
      if (!isBlackKey(m) || r === 3) {
        ctx.fillStyle = r === 3 ? p.accentSoft : p.muted;
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(midiToName(m), keyW + (left - keyW) / 2, r * rh + rh / 2);
      }
    }
    const notes = [
      [0.05, 0.14, 0.68, 'E4'], [0.22, 0.13, 0.53, 'G4'], [0.38, 0.16, 0.43, 'A4'],
      [0.57, 0.15, 0.28, 'C5'], [0.75, 0.16, 0.41, 'A4']
    ];
    const spanW = w - left;
    notes.forEach(([x, bw, y, lbl], i) => {
      const bx = left + x * spanW, ww = bw * spanW, by = y * rollH;
      rrect(ctx, bx, by - 7, ww, 14, 4, i === 3 ? p.blockActive : p.block, p.accentSoft);
      ctx.fillStyle = p.fg;
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, bx + ww / 2, by - 13);
    });
    const path = () => {
      ctx.beginPath();
      notes.forEach(([x, bw, y], i) => {
        const x1 = left + x * spanW, x2 = left + (x + bw) * spanW, yy = y * rollH;
        if (i === 0) ctx.moveTo(x1, yy);
        else ctx.bezierCurveTo(x1 - 10, notes[i - 1][2] * rollH, x1 - 4, yy, x1, yy);
        ctx.lineTo(x2, yy - Math.sin(i * 1.5) * 1.8);
      });
    };
    path(); ctx.strokeStyle = p.pitch + '32'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();
    path(); ctx.strokeStyle = p.pitch; ctx.lineWidth = 2.5; ctx.stroke();

    // Dual-track preview line
    ctx.strokeStyle = p.take; ctx.lineWidth = 1.6; ctx.setLineDash([4, 3]);
    ctx.beginPath();
    notes.forEach(([x, bw, y], i) => {
      const x1 = left + x * spanW, x2 = left + (x + bw) * spanW, yy = y * rollH + (i % 2 ? 6 : -5);
      if (i === 0) ctx.moveTo(x1, yy); else ctx.lineTo(x1, yy);
      ctx.lineTo(x2, yy);
    });
    ctx.stroke(); ctx.setLineDash([]);

    // Spectrum ramp footer
    const sy = rollH, sh = h - rollH;
    ctx.fillStyle = p.card; ctx.fillRect(0, sy, left, sh);
    ctx.fillStyle = p.muted; ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillText('STFT', left / 2, sy + sh / 2);
    if (DEMO.spectrogram) {
      DEMO.spectrogram.draw(ctx, left, sy, spanW, sh, 14.5, 22.5, p.spectrum);
    } else {
      for (let x = left; x < w; x += 4) {
        const u = (x - left) / spanW;
        const env = 0.25 + 0.7 * Math.abs(Math.sin(u * 7.4) * Math.cos(u * 3.1));
        ctx.fillStyle = p.spectrum[Math.floor(env * (p.spectrum.length - 1))];
        ctx.fillRect(x, sy + sh * (1 - env), 4, sh * env);
      }
    }
    const phx = left + spanW * 0.64;
    ctx.fillStyle = p.fg; ctx.fillRect(phx, 0, 1.5, h);
    ctx.fillStyle = p.line; ctx.fillRect(left - 1, 0, 1, h); ctx.fillRect(0, sy, w, 1);
  }

  /* ===================================================================
     8. CURSOR-REACTIVE 3D HARMONIC WATERFALL WAVEFIELD (#ambientCanvas)
     =================================================================== */
  const Wavefield = (() => {
    const pointer = { x: -999, y: -999, vx: 0, vy: 0, speed: 0 };
    let phase = 0;
    window.addEventListener('pointermove', e => {
      pointer.vx = e.clientX - pointer.x;
      pointer.vy = e.clientY - pointer.y;
      pointer.speed = clamp(Math.hypot(pointer.vx, pointer.vy), 0, 65);
      pointer.x = e.clientX;
      pointer.y = e.clientY;
    }, { passive: true });

    function draw() {
      const cv = $('ambientCanvas');
      if (!cv) return;
      const { ctx, w, h } = fitCanvas(cv);
      const p = ThemeEngine.current;
      ctx.clearRect(0, 0, w, h);
      pointer.speed *= 0.92;

      const alpha = p.light ? 0.13 : 0.19;
      const g1 = ctx.createRadialGradient(w * 0.76, h * 0.1, 20, w * 0.76, h * 0.1, Math.max(w, h) * 0.48);
      g1.addColorStop(0, p.accent + Math.round(alpha * 255).toString(16).padStart(2, '0'));
      g1.addColorStop(1, p.accent + '00');
      ctx.fillStyle = g1; ctx.fillRect(0, 0, w, h);

      const g2 = ctx.createRadialGradient(w * 0.18, h * 0.34, 20, w * 0.18, h * 0.34, Math.max(w, h) * 0.44);
      g2.addColorStop(0, p.pitch + Math.round(alpha * 0.78 * 255).toString(16).padStart(2, '0'));
      g2.addColorStop(1, p.pitch + '00');
      ctx.fillStyle = g2; ctx.fillRect(0, 0, w, h);

      // 3D perspective harmonic ribbons reacting to pointer & live audio energy!
      const audioDrive = (state.playing || AudioEngine.isMic) ? (0.85 + state.liveEnergy * 1.8) : 0.32;
      if (!reduceMotion) phase += 0.014 * (state.playing || AudioEngine.isMic ? 1.85 : 0.75);

      const ribbons = 7;
      for (let r = 0; r < ribbons; r++) {
        const depth = r / (ribbons - 1);
        const baseY = h * (0.16 + depth * 0.56);
        const amp = (11 + depth * 18) * audioDrive;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 22) {
          const dx = x - pointer.x, dy = baseY - pointer.y;
          const dist2 = dx * dx + dy * dy;
          const pull = Math.exp(-dist2 / 46000) * (14 + pointer.speed * 0.48) * Math.sin(dist2 * 0.00025 - phase * 2);
          const y = baseY
            + Math.sin(x * 0.0034 + phase + r * 0.85) * amp
            + Math.cos(x * 0.0017 - phase * 0.65 + r) * (amp * 0.55)
            + pull;
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        const col = r % 2 === 0 ? p.pitch : p.accent;
        const op = Math.round((p.light ? 0.13 : 0.12) * (1 - depth * 0.35) * 255).toString(16).padStart(2, '0');
        ctx.strokeStyle = col + op;
        ctx.lineWidth = r === 2 ? 1.6 : 1.05;
        ctx.stroke();
      }
    }
    return { draw };
  })();

  /* ===================================================================
     9. MAIN 60FPS ANIMATION LOOP
     =================================================================== */
  let bentoVisible = false;
  function tick() {
    if (AudioEngine.isMic) {
      const m = AudioEngine.sampleMicPitch();
      const t = (performance.now() - state.micStart) / 1000;
      const midi = m.hz > 0 ? freqToMidi(m.hz) : 0;
      state.micTrail.push({ t, hz: m.hz, midi, conf: m.conf });
      if (state.micTrail.length > 750) state.micTrail.shift();
      state.liveEnergy = clamp(m.rms * 6, 0, 1);
      updateReadouts();
    } else if (state.playing) {
      state.time = AudioEngine.currentTime();
      const fr = DEMO.frameAt(state.time);
      state.liveEnergy = fr && fr.midi ? 0.65 : 0.18;
      updateReadouts();
    } else {
      state.liveEnergy *= 0.92;
    }

    if (state.heroVisible || state.playing || AudioEngine.isMic) {
      if (state.view === 'pitch') drawHeroRoll();
      else if (state.view === 'video') drawVideoStudioMovie();
      drawHeroWave();
    }
    if (bentoVisible && !reduceMotion) {
      bentoPhase += 0.035;
      drawBentoStemAndDuet();
    }
    if (!document.hidden && !reduceMotion) {
      Wavefield.draw();
    }
    requestAnimationFrame(tick);
  }

  /* ===================================================================
     10. INTERACTIVE CONTROLS, KINETIC TILT & MAGNETIC BUTTONS
     =================================================================== */
  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2300);
  }

  function seekTo(sec) {
    state.time = clamp(sec, 0, DEMO.duration);
    if (state.playing) AudioEngine.startAt(state.time);
    updateReadouts();
    if (state.view === 'pitch') drawHeroRoll();
    if (state.view === 'video') drawVideoStudioMovie();
    drawHeroWave();
  }

  function setPlaying(next) {
    if (AudioEngine.isMic && next) stopMicMode();
    state.playing = next;
    if (next) AudioEngine.startAt(state.time);
    else AudioEngine.stop();
    const pb = $('wsPlayBtn');
    pb.setAttribute('aria-pressed', String(next));
    pb.setAttribute('aria-label', next ? '暂停《暮色回声》' : '播放示例《暮色回声》');
    $('wsEq').classList.toggle('playing', next);
    const tb = $('heroTryBtn');
    if (tb) tb.querySelector('span').textContent = next ? '暂停《暮色回声》' : '实时试听《暮色回声》';
  }

  function stopMicMode() {
    AudioEngine.stopMic();
    $('wsMicBtn').setAttribute('aria-pressed', 'false');
    $('wsMicLabel').textContent = '实时测音';
    $('wsTrackTitle').textContent = '暮色回声';
    $('wsTrackTag').textContent = '示例音频';
    $('wsEq').classList.toggle('playing', state.playing);
    updateReadouts();
  }

  function switchWorkspaceView(view) {
    state.view = view;
    document.querySelectorAll('[data-ws-view]').forEach(t => t.setAttribute('aria-selected', String(t.dataset.wsView === view)));
    $('wsPitchPane').hidden = view !== 'pitch';
    $('wsStatsPane').hidden = view !== 'stats';
    $('wsVideoPane').hidden = view !== 'video';
    updateReadouts();
    if (view === 'pitch') drawHeroRoll();
    else if (view === 'stats') drawInsightsCentHistogram();
    else if (view === 'video') drawVideoStudioMovie();
  }

  function setupWorkstation() {
    // Workspace tabs (音高分析 / 音域统计 / 视频制作)
    document.querySelectorAll('[data-ws-view]').forEach(tab => {
      tab.addEventListener('click', () => switchWorkspaceView(tab.dataset.wsView));
    });

    // Live Microphone Pitch Mode
    $('wsMicBtn').addEventListener('click', async () => {
      if (state.playing) setPlaying(false);
      const on = await AudioEngine.toggleMic();
      $('wsMicBtn').setAttribute('aria-pressed', String(on));
      $('wsMicLabel').textContent = on ? '停止测音' : '实时测音';
      $('wsEq').classList.toggle('playing', on);
      if (on) {
        switchWorkspaceView('pitch');
        state.micStart = performance.now();
        state.micTrail = [];
        $('wsTrackTitle').textContent = '麦克风实时输入';
        $('wsTrackTag').textContent = '本机实时';
        toast('实时测音已开启 · 请对着麦克风哼唱（零音频上传）');
      } else {
        stopMicMode();
      }
    });

    // In-app Appearance Popover & Export Popover
    const apBtn = $('wsPaletteBtn'), apPop = $('wsAppearancePop');
    const exBtn = $('wsExportBtn'), exPop = $('wsExportPop');
    apBtn.addEventListener('click', e => {
      e.stopPropagation();
      exPop.hidden = true; exBtn?.setAttribute('aria-expanded', 'false');
      const open = apPop.hidden;
      apPop.hidden = !open;
      apBtn.setAttribute('aria-expanded', String(open));
    });
    $('wsApClose').addEventListener('click', () => { apPop.hidden = true; apBtn.setAttribute('aria-expanded', 'false'); });
    apPop.addEventListener('click', e => e.stopPropagation());
    document.querySelectorAll('[data-ap-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        stopThemeCycle();
        ThemeEngine.hasInteracted = true;
        ThemeEngine.setPreview(btn.dataset.apTheme, true);
      });
    });
    $('wsApFollow').addEventListener('click', () => {
      ThemeEngine.applySite(ThemeEngine.siteMode, null);
      ThemeEngine.setPreview(ThemeEngine.previewMode, false);
    });
    $('wsApColor').addEventListener('input', e => {
      ThemeEngine.applySite(ThemeEngine.siteMode, e.target.value);
      ThemeEngine.setPreview(ThemeEngine.previewMode, false);
    });

    if (exBtn && exPop) {
      exBtn.addEventListener('click', e => {
        e.stopPropagation();
        apPop.hidden = true; apBtn.setAttribute('aria-expanded', 'false');
        const open = exPop.hidden;
        exPop.hidden = !open;
        exBtn.setAttribute('aria-expanded', String(open));
      });
      exPop.querySelectorAll('[data-exp]').forEach(b => {
        b.addEventListener('click', () => {
          exPop.hidden = true;
          exBtn.setAttribute('aria-expanded', 'false');
          toast(`桌面版原生支持导出：${b.dataset.exp}`);
        });
      });
    }

    // Playback & Toolbar controls
    $('wsPlayBtn').addEventListener('click', () => setPlaying(!state.playing));
    $('heroTryBtn').addEventListener('click', () => {
      $('workstationWrap').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      setPlaying(!state.playing);
    });
    $('wsBackBtn').addEventListener('click', () => seekTo(state.time - 5));
    $('wsFwdBtn').addEventListener('click', () => seekTo(state.time + 5));
    $('wsVolSlider').addEventListener('input', e => AudioEngine.setVolume(Number(e.target.value)));

    $('wsCurveToggle').addEventListener('click', e => {
      state.showCurve = !state.showCurve;
      e.currentTarget.setAttribute('aria-pressed', String(state.showCurve));
      drawHeroRoll();
    });
    $('wsBlockToggle').addEventListener('click', e => {
      state.showBlocks = !state.showBlocks;
      e.currentTarget.setAttribute('aria-pressed', String(state.showBlocks));
      drawHeroRoll();
    });
    $('wsConfSlider').addEventListener('input', e => {
      state.minConf = Number(e.target.value);
      $('wsConfVal').textContent = `${state.minConf}%`;
      updateReadouts();
      drawHeroRoll();
    });
    $('wsPctBtn').addEventListener('click', e => {
      state.showPct = !state.showPct;
      e.currentTarget.setAttribute('aria-pressed', String(state.showPct));
      drawHeroRoll();
    });
    $('wsSpecCheck').addEventListener('change', e => {
      state.showSpec = e.target.checked;
      drawHeroRoll();
    });
    $('wsOverviewBtn').addEventListener('click', e => {
      state.overview = !state.overview;
      e.currentTarget.setAttribute('aria-pressed', String(state.overview));
      drawHeroRoll();
      drawHeroWave();
    });
    $('wsDuetBtn').addEventListener('click', e => {
      state.showDuet = !state.showDuet;
      e.currentTarget.setAttribute('aria-pressed', String(state.showDuet));
      $('wsDuetBanner').hidden = !state.showDuet;
      $('wsDuetStat').innerHTML = `±50 ct 命中率 <b>${DEMO.duetStats.accuracy}%</b> · 平均绝对偏差 <b>${DEMO.duetStats.avgCent} ct</b>`;
      drawHeroRoll();
    });
    document.querySelectorAll('[data-stem]').forEach(btn => {
      btn.addEventListener('click', () => {
        AudioEngine.setStem(btn.dataset.stem);
        document.querySelectorAll('[data-stem]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      });
    });

    // Video Studio Inspector controls
    document.querySelectorAll('[data-vs-aspect]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.vsAspect = btn.dataset.vsAspect;
        document.querySelectorAll('[data-vs-aspect]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        $('vsSpecLabel').textContent = state.vsAspect === 'tall'
          ? '1080 × 1920 · 60 FPS · H.264 + AAC'
          : '1920 × 1080 · 60 FPS · H.264 + AAC';
        drawVideoStudioMovie();
      });
    });
    $('vsThemeSelect').addEventListener('change', e => { state.vsTheme = e.target.value; drawVideoStudioMovie(); });
    $('vsShowLyric').addEventListener('change', e => { state.vsLyric = e.target.checked; drawVideoStudioMovie(); });
    $('vsShowSpec').addEventListener('change', e => { state.vsSpec = e.target.checked; drawVideoStudioMovie(); });
    $('vsShowCover').addEventListener('change', e => { state.vsCover = e.target.checked; drawVideoStudioMovie(); });
    $('vsShowConf').addEventListener('change', e => { state.vsConf = e.target.checked; drawVideoStudioMovie(); });

    // Waveform scrubbing
    const wave = $('heroWaveCanvas');
    let scrubbing = false;
    const scrub = e => {
      if (AudioEngine.isMic) return;
      const r = wave.getBoundingClientRect();
      seekTo(clamp((e.clientX - r.left) / r.width, 0, 1) * DEMO.duration);
    };
    wave.addEventListener('pointerdown', e => { scrubbing = true; wave.setPointerCapture(e.pointerId); scrub(e); });
    wave.addEventListener('pointermove', e => { if (scrubbing) scrub(e); });
    wave.addEventListener('pointerup', () => { scrubbing = false; });

    // Roll hover crosshair & clickable piano keys
    const roll = $('heroRollCanvas'), tip = $('wsTooltip');
    roll.addEventListener('pointermove', e => {
      const g = roll._geom;
      if (!g || AudioEngine.isMic) { tip.hidden = true; return; }
      const r = roll.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (x < g.left || y < g.ruler || y > g.bottom) {
        state.hover = null; tip.hidden = true; return;
      }
      state.hover = { x, y };
      const t = g.startT + ((x - g.left) / (g.w - g.left)) * g.span;
      const fr = DEMO.frameAt(t);
      if (fr && fr.midi && (state.minConf === 0 || fr.blockConf >= state.minConf)) {
        const near = Math.round(fr.midi);
        const ct = Math.round((fr.midi - near) * 100);
        tip.innerHTML = `<b>${midiToName(near)}</b> · ${fr.hz.toFixed(1)} Hz<br>${fmtTime(t)} · ${ct > 0 ? '+' : ''}${ct} ct · 置信度 ${fr.conf}%`;
        tip.hidden = false;
        tip.style.left = `${Math.min(g.w - 175, x + 14)}px`;
        tip.style.top = `${Math.max(36, y - 54)}px`;
      } else tip.hidden = true;
      if (!state.playing) drawHeroRoll();
    });
    roll.addEventListener('pointerleave', () => { state.hover = null; tip.hidden = true; if (!state.playing) drawHeroRoll(); });
    roll.addEventListener('click', e => {
      const g = roll._geom;
      if (!g || AudioEngine.isMic) return;
      const r = roll.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (x < g.left && y >= g.ruler && y <= g.bottom) {
        const row = (g.bottom - g.ruler) / (g.hi - g.lo + 1);
        const midi = clamp(Math.round(g.hi + 0.5 - (y - g.ruler) / row), g.lo, g.hi);
        AudioEngine.playKey(midi);
        toast(`基准音试听：${midiToName(midi)} · ${midiToFreq(midi).toFixed(1)} Hz`);
      } else if (x >= g.left) {
        seekTo(g.startT + ((x - g.left) / (g.w - g.left)) * g.span);
      }
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || $('lightbox').open) return;
      if (e.code === 'Space' && tag !== 'BUTTON' && tag !== 'A') {
        e.preventDefault();
        setPlaying(!state.playing);
      } else if (e.code === 'ArrowLeft' && state.playing) {
        seekTo(state.time - 5);
      } else if (e.code === 'ArrowRight' && state.playing) {
        seekTo(state.time + 5);
      }
    });
  }

  /* ===================================================================
     11. HEADER, RAILS, THEME STUDIO, GALLERY & KINETIC MICRO-EFFECTS
     =================================================================== */
  let cycleTimer = null;
  function stopThemeCycle() {
    clearInterval(cycleTimer);
    cycleTimer = null;
    document.querySelectorAll('[data-theme-card]').forEach(c => c.classList.remove('is-cycling'));
  }

  function setupChromeAndKinetic() {
    const scale = $('leftScale');
    if (scale) {
      scale.innerHTML = ['C6', 'G5', 'E5', 'C5', 'G4', 'E4', 'C4', 'G3', 'E3', 'C3']
        .map(n => `<span${n.startsWith('C') ? ' class="octave"' : ''}>${n}</span>`).join('');
    }

    const header = $('siteHeader'), playhead = $('scrollPlayhead'), railNote = $('scrollNote'), ws = $('workstation');
    let lastY = window.scrollY, ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        header.classList.toggle('is-scrolled', y > 20);
        if (y > 280 && y > lastY + 8) header.classList.add('is-hidden');
        else if (y < lastY - 6 || y < 120) header.classList.remove('is-hidden');
        lastY = y;

        const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const prog = clamp(y / maxS, 0, 1);
        if (playhead) {
          playhead.style.top = `${prog * 92 + 4}%`;
          playhead.classList.toggle('show-readout', y > 90);
          if (railNote && !state.playing && !AudioEngine.isMic) {
            const m = Math.round(84 - prog * 36);
            railNote.textContent = `${midiToName(m)} · ${midiToFreq(m).toFixed(1)} Hz`;
          }
        }
        if (ws && !reduceMotion && window.innerWidth >= 920) {
          const tilt = clamp((1 - y / 340) * 4.2, 0, 4.2);
          ws.style.setProperty('--ws-tilt', `${tilt.toFixed(2)}deg`);
          ws.style.setProperty('--ws-scale', (1 - tilt * 0.0038).toFixed(4));
        } else if (ws) {
          ws.style.setProperty('--ws-tilt', '0deg');
          ws.style.setProperty('--ws-scale', '1');
        }
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    // Header popovers & mobile drawer
    const hBtn = $('headerThemeBtn'), hPop = $('themePopover');
    hBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = hPop.hidden;
      hPop.hidden = !open;
      hBtn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', () => {
      hPop.hidden = true; hBtn.setAttribute('aria-expanded', 'false');
      if ($('wsAppearancePop')) { $('wsAppearancePop').hidden = true; $('wsPaletteBtn')?.setAttribute('aria-expanded', 'false'); }
      if ($('wsExportPop')) { $('wsExportPop').hidden = true; $('wsExportBtn')?.setAttribute('aria-expanded', 'false'); }
    });
    hPop.addEventListener('click', e => e.stopPropagation());
    hPop.querySelectorAll('[data-set-theme]').forEach(b => {
      b.addEventListener('click', () => {
        stopThemeCycle();
        ThemeEngine.hasInteracted = true;
        ThemeEngine.setPreview(b.dataset.setTheme, true);
        hPop.hidden = true; hBtn.setAttribute('aria-expanded', 'false');
      });
    });

    const mBtn = $('mobileMenuBtn'), drawer = $('mobileDrawer');
    mBtn.addEventListener('click', () => {
      const open = drawer.hidden;
      drawer.hidden = !open;
      mBtn.setAttribute('aria-expanded', String(open));
    });
    drawer.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
      drawer.hidden = true; mBtn.setAttribute('aria-expanded', 'false');
    }));

    // Chapter active observer
    const chLinks = document.querySelectorAll('[data-chapter]');
    const chObs = new IntersectionObserver(entries => {
      for (const ent of entries) {
        if (ent.isIntersecting) {
          chLinks.forEach(a => a.classList.toggle('active', a.dataset.chapter === ent.target.dataset.section));
        }
      }
    }, { rootMargin: '-38% 0px -46% 0px' });
    document.querySelectorAll('[data-section]').forEach(s => chObs.observe(s));

    // Spotlight + 3D perspective micro-tilt on cards
    document.querySelectorAll('.spotlight').forEach(el => {
      const canTilt = el.classList.contains('tilt-card') && !reduceMotion;
      el.addEventListener('pointermove', e => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        el.style.setProperty('--mx', `${x}px`);
        el.style.setProperty('--my', `${y}px`);
        if (canTilt && window.innerWidth >= 900) {
          const rx = ((y / r.height) - 0.5) * -2.6;
          const ry = ((x / r.width) - 0.5) * 2.6;
          el.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
          el.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
        }
      });
      if (canTilt) {
        el.addEventListener('pointerleave', () => {
          el.style.setProperty('--rx', '0deg');
          el.style.setProperty('--ry', '0deg');
        });
      }
    });

    // Subtle magnetic CTA pull — clamped so neighbouring buttons never collide.
    if (!reduceMotion) {
      const clamp = (v, max) => Math.max(-max, Math.min(max, v));
      document.querySelectorAll('.magnetic').forEach(btn => {
        btn.addEventListener('pointermove', e => {
          const r = btn.getBoundingClientRect();
          const dx = clamp((e.clientX - (r.left + r.width / 2)) * 0.05, 4);
          const dy = clamp((e.clientY - (r.top + r.height / 2)) * 0.06, 3);
          btn.style.setProperty('--tx', `${dx.toFixed(1)}px`);
          btn.style.setProperty('--ty', `${dy.toFixed(1)}px`);
        });
        btn.addEventListener('pointerleave', () => {
          btn.style.setProperty('--tx', '0px');
          btn.style.setProperty('--ty', '0px');
        });
      });
    }

    // Theme Studio (3 flagship themes + inline finish/day-night variants + Shot/Canvas switcher)
    const tpTabs = document.querySelectorAll('[data-tp-view]');
    const setTpView = mode => {
      const showCanvas = mode === 'canvas';
      tpTabs.forEach(tb => tb.setAttribute('aria-selected', String(tb.dataset.tpView === mode)));
      if ($('tpShotImg')) $('tpShotImg').hidden = showCanvas;
      if ($('themePreviewCanvas')) $('themePreviewCanvas').hidden = !showCanvas;
      if (showCanvas) drawThemePreview();
    };
    tpTabs.forEach(tb => tb.addEventListener('click', () => setTpView(tb.dataset.tpView)));

    const variantChoice = { vfd: 'vfd', chromatic: 'chromatic' };
    const tCards = document.querySelectorAll('[data-theme-card]');
    tCards.forEach(c => {
      const activate = () => {
        stopThemeCycle();
        ThemeEngine.hasInteracted = true;
        const fam = c.dataset.themeCard;
        const id = variantChoice[fam] || fam;
        ThemeEngine.setPreview(id, true);
        toast(`全局主题已切换为「${ThemeEngine.current.name}」`);
      };
      c.addEventListener('click', activate);
      c.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
      });
    });
    document.querySelectorAll('[data-variant]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        stopThemeCycle();
        ThemeEngine.hasInteracted = true;
        const id = btn.dataset.variant;
        const fam = ThemeEngine.presets[id]?.family;
        if (fam) variantChoice[fam] = id;
        ThemeEngine.setPreview(id, true);
        toast(`已切换至「${ThemeEngine.current.name}」`);
      });
    });
    if (!reduceMotion) {
      let idx = 0;
      const startCycle = () => {
        stopThemeCycle();
        cycleTimer = setInterval(() => {
          idx = (idx + 1) % ThemeEngine.order.length;
          const next = ThemeEngine.order[idx];
          const fam = ThemeEngine.presets[next]?.family || next;
          tCards.forEach(c => c.classList.remove('is-cycling'));
          ThemeEngine.setPreview(next, false);
          document.querySelector(`[data-theme-card="${fam}"]`)?.classList.add('is-cycling');
        }, 5000);
      };
      const tSec = $('themes');
      if (tSec) {
        new IntersectionObserver(entries => {
          if (entries[0].isIntersecting && !ThemeEngine.hasInteracted) startCycle();
          else clearInterval(cycleTimer);
        }, { threshold: 0.25 }).observe(tSec);
      }
    }

    const swatches = document.querySelectorAll('.curve-swatch');
    swatches.forEach(sw => {
      sw.addEventListener('click', () => {
        swatches.forEach(b => b.classList.remove('active'));
        sw.classList.add('active');
        const col = sw.dataset.pitchColor || null;
        ThemeEngine.applySite(ThemeEngine.siteMode, col);
        ThemeEngine.setPreview(ThemeEngine.previewMode, false);
        setTpView('canvas');
        if (col && $('customPitchInput')) $('customPitchInput').value = col;
      });
    });
    $('customPitchInput')?.addEventListener('input', e => {
      swatches.forEach(b => b.classList.remove('active'));
      ThemeEngine.applySite(ThemeEngine.siteMode, e.target.value);
      ThemeEngine.setPreview(ThemeEngine.previewMode, false);
      setTpView('canvas');
    });

    // Interactive Metric 02 Scrubber & Bento Widgets
    const bar = $('freqScrubBar'), probe = $('freqProbe'), probeLbl = $('freqProbeLabel');
    if (bar) {
      const scrubF = cx => {
        const r = bar.getBoundingClientRect();
        const t = clamp((cx - r.left) / r.width, 0, 1);
        const hz = 58 * (1250 / 58) ** t;
        probe.style.left = `${t * 100}%`;
        probeLbl.textContent = `${midiToName(Math.round(freqToMidi(hz)))} · ${Math.round(hz)} Hz`;
      };
      bar.addEventListener('pointermove', e => scrubF(e.clientX));
      bar.addEventListener('pointerdown', e => scrubF(e.clientX));
    }

    $('bentoConfSlider')?.addEventListener('input', e => {
      bentoMinConf = Number(e.target.value);
      $('bentoConfVal').textContent = `${bentoMinConf}%`;
      drawBentoPitch();
    });

    const sepNotes = {
      ai: 'MDX-Net 频谱掩码提取单声道干声，相位减法重构立体声伴奏',
      fast: '基于中置声道相关性与频谱特征衰减伴奏，0 MB 开箱即用',
      raw: '跳过源分离直接对原始信号提取主导基频，适用于清唱与独奏乐器'
    };
    document.querySelectorAll('[data-sep]').forEach(btn => {
      btn.addEventListener('click', () => {
        bentoSepMode = btn.dataset.sep;
        $('stemModeNote').textContent = sepNotes[bentoSepMode];
        document.querySelectorAll('[data-sep]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        drawBentoStemAndDuet();
      });
    });

    document.querySelectorAll('[data-aspect]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('videoStageMini').dataset.aspect = btn.dataset.aspect;
        document.querySelectorAll('[data-aspect]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      });
    });

    let lyOff = 0;
    const setLy = () => { $('lyOffsetVal').textContent = `${lyOff > 0 ? '+' : ''}${lyOff.toFixed(1)}s`; };
    $('lyMinus')?.addEventListener('click', () => { lyOff = Math.max(-2, lyOff - 0.1); setLy(); });
    $('lyPlus')?.addEventListener('click', () => { lyOff = Math.min(2, lyOff + 0.1); setLy(); });

    let metroTimer = null, beatCnt = 0;
    const mCard = $('metroDemoBtn'), mDot = $('metroDot'), mHint = $('metroHint');
    mCard?.addEventListener('click', () => {
      if (metroTimer) {
        clearInterval(metroTimer); metroTimer = null;
        mCard.setAttribute('aria-pressed', 'false');
        mHint.textContent = '点击试听节拍脉冲 · 支持点按测速';
        return;
      }
      mCard.setAttribute('aria-pressed', 'true');
      mHint.textContent = '75.0 BPM 打拍中 · 再次点击停止';
      const fire = () => {
        AudioEngine.playTick(beatCnt++ % 4 === 0);
        mDot.classList.add('pulse');
        setTimeout(() => mDot.classList.remove('pulse'), 110);
      };
      fire();
      metroTimer = setInterval(fire, 800);
    });

    // Gallery & Lightbox (All 7 high-res views of the 3 upcoming themes)
    const shots = {
      aurora: {
        src: 'assets/theme-aurora.webp',
        alt: '棱镜极光主题主舞台：全曲和弦导览、光学频闪调音环与等离子 CQT 热力瀑布谱',
        title: '棱镜极光 · 悬浮光场主舞台',
        desc: '取消传统多层条带堆叠，集成全曲和弦导览、光学频闪调音环、调内音阶琴键、等离子 CQT 瀑布谱与三轨跳动电平底栏。'
      },
      auroraStats: {
        src: 'assets/theme-aurora-stats.webp',
        alt: '棱镜极光主题声学星盘：十二音级极坐标星盘、88 键舒适区与音分正态分布',
        title: '棱镜极光 · 声学星盘与音域画像',
        desc: '以十二音极坐标星盘可视化调内吻合度，并列呈现 P5–P95 黄金舒适音域与音分准度正态钟形分布。'
      },
      auroraReview: {
        src: 'assets/theme-aurora-review.webp',
        alt: '棱镜极光主题逐句复盘：S 级 94.6 总评环与 16 乐句独立微缩双轨谱',
        title: '棱镜极光 · 逐句复盘与评分矩阵',
        desc: '全曲 16 句动态时间规整对齐，每张卡片内置独立参考/跟唱微缩曲线，点击即可跳转主画布开启 A–B 循环精练。'
      },
      vfdTitanium: {
        src: 'assets/theme-vfd-titanium.webp',
        alt: '荧光示波台主题钛金暗夜机身：暖光动圈检流表、四枚旋钮与峰值保持频谱仪',
        title: '荧光示波台 · 钛金暗夜硬件机身',
        desc: '左机架整合三通道彩灯电平推子、二阶阻尼暖光线圈表头与四枚步进旋钮；右屏为荧光青/橙 VFD 示波器与重力峰值频谱帽。'
      },
      vfdCeramic: {
        src: 'assets/theme-vfd-ceramic.webp',
        alt: '荧光示波台主题博朗陶瓷银机身一键切换效果',
        title: '荧光示波台 · 博朗陶瓷银机身',
        desc: '同一套硬件示波机架支持一键切换陶瓷银浅灰机身，配合深黑内嵌 OLED 屏幕形成强烈工业对比。'
      },
      chromaticDay: {
        src: 'assets/theme-chromatic-day.webp',
        alt: '流体画廊主题昼光宣白：十二音联觉渐变彩带、3D 谐波山脊与同步唱词栏',
        title: '流体画廊 · 昼光宣白三栏总谱',
        desc: '每个音级对应专属联觉色彩并贯穿全曲 DNA 条码、书法渐变主曲线与 8 层立体谐波山脊，右侧常驻带评分线的同步唱词栏。'
      },
      chromaticVelvet: {
        src: 'assets/theme-chromatic-velvet.webp',
        alt: '流体画廊主题丝绒夜幕暗色画廊效果',
        title: '流体画廊 · 丝绒夜幕画廊模式',
        desc: '低照度丝绒暗底衬托十二音彩色曲线与泛音山脊，适合夜间沉浸练唱与录制竖屏音乐艺术短片。'
      }
    };
    let curShot = 'aurora';
    const gImg = $('galleryImg'), gFrame = $('galleryFrame'), gCap = $('galleryCaption');
    document.querySelectorAll('[data-shot]').forEach(tab => {
      tab.addEventListener('click', () => {
        const k = tab.dataset.shot;
        if (k === curShot) return;
        curShot = k;
        document.querySelectorAll('[data-shot]').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        const info = shots[k];
        gFrame.classList.add('switching');
        setTimeout(() => {
          gImg.src = info.src; gImg.alt = info.alt;
          gCap.innerHTML = `<strong>${info.title}</strong><span>${info.desc}</span>`;
          gFrame.classList.remove('switching');
        }, 150);
      });
    });
    const lb = $('lightbox');
    const openLb = () => {
      const info = shots[curShot];
      $('lbImg').src = info.src; $('lbImg').alt = info.alt;
      $('lbCaption').textContent = `${info.title} — ${info.desc}`;
      lb.showModal();
    };
    gFrame.addEventListener('click', openLb);
    gFrame.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLb(); } });
    $('lbClose').addEventListener('click', () => lb.close());
    lb.addEventListener('click', e => { if (e.target === lb) lb.close(); });

    // Model tabs, clipboard & OS detection
    document.querySelectorAll('[data-model-tab]').forEach(tab => {
      tab.addEventListener('click', () => {
        const auto = tab.dataset.modelTab === 'auto';
        document.querySelectorAll('[data-model-tab]').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        $('modelAutoPanel').hidden = !auto;
        $('modelManualPanel').hidden = auto;
      });
    });
    document.querySelectorAll('.copy-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(btn.dataset.copy); toast('已复制至剪贴板'); }
        catch { toast('请手动选中文本复制'); }
      });
    });

    const ua = navigator.userAgent || '';
    const isMac = /Macintosh|Mac OS X/i.test(ua) && !/iPhone|iPad/i.test(ua);
    if (isMac) {
      $('dlMacCard')?.classList.add('recommended');
      if ($('macDetectBadge')) $('macDetectBadge').hidden = false;
      $('heroPrimaryLabel').textContent = '下载 macOS Apple Silicon 版';
      $('heroPrimaryCta').href = 'https://github.com/lululu0515/Phonalyze/releases/latest';
    } else if (/Windows/i.test(ua)) {
      $('dlWinCard')?.classList.add('recommended');
      if ($('winDetectBadge')) $('winDetectBadge').hidden = false;
    }

    // Spectral Laser-Scan Scroll Observer + Telemetry Frequency-Lock Counter
    const revObs = new IntersectionObserver(entries => {
      for (const ent of entries) {
        if (!ent.isIntersecting) continue;
        ent.target.classList.add('is-in');
        ent.target.querySelectorAll('[data-count]').forEach(el => {
          const target = Number(el.dataset.count);
          if (reduceMotion) { el.textContent = target; return; }
          const start = performance.now();
          const run = now => {
            const p = clamp((now - start) / 760, 0, 1);
            if (p < 0.45 && target > 0) {
              // Brief precision frequency-lock digit scramble before locking onto exact target
              const jitter = Math.round(target * (0.4 + p) + Math.sin(now * 0.15) * (target * 0.08));
              el.textContent = Math.max(0, jitter);
            } else {
              const eased = 1 - (1 - p) ** 3;
              el.textContent = Math.round(target * eased);
            }
            if (p < 1) requestAnimationFrame(run);
            else el.textContent = target;
          };
          requestAnimationFrame(run);
        });
        revObs.unobserve(ent.target);
      }
    }, { threshold: 0.13 });
    document.querySelectorAll('.scan-reveal').forEach(el => revObs.observe(el));

    new IntersectionObserver(e => { state.heroVisible = e[0].isIntersecting; }, { threshold: 0.04 }).observe($('workstationWrap'));
    new IntersectionObserver(e => { bentoVisible = e[0].isIntersecting; }, { threshold: 0.05 }).observe($('features'));
  }

  /* ===================================================================
     12. BOOTSTRAP
     =================================================================== */
  initCoverAndAppearancePop();
  initInsightsView();
  ThemeEngine.applySite('aurora', null);
  ThemeEngine.setPreview('aurora', false);
  setupWorkstation();
  setupChromeAndKinetic();
  updateReadouts();
  drawHeroRoll();
  drawHeroWave();
  drawBentoPitch();
  drawBentoStemAndDuet();
  drawThemePreview();
  Wavefield.draw();

  // Synthesize full 24 kHz DSP audio & multiresolution STFT spectrogram right after first paint!
  DEMO.synthesizeAsync(() => {
    AudioEngine.onBufferReady();
    drawHeroRoll();
    drawThemePreview();
    if (state.view === 'video') drawVideoStudioMovie();
  });

  const redrawAll = () => {
    drawHeroRoll();
    drawHeroWave();
    drawInsightsCentHistogram();
    drawVideoStudioMovie();
    drawBentoPitch();
    drawBentoStemAndDuet();
    drawThemePreview();
    Wavefield.draw();
  };
  window.addEventListener('phonalyze-theme', redrawAll);
  window.addEventListener('resize', redrawAll, { passive: true });
  requestAnimationFrame(tick);
})();
