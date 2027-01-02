(() => {
  'use strict';
  const { at, clamp, note, time } = Music;

  function median(values) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
  }
  function percentile(values, p) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const idx = clamp(Math.floor((sorted.length - 1) * p), 0, sorted.length - 1);
    return sorted[idx];
  }
  function stddev(values) {
    if (values.length < 2) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
    return Math.sqrt(variance);
  }
  function rateLevel(match) {
    return match >= 75 ? 'green' : match >= 50 ? 'yellow' : 'red';
  }

  // Convert keyId (0..11 major, 12..23 minor) to movable-Do tonic pitch class.
  function majorTonic(keyId) {
    if (typeof keyId !== 'number' || !Number.isFinite(keyId)) return 0;
    const k = ((Math.round(keyId) % 24) + 24) % 24;
    return k >= 12 ? (k - 12 + 3) % 12 : k;
  }
  const JIANPU_SHARP = ['1', '♯1', '2', '♯2', '3', '4', '♯4', '5', '♯5', '6', '♯6', '7'];
  const JIANPU_FLAT = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];
  const KEY_NAMES = 'C D♭ D E♭ E F F♯ G A♭ A B♭ B'.split(' ');

  function formatPitch(midiVal, prefs, format = 'note', keyId = 0) {
    if (!midiVal || !Number.isFinite(midiVal)) return '—';
    const rounded = Math.round(midiVal);
    if (format !== 'jianpu') return note(rounded, prefs);
    const tonic = majorTonic(keyId);
    const baseMidi = 60 + tonic; // C4..B4 relative tonic octave
    const rel = rounded - baseMidi;
    const oct = Math.floor(rel / 12);
    const deg = ((rel % 12) + 12) % 12;
    const names = prefs?.notation === 'flat' ? JIANPU_FLAT : JIANPU_SHARP;
    const mark = oct > 0 ? "'".repeat(Math.min(oct, 3)) : oct < 0 ? ','.repeat(Math.min(-oct, 3)) : '';
    return names[deg] + mark;
  }

  function tokenizeLyric(text) {
    const tokens = [];
    const re = /[A-Za-z0-9]+(?:'[A-Za-z]+)?|[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]|[^\s]/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const ch = m[0];
      const singable = /[A-Za-z0-9\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/.test(ch);
      tokens.push({ text: ch, singable });
    }
    return tokens;
  }

  function medianMidiInWindow(track, start, end, shift = 0) {
    if (!track?.frames?.length || end <= start) return 0;
    const vals = [];
    const step = Math.max(0.016, track.hop || 0.016);
    const off = track.offset || 0;
    for (let t = start; t <= end; t += step) {
      const f = at(track, t - off);
      if (f?.value > 0) vals.push(f.value + shift);
    }
    return vals.length ? median(vals) : 0;
  }

  function signedErrorCents(myVal, targetVal, ignoreOctave = false) {
    let diff = myVal - targetVal;
    if (ignoreOctave) diff = ((diff + 6) % 12 + 12) % 12 - 6;
    return diff * 100;
  }
  const CREDIT_RE = /^(?:(?:作词|词|作曲|曲|编曲|制作人?|监制|混音|母带|录音|和声|合声|吉他|贝斯|鼓|弦乐|钢琴|键盘|笛|二胡|古筝|琵琶|萨克斯|小提琴|大提琴|管弦乐|出品|发行|策划|统筹|文案|封面|设计|视觉|推广|营销|宣发|版权|录音室|混音室|母带室|人声编辑|音频编辑|音乐总监|演唱|原唱|翻唱|主唱|歌手|词曲|词\s*[/／&]\s*曲|编曲\s*[/／&]\s*混音|OP|SP|TI|AR|AL|BY|LRC|Vocal|Lyrics?|Composed?|Composer|Arranged?|Arranger|Produced?|Producer|Mixed|Mix|Mastered?|Master|Recorded|Guitar|Bass|Drums?|Piano|Keys|Strings)(?:\s*[/／&,，、]\s*(?:作词|词|作曲|曲|编曲|制作人?|监制|混音|母带|录音|和声|吉他|贝斯|鼓|弦乐|钢琴|键盘|出品|发行|策划|统筹|文案|封面|演唱|原唱|翻唱|主唱|歌手|OP|SP|Vocal|Lyrics?|Composed?|Arranged?|Produced?|Mixed|Mastered?))*(?:\s*[:：]|\s+by\s+\S))/i;
  const INSTRUMENTAL_RE = /^(?:[([【（]\s*(?:间奏|前奏|尾奏|纯音乐|音乐|伴奏|solos?|inst\.?|instrumental)\s*[)\]】）]|(?:纯音乐，?请欣赏|纯音乐|间奏|前奏|尾奏))$/i;
  const COPYRIGHT_RE = /(?:未经著作权人许可|不得翻唱|翻录必究|版权所有|本作品经.+授权)/;

  function isCreditLine(text) {
    const t = String(text || '').trim();
    if (!t) return true;
    return CREDIT_RE.test(t) || INSTRUMENTAL_RE.test(t) || COPYRIGHT_RE.test(t);
  }
  function filterLyricLines(lyricLines, hideCredits = true) {
    if (!Array.isArray(lyricLines) || !lyricLines.length) return { lines: [], credits: [] };
    if (!hideCredits) return { lines: lyricLines.map((l, i) => ({ ...l, origIndex: i })), credits: [] };
    const lines = [];
    const credits = [];
    for (let i = 0; i < lyricLines.length; i++) {
      const line = lyricLines[i];
      const t = String(line?.text || '').trim();
      const isLeadingTitle = i === 0 && (line?.start ?? 0) <= 2000 && /^[^，。！？,.!?]{1,28}\s+-\s+[^，。！？,.!?]{1,28}$/.test(t);
      if (isCreditLine(t) || isLeadingTitle) {
        if (t) credits.push(t);
      } else {
        lines.push({ ...line, origIndex: i });
      }
    }
    if (!lines.length) return { lines: lyricLines.map((l, i) => ({ ...l, origIndex: i })), credits: [] };
    return { lines, credits };
  }

  function autoAlignLyrics(ref, lyricLines, lyricDelayMs = 0) {
    if (!ref?.frames?.length || !Array.isArray(lyricLines) || lyricLines.length < 2) return null;
    const { lines: filtered } = filterLyricLines(lyricLines, true);
    if (filtered.length < 2) return null;
    const dt = 0.1;
    const dur = ref.duration || 0;
    const nBins = Math.ceil(dur / dt) + 1;
    if (nBins < 10) return null;
    const voiced = new Uint8Array(nBins);
    for (let k = 0; k < nBins; k++) {
      if ((at(ref, k * dt)?.value || 0) > 0) voiced[k] = 1;
    }
    const onset = new Uint8Array(nBins);
    let firstVoicedIdx = -1;
    for (let k = 0; k < nBins; k++) {
      if (voiced[k]) {
        if (firstVoicedIdx < 0) firstVoicedIdx = k;
        if (k < 2 || (!voiced[k - 1] && !voiced[k - 2])) onset[k] = 1;
      }
    }
    if (firstVoicedIdx < 0) return null;
    const firstVoicedSec = firstVoicedIdx * dt;
    const starts = filtered.map(l => (l.start + lyricDelayMs) / 1000);
    const ends = filtered.map((l, i) => {
      const rawEnd = Number.isFinite(l.end) ? (l.end + lyricDelayMs) / 1000 : (filtered[i + 1] ? (filtered[i + 1].start + lyricDelayMs) / 1000 : dur);
      return Math.min(rawEnd, starts[i] + 10);
    });
    const firstLyricSec = starts[0];

    function score(rate, offsetSec) {
      let total = 0, used = 0;
      for (let i = 0; i < starts.length; i++) {
        const s = starts[i] * rate + offsetSec;
        const e = ends[i] * rate + offsetSec;
        if (e < 0 || s > dur) continue;
        used++;
        // Check onset proximity (within +-0.5s) and overall voiced coverage inside [s, e].
        const si = Math.round(s / dt);
        let hitOnset = 0;
        for (let k = Math.max(0, si - 5); k <= Math.min(nBins - 1, si + 5); k++) {
          if (onset[k]) { hitOnset = 1; break; }
        }
        const a = Math.max(0, si);
        const b = Math.min(nBins - 1, Math.round(e / dt));
        let vCount = 0, span = 0;
        for (let k = a; k <= b; k++) {
          span++;
          if (voiced[k]) vCount++;
        }
        const cov = span ? vCount / span : 0;
        // Slight penalty for starting mid-silence before a vocal onset.
        total += hitOnset * 0.45 + cov * 0.55;
      }
      if (used < Math.min(2, starts.length)) return -1;
      const usedWeight = Math.min(1, used / Math.min(starts.length, Math.max(3, Math.floor(starts.length * 0.5))));
      return (total / used) * usedWeight;
    }

    const baseScore = score(1, 0);
    const introShift = firstVoicedSec - firstLyricSec;
    const offsets = [];
    for (let o = -18; o <= 18; o += 0.4) offsets.push(o);
    if (Math.abs(introShift) > 12) {
      for (let o = introShift - 6; o <= introShift + 6; o += 0.4) offsets.push(o);
    }

    let bestRate = 1, bestOffset = 0, bestAdj = -Infinity, bestRaw = -Infinity;
    for (let r = 0.95; r <= 1.051; r += 0.01) {
      const rateBonus = Math.abs(r - 1) < 1e-4 ? 0.025 : 0;
      for (const o of offsets) {
        const sc = score(r, o);
        if (sc + rateBonus > bestAdj) {
          bestAdj = sc + rateBonus;
          bestRaw = sc;
          bestRate = r;
          bestOffset = o;
        }
      }
    }
    // Fine search around best (rate, offset).
    const r0 = bestRate, o0 = bestOffset;
    for (let r = Math.max(0.94, r0 - 0.012); r <= Math.min(1.06, r0 + 0.0121); r += 0.002) {
      const rateBonus = Math.abs(r - 1) < 1e-4 ? 0.025 : 0;
      for (let o = o0 - 0.6; o <= o0 + 0.61; o += 0.05) {
        const sc = score(r, o);
        if (sc + rateBonus > bestAdj) {
          bestAdj = sc + rateBonus;
          bestRaw = sc;
          bestRate = r;
          bestOffset = o;
        }
      }
    }
    if (bestRaw < 0) return null;
    const cleanRate = Math.abs(bestRate - 1) < 0.004 ? 1 : Math.round(bestRate * 1000) / 1000;
    const cleanOffsetMs = Math.round(bestOffset * 1000);
    return {
      offsetMs: cleanOffsetMs,
      rate: cleanRate,
      matchBefore: Math.max(0, Math.round(baseScore * 100)),
      matchAfter: Math.max(0, Math.round(bestRaw * 100)),
      improved: bestRaw > baseScore + 0.03
    };
  }

  function buildLyricSheet({ ref, take = null, prefs = {}, lyricLines = [], lyricDelayMs = 0 }) {
    const dual = !!take;
    const shift = dual ? (take.shift || 0) : 0;
    const tol = Number(prefs?.tolerance) || 50;
    const warnTol = tol * 2;
    const ignoreOctave = !!prefs?.ignoreOctave;
    const hideCredits = prefs?.hideLyricCredits !== false;
    const { lines: activeLines, credits } = filterLyricLines(lyricLines, hideCredits);
    const seg = ref?.keys?.[0] || null;
    const keyId = seg ? seg.key : 0;
    const keyName = seg ? seg.name : 'C 大调 (默认)';
    const refRange = trackRange(ref);
    const highThreshold = refRange ? refRange.high - 0.5 : Infinity;

    if (!ref?.frames?.length || !activeLines.length) {
      return { mode: dual ? 'dual' : 'single', shift, tolerance: tol, warnTol, ignoreOctave, credits, hasLyrics: false, estimated: false, keyId, keyName, highThreshold, rows: [] };
    }

    const dur = ref.duration || Infinity;
    let anyEstimated = false;
    const rows = [];

    for (let i = 0; i < activeLines.length; i++) {
      const line = activeLines[i];
      const start = clamp((line.start + lyricDelayMs) / 1000, 0, dur);
      const rawEnd = Number.isFinite(line.end)
        ? (line.end + lyricDelayMs) / 1000
        : (activeLines[i + 1] ? (activeLines[i + 1].start + lyricDelayMs) / 1000 : dur);
      const end = clamp(Math.min(rawEnd, start + 16), start, dur);
      if (end - start < 0.15) continue;

      const hasWords = Array.isArray(line.words) && line.words.length > 0;
      let tokenItems = [];
      let estimated = false;

      if (hasWords) {
        for (let w = 0; w < line.words.length; w++) {
          const word = line.words[w];
          const ws = clamp((word.start + lyricDelayMs) / 1000, start, end);
          const we = w + 1 < line.words.length
            ? clamp((line.words[w + 1].start + lyricDelayMs) / 1000, ws + 0.08, end)
            : end;
          const parts = tokenizeLyric(word.text);
          const singables = parts.filter(p => p.singable);
          let si = 0;
          for (const part of parts) {
            if (!part.singable) {
              tokenItems.push({ text: part.text, singable: false, refMidi: 0, takeMidi: 0, delta: null, level: 'none', isHigh: false });
              continue;
            }
            const frac0 = si / Math.max(1, singables.length);
            const frac1 = (si + 1) / Math.max(1, singables.length);
            const ts = ws + (we - ws) * frac0;
            const te = ws + (we - ws) * frac1;
            si++;
            const refMidi = medianMidiInWindow(ref, ts, te, shift);
            const takeMidi = dual ? medianMidiInWindow(take, ts, te, 0) : 0;
            const delta = dual && refMidi > 0 && takeMidi > 0 ? Math.round(signedErrorCents(takeMidi, refMidi, ignoreOctave)) : null;
            const level = delta == null ? 'none' : Math.abs(delta) <= tol ? 'good' : Math.abs(delta) <= warnTol ? 'warn' : 'bad';
            const isHigh = refMidi > 0 && refMidi >= highThreshold;
            tokenItems.push({ text: part.text, singable: true, refMidi, takeMidi, delta, level, isHigh });
          }
        }
      } else {
        estimated = true;
        anyEstimated = true;
        const parts = tokenizeLyric(line.text);
        const singables = parts.filter(p => p.singable);
        // Map ordinary line-level LRC onto voiced singing timestamps, truncating
        // trailing silence/interlude (>1.3s gap after >=0.45s voiced singing).
        const voicedTimes = [];
        const step = Math.max(0.02, ref.hop || 0.02);
        let firstVoiced = null, lastVoiced = null;
        for (let t = start; t <= end; t += step) {
          const voiced = (at(ref, t)?.value || 0) > 0 || (dual && (at(take, t - (take.offset || 0))?.value || 0) > 0);
          if (voiced) {
            if (firstVoiced == null) firstVoiced = t;
            else if (lastVoiced != null && lastVoiced - firstVoiced >= 0.45 && t - lastVoiced > 1.3) break;
            lastVoiced = t;
            voicedTimes.push(t);
          }
        }
        const nSing = Math.max(1, singables.length);
        let si = 0;
        for (const part of parts) {
          if (!part.singable) {
            tokenItems.push({ text: part.text, singable: false, refMidi: 0, takeMidi: 0, delta: null, level: 'none', isHigh: false });
            continue;
          }
          let ts, te;
          if (voicedTimes.length >= 2) {
            const i0 = Math.min(voicedTimes.length - 1, Math.floor(si * voicedTimes.length / nSing));
            const i1 = Math.min(voicedTimes.length - 1, Math.max(i0, Math.ceil((si + 1) * voicedTimes.length / nSing) - 1));
            ts = voicedTimes[i0];
            te = voicedTimes[i1] + step;
          } else {
            const spanDur = Math.max(0.12, end - start);
            ts = start + spanDur * (si / nSing);
            te = start + spanDur * ((si + 1) / nSing);
          }
          si++;
          const refMidi = medianMidiInWindow(ref, ts, te, shift);
          const takeMidi = dual ? medianMidiInWindow(take, ts, te, 0) : 0;
          const delta = dual && refMidi > 0 && takeMidi > 0 ? Math.round(signedErrorCents(takeMidi, refMidi, ignoreOctave)) : null;
          const level = delta == null ? 'none' : Math.abs(delta) <= tol ? 'good' : Math.abs(delta) <= warnTol ? 'warn' : 'bad';
          const isHigh = refMidi > 0 && refMidi >= highThreshold;
          tokenItems.push({ text: part.text, singable: true, refMidi, takeMidi, delta, level, isHigh });
        }
      }

      const compared = tokenItems.filter(t => t.delta != null);
      const hits = compared.filter(t => Math.abs(t.delta) <= tol).length;
      const match = compared.length ? 100 * hits / compared.length : null;
      const hasIssue = compared.some(t => t.level === 'bad' || t.level === 'warn');

      rows.push({
        index: rows.length,
        origIndex: typeof line.origIndex === 'number' ? line.origIndex : i,
        start,
        end,
        text: line.text,
        estimated,
        match,
        hasIssue,
        level: match == null ? 'none' : rateLevel(match),
        tokens: tokenItems
      });
    }

    return {
      mode: dual ? 'dual' : 'single',
      shift,
      tolerance: tol,
      warnTol,
      ignoreOctave,
      credits,
      hasLyrics: rows.length > 0,
      estimated: anyEstimated,
      keyId,
      keyName,
      highThreshold,
      rows
    };
  }

  function sheetToText(sheet, prefs, format = 'note', showCents = true) {
    const out = [];
    const shiftTxt = sheet.shift ? (sheet.shift > 0 ? `升 ${sheet.shift}` : `降 ${Math.abs(sheet.shift)}`) : '原调';
    out.push(`歌词音高对照谱（${sheet.mode === 'dual' ? '双轨对比 · ' + shiftTxt : '单轨模式'} · 标音：${format === 'jianpu' ? '简谱(' + sheet.keyName + ')' : '音名'}）`);
    if (sheet.estimated) out.push('注：当前为普通逐行 LRC，各字时间按句内有声区间估算分配。');
    if (sheet.credits?.length) {
      out.push('');
      out.push('曲目信息：');
      for (const c of sheet.credits) out.push('  ' + c);
    }
    out.push('');
    for (const row of sheet.rows) {
      const head = `[${time(row.start, false)}]${row.match != null ? ` 命中 ${Math.round(row.match)}%` : ''}`;
      const lyricsLine = row.tokens.map(t => t.text.padEnd(5, ' ')).join(' ');
      const refLine = row.tokens.map(t => (t.singable ? formatPitch(t.refMidi, prefs, format, sheet.keyId) : '').padEnd(5, ' ')).join(' ');
      out.push(head);
      out.push('歌词  ' + lyricsLine);
      out.push((sheet.mode === 'dual' ? '原唱  ' : '音高  ') + refLine);
      if (sheet.mode === 'dual') {
        const takeLine = row.tokens.map(t => (t.singable ? formatPitch(t.takeMidi, prefs, format, sheet.keyId) : '').padEnd(5, ' ')).join(' ');
        out.push('我的  ' + takeLine);
        if (showCents) {
          const centLine = row.tokens.map(t => (t.delta == null ? '' : (t.delta > 0 ? '+' : '') + t.delta).padEnd(5, ' ')).join(' ');
          out.push('偏差  ' + centLine);
        }
      }
      out.push('');
    }
    return new Blob(['\uFEFF' + out.join('\n')], { type: 'text/plain;charset=utf-8' });
  }

  function autoSegment(ref, take) {
    const duration = ref.duration || 0;
    const hop = 0.08;
    const phrases = [];
    let start = null, lastVoiced = 0;
    for (let t = 0; t <= duration; t += hop) {
      const refVal = at(ref, t)?.value || 0;
      const takeVal = take ? at(take, t - (take.offset || 0))?.value || 0 : 0;
      const voiced = refVal > 0 || takeVal > 0;
      if (voiced) {
        if (start == null) start = t;
        lastVoiced = t;
        if (t - start >= 10) {
          phrases.push({ start, end: t, text: '第 ' + (phrases.length + 1) + ' 句', auto: true });
          start = null;
        }
      } else if (start != null && t - lastVoiced >= 0.7) {
        if (lastVoiced - start >= 0.6) {
          phrases.push({ start, end: Math.min(duration, lastVoiced + 0.15), text: '第 ' + (phrases.length + 1) + ' 句', auto: true });
        }
        start = null;
      }
    }
    if (start != null && lastVoiced - start >= 0.6) {
      phrases.push({ start, end: Math.min(duration, lastVoiced + 0.15), text: '第 ' + (phrases.length + 1) + ' 句', auto: true });
    }
    return phrases;
  }

  function segmentPhrases(ref, take, lyricLines, lyricDelayMs = 0, hideCredits = true) {
    const { lines: filtered } = filterLyricLines(lyricLines, hideCredits);
    if (filtered.length) {
      const dur = ref.duration || Infinity;
      const out = [];
      for (let i = 0; i < filtered.length; i++) {
        const line = filtered[i];
        const s = clamp((line.start + lyricDelayMs) / 1000, 0, dur);
        const rawEnd = Number.isFinite(line.end)
          ? (line.end + lyricDelayMs) / 1000
          : (filtered[i + 1] ? (filtered[i + 1].start + lyricDelayMs) / 1000 : dur);
        const e = clamp(Math.min(rawEnd, s + 16), s, dur);
        if (e - s < 0.25) continue;
        out.push({ start: s, end: e, text: line.text || ('第 ' + (out.length + 1) + ' 句'), auto: false });
      }
      if (out.length) return out;
    }
    return autoSegment(ref, take);
  }

  function trackRange(track) {
    if (!track?.frames?.length) return null;
    const vals = [];
    for (const f of track.frames) {
      if (f.value > 0) vals.push(f.value);
    }
    if (vals.length < 4) return null;
    return {
      low: percentile(vals, 0.05),
      high: percentile(vals, 0.95),
      min: Math.min(...vals),
      max: Math.max(...vals)
    };
  }

  // Periodic 4.0-8.5 Hz symmetric pitch oscillation is normal vocal vibrato,
  // not pitch instability. Filter it out before flagging jitter.
  function isVibratoLike(residual, stepSec = 0.02) {
    if (!Array.isArray(residual) || residual.length < 16 || stepSec <= 0) return false;
    const dur = residual.length * stepSec;
    if (dur < 0.35) return false;
    let pos = 0, neg = 0, crossings = 0, prevSign = 0, peak = 0;
    for (const v of residual) {
      const av = Math.abs(v);
      if (av > peak) peak = av;
      if (v > 12) pos++;
      else if (v < -12) neg++;
      const sign = v > 12 ? 1 : v < -12 ? -1 : 0;
      if (sign && prevSign && sign !== prevSign) crossings++;
      if (sign) prevSign = sign;
    }
    const active = pos + neg;
    if (active < 10 || peak > 115) return false;
    const balance = pos / active;
    if (balance < 0.3 || balance > 0.7) return false;
    const hz = (crossings / 2) / dur;
    return hz >= 3.8 && hz <= 8.8;
  }

  function detectEntryDrift(samples) {
    if (samples.length < 12) return null;
    const t0 = samples[0].t;
    const head = samples.filter(s => s.t - t0 <= 0.28).map(s => s.err);
    const mid = samples.filter(s => s.t - t0 > 0.32 && s.t - t0 <= 1.2).map(s => s.err);
    if (head.length < 3 || mid.length < 5) return null;
    const headMean = head.reduce((a, b) => a + b, 0) / head.length;
    const midMean = mid.reduce((a, b) => a + b, 0) / mid.length;
    if (Math.abs(headMean) >= 60 && Math.abs(midMean) <= 35 && Math.abs(headMean - midMean) >= 45) {
      return { dir: headMean < 0 ? 'flat' : 'sharp', cents: Math.round(headMean) };
    }
    return null;
  }

  function detectLeapMiss(samples, prefs) {
    if (samples.length < 10) return null;
    let worst = null;
    for (let i = 0; i < samples.length - 4; i++) {
      const a = samples[i];
      let jumpIdx = -1;
      for (let j = i + 1; j < samples.length && samples[j].t - a.t <= 0.35; j++) {
        if (Math.abs(samples[j].ref - a.ref) >= 5) {
          jumpIdx = j;
          break;
        }
      }
      if (jumpIdx < 0) continue;
      const b = samples[jumpIdx];
      const land = samples.filter(s => s.t >= b.t + 0.04 && s.t <= b.t + 0.34 && Math.abs(s.ref - b.ref) <= 1.5);
      if (land.length < 3) continue;
      const landMean = land.reduce((acc, s) => acc + s.err, 0) / land.length;
      if (Math.abs(landMean) >= 55 && (!worst || Math.abs(landMean) > Math.abs(worst.cents))) {
        worst = {
          dir: landMean < 0 ? 'flat' : 'sharp',
          cents: Math.round(landMean),
          from: note(Math.round(a.ref), prefs),
          to: note(Math.round(b.ref), prefs)
        };
      }
      i = jumpIdx + 2;
    }
    return worst;
  }

  function detectSustainDrop(samples) {
    if (samples.length < 18) return null;
    let runStart = 0;
    for (let i = 1; i <= samples.length; i++) {
      const cont = i < samples.length
        && samples[i].t - samples[i - 1].t <= 0.12
        && Math.abs(samples[i].ref - samples[runStart].ref) <= 1.2;
      if (cont) continue;
      const seg = samples.slice(runStart, i);
      if (seg.length >= 16 && seg[seg.length - 1].t - seg[0].t >= 0.75) {
        const half = seg.length >> 1;
        const firstMean = seg.slice(0, half).reduce((a, s) => a + s.err, 0) / half;
        const secondMean = seg.slice(half).reduce((a, s) => a + s.err, 0) / (seg.length - half);
        if (firstMean - secondMean >= 35 && secondMean <= -35) {
          return { drop: Math.round(firstMean - secondMean), endCents: Math.round(secondMean) };
        }
      }
      runStart = i;
    }
    return null;
  }

  function diagnoseDual(samples, refVals, tailErrors, userHigh, ignoreOctave = false, stepSec = 0.02, prefs = {}) {
    const errors = samples.map(s => s.err);
    const tags = [];
    const tips = [];
    const med = median(errors);
    const absErrs = errors.map(Math.abs);
    const octaves = absErrs.filter(e => Math.abs(e - 1200) <= 120).length;
    if (!ignoreOctave && errors.length >= 6 && octaves / errors.length >= 0.35) {
      tags.push('疑似八度跳变');
      tips.push('存在整八度落差，若是有意低/高八度唱可在设置中开启「忽略八度」');
    }
    if (med > 45) {
      tags.push('整体偏高');
      tips.push(`整句中位偏高 +${Math.round(med)} ct，可放慢 0.75× 对照原唱压低落点`);
    } else if (med < -45) {
      tags.push('整体偏低');
      tips.push(`整句中位偏低 ${Math.round(med)} ct，注意提高起音位置与气息支撑`);
    }

    const entry = detectEntryDrift(samples);
    if (entry) {
      const label = entry.dir === 'flat' ? '进唱偏低' : '进唱偏高';
      tags.push(label);
      tips.push(`句首前 0.3s ${entry.dir === 'flat' ? '偏低' : '偏高'} ${Math.abs(entry.cents)} ct 后迅速回稳，建议起音前先默听首个音`);
    }

    const leap = detectLeapMiss(samples, prefs);
    if (leap) {
      const label = leap.dir === 'flat' ? '大跳偏低' : '大跳偏高';
      tags.push(label);
      tips.push(`${leap.from} → ${leap.to} 大跳落点${leap.dir === 'flat' ? '偏低' : '偏高'} ${Math.abs(leap.cents)} ct，建议单独慢速练这两音跨度`);
    }

    const sustain = detectSustainDrop(samples);
    if (sustain) {
      tags.push('长音尾音下滑');
      tips.push(`长音后半段下滑约 ${sustain.drop} ct，注意收尾时保持腹式气息支撑`);
    } else if (tailErrors.length >= 4 && errors.length >= 8) {
      const midSlice = errors.slice(Math.floor(errors.length * 0.25), Math.floor(errors.length * 0.7));
      const midMean = midSlice.length ? midSlice.reduce((a, b) => a + b, 0) / midSlice.length : 0;
      const tailMean = tailErrors.reduce((a, b) => a + b, 0) / tailErrors.length;
      if (midMean - tailMean >= 35 && tailMean <= -40) {
        tags.push('尾音掉音');
        tips.push('句尾收音偏低，注意收尾前保持气息不断');
      }
    }
    if (userHigh != null && refVals.length) {
      const refTop = percentile(refVals, 0.9);
      const meanErr = errors.reduce((a, b) => a + b, 0) / errors.length;
      if (refTop != null && refTop > userHigh + 0.5 && meanErr < -35) {
        tags.push('高音吃力');
        tips.push('该句高音超出当前舒适音域，可先降 1–2 半音练习过渡');
      }
    }
    const residual = errors.map(e => e - med);
    if (errors.length >= 6 && stddev(residual) > 52 && !isVibratoLike(residual, stepSec)) {
      tags.push('音高抖动');
      if (!tips.length) tips.push('句内音高起伏偏大（已排除常规颤音），建议放慢逐字跟唱稳住音心');
    }
    return { tags, tip: tips[0] || '' };
  }

  function diagnoseSingle(errors, stepSec = 0.02) {
    const tags = [];
    const tips = [];
    if (errors.length < 4) return { tags, tip: '' };
    const med = median(errors);
    if (Math.abs(med) >= 25) {
      tags.push(med > 0 ? '偏高倾向' : '偏低倾向');
      tips.push(`相对十二平均律${med > 0 ? '偏高 +' : '偏低 '}${Math.round(med)} ct`);
    }
    const residual = errors.map(e => e - med);
    if (stddev(errors) >= 26 && !isVibratoLike(residual, stepSec)) {
      tags.push('音高抖动');
      if (!tips.length) tips.push('单音稳定性略弱（已排除常规颤音），可放慢长音练习稳住音心');
    }
    return { tags, tip: tips[0] || '' };
  }

  function buildProfileAndRecommendations({ mode, shift, tolerance, overall, phrases, tagCounts, prefs }) {
    const empty = { profile: { trend: null, zone: null }, recommendations: [] };
    if (!overall || !phrases.length) return empty;
    const recs = [];
    const slices = overall.histograms || [];
    const byKey = Object.fromEntries(slices.map(sl => [sl.key, sl]));
    const worstWithTag = tg => phrases.filter(p => p.tags.includes(tg)).sort((a, b) => b.severity - a.severity)[0];
    const worstInWindow = (t0, t1) => {
      const sub = phrases.filter(p => (p.start + p.end) * 0.5 >= t0 && (p.start + p.end) * 0.5 <= t1);
      return (sub.length ? sub : phrases).slice().sort((a, b) => b.severity - a.severity)[0];
    };
    const worstInZone = (lo, hi) => {
      const sub = phrases.filter(p => p.avgRef != null && p.avgRef >= lo && p.avgRef < hi);
      return (sub.length ? sub : phrases).slice().sort((a, b) => b.severity - a.severity)[0];
    };

    // 1. Systemic key bias hint
    if (mode === 'dual' && shift === 0 && Math.abs(overall.medianBias) >= 70) {
      const st = (Math.abs(overall.medianBias) / 100).toFixed(1);
      recs.push({
        title: `整曲系统性${overall.medianBias > 0 ? '偏高' : '偏低'}约 ${st} 半音`,
        detail: '可能是移调演唱或伴奏定调差异，建议先点上方「自动匹配」对齐调性后再复盘具体句。',
        phraseIndex: null,
        action: 'autokey'
      });
    }

    // 2. Song timeline / stamina trend diagnosis (前段 / 中段 / 后段)
    let trend = null;
    const p1 = byKey.part1, p2 = byKey.part2, p3 = byKey.part3;
    if (p1?.match != null && p2?.match != null && p3?.match != null && Math.min(p1.count, p2.count, p3.count) >= 8) {
      const m1 = Math.round(p1.match), m2 = Math.round(p2.match), m3 = Math.round(p3.match);
      const seq = `${m1}% → ${m2}% → ${m3}%`;
      const laterBest = Math.max(p2.match, p3.match);
      if (laterBest - p1.match >= 12 && p3.match >= p1.match + 8) {
        trend = { kind: 'warmup', level: 'warn', label: `走势：开局慢热，越唱越稳（${seq}）` };
        const sample = worstInWindow(p1.tStart ?? 0, p1.tEnd ?? Infinity);
        recs.push({
          title: `开局慢热、后半程更稳（前段 ${m1}% → 后段 ${m3}%）`,
          detail: `前段（${p1.sub}）进歌找调偏慢，中后段明显回稳。建议开口前跟前奏多听稳基准音，先单独练熟前两句起音。`,
          phraseIndex: sample ? sample.index : null,
          tag: ''
        });
      } else if (p1.match - p3.match >= 12 || (p1.medianBias - p3.medianBias >= 25 && p3.medianBias <= -25 && p3.match < 75)) {
        trend = { kind: 'fatigue', level: 'bad', label: `走势：前稳后疲，后半程衰减（${seq}）` };
        const sample = worstInWindow(p3.tStart ?? 0, p3.tEnd ?? Infinity);
        const dropBias = Math.round(p3.medianBias);
        recs.push({
          title: `前稳后疲，后段气息/体力略衰减（前段 ${m1}% → 后段 ${m3}%）`,
          detail: `前段表现不错，但后段（${p3.sub}，中位偏移 ${dropBias > 0 ? '+' : ''}${dropBias} ct）下滑明显。建议中后段留出换气余量、减少喉部硬顶。`,
          phraseIndex: sample ? sample.index : null,
          tag: ''
        });
      } else if (Math.min(p1.match, p3.match) - p2.match >= 10 && p2.match < 75) {
        trend = { kind: 'mid_dip', level: 'warn', label: `走势：中段副歌起伏偏大（${seq}）` };
        const sample = worstInWindow(p2.tStart ?? 0, p2.tEnd ?? Infinity);
        recs.push({
          title: `中段波动最明显（中段 ${m2}%，低于前段 ${m1}% / 后段 ${m3}%）`,
          detail: `中段（${p2.sub}）往往是情绪拉升或副歌集中区，建议单独放慢 0.75× 逐句磨合中段高潮句。`,
          phraseIndex: sample ? sample.index : null,
          tag: ''
        });
      } else {
        trend = {
          kind: 'steady',
          level: overall.match >= 75 ? 'good' : 'warn',
          label: `走势：全程起伏均衡（${seq}）`
        };
      }
    }

    // 3. Low / Mid / High pitch zone diagnosis
    let zone = null;
    const zLow = byKey.low, zMid = byKey.mid, zHigh = byKey.high;
    const validZones = [zLow, zMid, zHigh].filter(z => z && z.match != null && z.count >= 8);
    if (validZones.length >= 2) {
      const best = validZones.reduce((a, b) => (b.match > a.match || (Math.abs(b.match - a.match) < 0.5 && (b.meanAbs || 0) < (a.meanAbs || 0)) ? b : a));
      const worst = validZones.reduce((a, b) => (b.match < a.match || (Math.abs(b.match - a.match) < 0.5 && (b.meanAbs || 0) > (a.meanAbs || 0)) ? b : a));
      const zSummary = validZones.map(z => `${z.label[0]} ${Math.round(z.match)}%`).join(' / ');
      if (best.match - worst.match >= 12 && worst.match < 75) {
        const bias = Math.round(worst.medianBias);
        const dirWord = bias <= -20 ? '偏低' : bias >= 20 ? '偏高' : '不稳';
        zone = { kind: worst.key, level: worst.match < 50 ? 'bad' : 'warn', label: `音区：${worst.label}${dirWord}（${zSummary}）` };
        const sample = worstInZone(worst.vLow ?? -Infinity, worst.vHigh ?? Infinity);
        let detail;
        if (worst.key === 'high') {
          detail = bias <= -20
            ? `低/中音更稳，但高音区（${worst.sub}）中位偏低 ${bias} ct，建议先降 1–2 半音慢练高音段落或磨合换声点。`
            : bias >= 20
              ? `高音区（${worst.sub}）容易推得偏高 +${bias} ct，注意放松喉位避免挤卡。`
              : `高音区（${worst.sub}）稳定性弱于中低音，建议放慢单独循环该音区乐句。`;
        } else if (worst.key === 'low') {
          detail = bias >= 20
            ? `低音区（${worst.sub}）容易下沉不够、偏高 +${bias} ct，可尝试放松喉位用胸声托住，或整体升 1–2 半音。`
            : `低音区（${worst.sub}）命中率低于${best.label}，注意低音气息下沉与咬字清晰度。`;
        } else {
          detail = `中音区（${worst.sub}）命中率 ${Math.round(worst.match)}%，低于${best.label}（${Math.round(best.match)}%），建议先稳住主歌中音主干音。`;
        }
        recs.push({
          title: `${worst.label}（${worst.sub}）最薄弱，命中率 ${Math.round(worst.match)}%`,
          detail,
          phraseIndex: sample ? sample.index : null,
          tag: ''
        });
      } else {
        zone = {
          kind: 'balanced',
          level: overall.match >= 75 ? 'good' : 'warn',
          label: `音区：低中高均衡（${zSummary}）`
        };
      }
    }

    // 4. Top specific technique patterns
    const priorityTags = [
      ['大跳偏低', '大跳音程落点偏低', '旋律大幅上行时容易没够到目标音，建议把起跳音和落点音单独慢速交替练。'],
      ['大跳偏高', '大跳音程落点偏高', '大跳时容易用力过猛冲过头，建议放慢 0.75× 听清落点音高再连唱。'],
      ['长音尾音下滑', '长音后半段容易掉音', '长音收尾气息支撑略松，练习时可在句尾刻意保持腹式支点直到换气。'],
      ['尾音掉音', '句尾收音偏低', '句尾容易提前泄气导致掉音，建议收尾音多保持半拍再轻收。'],
      ['进唱偏低', '进唱找音偏慢（从下往上滑）', '句首前 0.3 秒偏低、随后恢复正常，建议进唱前在心里先默唱第一个音。'],
      ['进唱偏高', '进唱起音偏高', '句首起音略冲，建议放松起音、先听准前奏基准音再进入。'],
      ['高音吃力', '高音段落偏低', '高音接近音域上限，可尝试降 1–2 半音或打开共鸣空间减轻喉部压力。'],
      ['整体偏低', '多句存在整体偏低', '建议对照原唱 0.75× 慢速跟唱，重点校准每句的核心主干音。'],
      ['整体偏高', '多句存在整体偏高', '情绪或气息推得略紧导致偏高，可稍微放松音量、以原唱为锚点回落。'],
      ['音高抖动', '部分乐句音心不够稳', '已尽量排除自然颤音，建议用单音长音（啊/呜）练稳定后再带入歌词。']
    ];
    for (const [tg, title, detail] of priorityTags) {
      if (recs.length >= 4) break;
      const entry = tagCounts.find(x => x.tag === tg);
      if (!entry) continue;
      const sample = worstWithTag(tg);
      recs.push({
        title: `${title}（共 ${entry.count} 句）`,
        detail: sample?.tip ? `${sample.tip}。${detail}` : detail,
        phraseIndex: sample ? sample.index : null,
        tag: tg
      });
    }

    if (!recs.length && overall.match >= 80) {
      recs.push({
        title: `整体音准表现很稳（±${tolerance} ct 命中率 ${Math.round(overall.match)}%）`,
        detail: tolerance > 25
          ? '已达到不错的水准，可在「分析设置」中把音准容差切到 ±25 ct（严格）进一步打磨细节。'
          : '在 ±25 ct 严格标准下依然很稳，可结合歌词音高谱细调情感与咬字过渡。',
        phraseIndex: null,
        tag: ''
      });
    }
    return { profile: { trend, zone }, recommendations: recs.slice(0, 4) };
  }
  function buildRecommendations(args) {
    return buildProfileAndRecommendations(args).recommendations;
  }

  function analyze({ ref, take = null, lyricLines = [], lyricDelayMs = 0, prefs = {} }) {
    const dual = !!take;
    const dualTol = Number(prefs?.tolerance) || 50;
    const ignoreOctave = !!prefs?.ignoreOctave;
    const hideCredits = prefs?.hideLyricCredits !== false;
    const activeTol = dual ? dualTol : 25;
    if (!ref?.frames?.length) {
      return { mode: dual ? 'dual' : 'single', shift: 0, tolerance: activeTol, ignoreOctave, overall: null, refRange: null, takeRange: null, phrases: [], topIssues: [], tagCounts: [], profile: { trend: null, zone: null }, recommendations: [], hasLyrics: false };
    }
    const shift = dual ? (take.shift || 0) : 0;
    const refRange = trackRange(ref);
    const takeRange = dual ? trackRange(take) : null;
    const rawPhrases = segmentPhrases(ref, take, lyricLines, lyricDelayMs, hideCredits);
    const activePart = (ref.activeVoicePart === 'male' || ref.activeVoicePart === 'female') ? ref.activeVoicePart : 'all';
    const duetSegs = Array.isArray(ref.duet?.segments) ? ref.duet.segments : [];
    const roleForWindow = (start, end) => {
      if (!duetSegs.length) return 'duet';
      const mid = (start + end) * 0.5;
      let best = null, bestOverlap = 0;
      for (const ds of duetSegs) {
        const ov = Math.min(end, ds.end) - Math.max(start, ds.start);
        if (ov > bestOverlap) { bestOverlap = ov; best = ds; }
        else if (!best && mid >= ds.start && mid <= ds.end) best = ds;
      }
      return best?.role || 'duet';
    };
    let skippedPartCount = 0;
    const activePhrases = activePart === 'all' || !duetSegs.length
      ? rawPhrases
      : rawPhrases.filter(seg => {
          const r = roleForWindow(seg.start, seg.end);
          const skip = (activePart === 'male' && r === 'female') || (activePart === 'female' && r === 'male');
          if (skip) skippedPartCount++;
          return !skip;
        });
    const hasLyrics = activePhrases.some(p => !p.auto);

    let gCount = 0, gHits = 0, gAbsSum = 0, gSharp = 0, gFlat = 0;
    let c25 = 0, c50 = 0, c75 = 0, c100 = 0, cOver = 0;
    const allErrors = [];
    const zoneSamples = [];
    const histCounts = Array(13).fill(0);
    const tagMap = new Map();
    const phrases = [];

    for (let i = 0; i < activePhrases.length; i++) {
      const seg = activePhrases[i];
      const errors = [];
      const samples = [];
      const tailErrors = [];
      const refVals = [];
      const tailStart = seg.start + (seg.end - seg.start) * 0.7;
      const stepSec = Math.max(0.016, (dual ? take.hop : ref.hop) || 0.016);

      if (dual) {
        for (let t = seg.start; t <= seg.end; t += stepSec) {
          const mf = at(take, t - (take.offset || 0));
          const rf = at(ref, t);
          if (!mf?.value || !rf?.value) continue;
          const target = rf.value + shift;
          const err = signedErrorCents(mf.value, target, ignoreOctave);
          const absErr = Math.abs(err);
          errors.push(err);
          samples.push({ t, err, ref: target, take: mf.value });
          allErrors.push(err);
          zoneSamples.push({ t, v: rf.value, err });
          refVals.push(target);
          if (t >= tailStart) tailErrors.push(err);
          gCount++;
          gAbsSum += absErr;
          if (absErr <= 25) c25++;
          else if (absErr <= 50) c50++;
          else if (absErr <= 75) c75++;
          else if (absErr <= 100) c100++;
          else cOver++;
          histCounts[clamp(Math.round((err + 150) / 25), 0, 12)]++;
          if (absErr <= dualTol) gHits++;
          else if (err > dualTol) gSharp++;
          else gFlat++;
        }
      } else {
        for (let t = seg.start; t <= seg.end; t += stepSec) {
          const rf = at(ref, t);
          if (!rf?.value) continue;
          const err = (rf.value - Math.round(rf.value)) * 100;
          const absErr = Math.abs(err);
          errors.push(err);
          samples.push({ t, err, ref: rf.value, take: rf.value });
          allErrors.push(err);
          zoneSamples.push({ t, v: rf.value, err });
          refVals.push(rf.value);
          gCount++;
          gAbsSum += absErr;
          if (absErr <= 25) c25++;
          else if (absErr <= 50) c50++;
          else if (absErr <= 75) c75++;
          else if (absErr <= 100) c100++;
          else cOver++;
          histCounts[clamp(Math.round((err + 150) / 25), 0, 12)]++;
          if (absErr <= 25) gHits++;
          else if (err > 25) gSharp++;
          else gFlat++;
        }
      }

      if (errors.length < 4) continue;
      const hits = errors.filter(e => Math.abs(e) <= activeTol).length;
      const match = 100 * hits / errors.length;
      const meanAbs = errors.reduce((a, b) => a + Math.abs(b), 0) / errors.length;
      const bias = median(errors);
      const diag = dual
        ? diagnoseDual(samples, refVals, tailErrors, takeRange?.high ?? null, ignoreOctave, stepSec, prefs)
        : diagnoseSingle(errors, stepSec);
      const { tags, tip } = diag;
      for (const tg of tags) tagMap.set(tg, (tagMap.get(tg) || 0) + 1);
      const severity = (100 - match) + Math.min(meanAbs, 180) * 0.35;

      const avgRef = refVals.length ? refVals.reduce((a, b) => a + b, 0) / refVals.length - shift : null;
      phrases.push({
        index: phrases.length,
        start: seg.start,
        end: seg.end,
        text: seg.text,
        auto: seg.auto,
        count: errors.length,
        match,
        meanAbs,
        bias,
        avgRef,
        tags,
        tip,
        level: rateLevel(match),
        severity
      });
    }

    let zones = [];
    if (refRange && refRange.high - refRange.low >= 2 && zoneSamples.length) {
      const span = refRange.high - refRange.low;
      const bounds = [
        { label: '低音区', low: -Infinity, high: refRange.low + span / 3, dLow: refRange.low, dHigh: refRange.low + span / 3 },
        { label: '中音区', low: refRange.low + span / 3, high: refRange.low + (span * 2) / 3, dLow: refRange.low + span / 3, dHigh: refRange.low + (span * 2) / 3 },
        { label: '高音区', low: refRange.low + (span * 2) / 3, high: Infinity, dLow: refRange.low + (span * 2) / 3, dHigh: refRange.high }
      ];
      zones = bounds.map(b => {
        let cnt = 0, hits = 0, absSum = 0;
        for (const sm of zoneSamples) {
          if (sm.v >= b.low && sm.v < b.high) {
            cnt++;
            const ae = Math.abs(sm.err);
            absSum += ae;
            if (ae <= activeTol) hits++;
          }
        }
        return {
          label: b.label,
          low: b.dLow,
          high: b.dHigh,
          count: cnt,
          match: cnt ? 100 * hits / cnt : null,
          meanAbs: cnt ? absSum / cnt : null
        };
      });
    }

    const makeHistSlice = (key, label, sub, list, extra = {}) => {
      const cnt = list.length;
      const counts = Array(13).fill(0);
      let hits = 0, absSum = 0;
      const errs = [];
      for (const sm of list) {
        const ae = Math.abs(sm.err);
        absSum += ae;
        if (ae <= activeTol) hits++;
        errs.push(sm.err);
        counts[clamp(Math.round((sm.err + 150) / 25), 0, 12)]++;
      }
      return {
        key,
        label,
        sub,
        ...extra,
        count: cnt,
        match: cnt ? 100 * hits / cnt : null,
        meanAbs: cnt ? absSum / cnt : null,
        medianBias: cnt ? median(errs) : 0,
        bins: counts.map((count, i) => ({
          center: -150 + i * 25,
          count,
          pct: cnt ? 100 * count / cnt : 0
        }))
      };
    };

    const histograms = [];
    if (zoneSamples.length) {
      const tMin = zoneSamples.reduce((m, sm) => Math.min(m, sm.t), Infinity);
      const tMax = zoneSamples.reduce((m, sm) => Math.max(m, sm.t), -Infinity);
      const tSpan = tMax - tMin;
      histograms.push(makeHistSlice('all', '全曲', `${time(tMin, false)}–${time(tMax, false)}`, zoneSamples, { tStart: tMin, tEnd: tMax }));
      if (tSpan >= 6) {
        const t1 = tMin + tSpan / 3;
        const t2 = tMin + (tSpan * 2) / 3;
        const p1 = zoneSamples.filter(sm => sm.t < t1);
        const p2 = zoneSamples.filter(sm => sm.t >= t1 && sm.t < t2);
        const p3 = zoneSamples.filter(sm => sm.t >= t2);
        if (p1.length) histograms.push(makeHistSlice('part1', '前段', `${time(tMin, false)}–${time(t1, false)}`, p1, { tStart: tMin, tEnd: t1 }));
        if (p2.length) histograms.push(makeHistSlice('part2', '中段', `${time(t1, false)}–${time(t2, false)}`, p2, { tStart: t1, tEnd: t2 }));
        if (p3.length) histograms.push(makeHistSlice('part3', '后段', `${time(t2, false)}–${time(tMax, false)}`, p3, { tStart: t2, tEnd: tMax }));
      }
      if (refRange && refRange.high - refRange.low >= 2) {
        const span = refRange.high - refRange.low;
        const zDefs = [
          ['low', '低音区', -Infinity, refRange.low + span / 3, refRange.low, refRange.low + span / 3],
          ['mid', '中音区', refRange.low + span / 3, refRange.low + (span * 2) / 3, refRange.low + span / 3, refRange.low + (span * 2) / 3],
          ['high', '高音区', refRange.low + (span * 2) / 3, Infinity, refRange.low + (span * 2) / 3, refRange.high]
        ];
        for (const [k, lb, lo, hi, dLo, dHi] of zDefs) {
          const subset = zoneSamples.filter(sm => sm.v >= lo && sm.v < hi);
          if (subset.length) {
            const sub = `${note(Math.round(dLo), prefs)}–${note(Math.round(dHi), prefs)}`;
            histograms.push(makeHistSlice(k, lb, sub, subset, { vLow: lo, vHigh: hi }));
          }
        }
      }
    }

    const overall = gCount ? {
      count: gCount,
      seconds: gCount * ((dual ? take.hop : ref.hop) || 0.016),
      match: 100 * gHits / gCount,
      meanAbs: gAbsSum / gCount,
      medianBias: median(allErrors),
      stability: stddev(allErrors),
      sharpPct: 100 * gSharp / gCount,
      flatPct: 100 * gFlat / gCount,
      tiers: {
        t25: 100 * c25 / gCount,
        t50: 100 * (c25 + c50) / gCount,
        t75: 100 * (c25 + c50 + c75) / gCount,
        over100: 100 * cOver / gCount,
        b25: 100 * c25 / gCount,
        b50: 100 * c50 / gCount,
        b75: 100 * c75 / gCount,
        b100: 100 * c100 / gCount,
        bOver: 100 * cOver / gCount
      },
      histogram: histCounts.map((count, i) => ({
        center: -150 + i * 25,
        count,
        pct: 100 * count / gCount
      })),
      histograms,
      zones
    } : null;

    const tagCounts = [...tagMap.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count);

    const topIssues = phrases
      .filter(p => p.level !== 'green' || p.tags.length > 0)
      .sort((a, b) => b.severity - a.severity)
      .slice(0, 5);

    const { profile, recommendations } = buildProfileAndRecommendations({
      mode: dual ? 'dual' : 'single',
      shift,
      tolerance: activeTol,
      overall,
      phrases,
      tagCounts,
      prefs
    });

    return { mode: dual ? 'dual' : 'single', shift, tolerance: activeTol, ignoreOctave, overall, refRange, takeRange, phrases, topIssues, tagCounts, profile, recommendations, hasLyrics, activePart, skippedPartCount };
  }

  function toCsv(result) {
    const header = 'index,start_sec,end_sec,lyric,match_pct,mean_abs_cents,bias_cents,level,tags';
    const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const rows = result.phrases.map((p, i) => [
      i + 1,
      p.start.toFixed(2),
      p.end.toFixed(2),
      esc(p.text),
      p.match.toFixed(1),
      p.meanAbs.toFixed(1),
      p.bias.toFixed(1),
      p.level,
      esc(p.tags.join('/'))
    ].join(','));
    return new Blob(['\uFEFF' + [header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  }

  globalThis.ReviewEngine = { segmentPhrases, analyze, toCsv, formatPitch, tokenizeLyric, buildLyricSheet, sheetToText, isCreditLine, filterLyricLines, autoAlignLyrics, signedErrorCents, isVibratoLike, buildRecommendations, KEY_NAMES };

  globalThis.createReview = function ({ s, lyrics, practice, audio, seek, selectAB, resetAB, play, showPitch, setSpeed, download, toast }) {
    const $ = id => document.getElementById(id);
    const root = $('review');
    let lastResult = null;
    let lastSheet = null;
    let selectedIdx = 0;
    let filterMode = 'all';
    let tagFilter = '';
    let sortMode = 'time'; // 'time' | 'bad' | 'mean'
    let slowMode = false;
    let viewTab = 'overview'; // 'overview' | 'phrases' | 'sheet'
    let histSlice = 'all';
    let pitchFormat = s.prefs?.sheetFormat === 'jianpu' ? 'jianpu' : 'note'; // 'note' | 'jianpu'
    let showCents = true;
    let onlyIssues = false;
    let lastPlayingIdx = -1;
    let sheetFollowAfter = 0;
    let floatOpen = false;
    let floatFollow = true;
    let floatCollapsed = false;
    let floatPos = null;
    const isRowLooping = (st, en) => s.a != null && s.b != null && Math.abs(s.a - st) < 0.05 && Math.abs(s.b - en) < 0.05;
    function syncPrefs() {
      pitchFormat = s.prefs?.sheetFormat === 'jianpu' ? 'jianpu' : 'note';
    }

    // Opt-in in-app draggable floating curve window (hidden by default).
    const floatEl = document.createElement('aside');
    floatEl.id = 'rvFloat';
    floatEl.hidden = true;
    floatEl.setAttribute('aria-label', '悬浮音高曲线');
    floatEl.innerHTML = `
      <div class="rv-float-head" id="rvFloatDrag">
        <strong id="rvFloatTitle">音高曲线</strong>
        <button class="rv-float-btn" id="rvFloatFollow" aria-pressed="true" title="播放时自动切换到当前句">跟随</button>
        <button class="rv-float-btn" id="rvFloatFold" title="折叠 / 展开">−</button>
        <button class="rv-float-btn" id="rvFloatClose" title="关闭浮窗">×</button>
      </div>
      <div class="rv-float-body" id="rvFloatBody">
        <div class="rv-float-canvas"><canvas id="rvFloatCanvas"></canvas></div>
        <div class="rv-float-bar">
          <button class="rv-float-btn" id="rvFloatLoop">循环</button>
          <button class="rv-float-btn" id="rvFloatRef">原曲</button>
          <button class="rv-float-btn" id="rvFloatTake">自己</button>
          <button class="rv-float-btn" id="rvFloatBoth">合听</button>
          <button class="rv-float-btn" id="rvFloatSlow">0.75×</button>
          <button class="rv-float-btn" id="rvFloatRoll">看大图</button>
        </div>
      </div>`;
    document.body.append(floatEl);

    function clampFloatPos(left, top) {
      const w = floatEl.offsetWidth || 460;
      const h = floatEl.offsetHeight || 220;
      return {
        left: clamp(left, 8, Math.max(8, window.innerWidth - w - 8)),
        top: clamp(top, 8, Math.max(8, window.innerHeight - h - 8))
      };
    }
    function applyFloatPos() {
      if (!floatPos) {
        const w = floatEl.offsetWidth || 460;
        floatPos = clampFloatPos(window.innerWidth - w - 28, window.innerHeight - 310);
      } else {
        floatPos = clampFloatPos(floatPos.left, floatPos.top);
      }
      floatEl.style.left = floatPos.left + 'px';
      floatEl.style.top = floatPos.top + 'px';
      floatEl.style.right = 'auto';
      floatEl.style.bottom = 'auto';
    }
    let fDrag = null;
    $('rvFloatDrag').addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      const rect = floatEl.getBoundingClientRect();
      fDrag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      $('rvFloatDrag').setPointerCapture(e.pointerId);
    });
    $('rvFloatDrag').addEventListener('pointermove', e => {
      if (!fDrag) return;
      floatPos = clampFloatPos(e.clientX - fDrag.dx, e.clientY - fDrag.dy);
      floatEl.style.left = floatPos.left + 'px';
      floatEl.style.top = floatPos.top + 'px';
    });
    $('rvFloatDrag').addEventListener('lostpointercapture', () => { fDrag = null; });

    function activeFloatPhrase() {
      if (!lastResult?.phrases?.length) return null;
      if (floatFollow) {
        const hit = lastResult.phrases.find(p => s.t >= p.start && s.t <= p.end);
        if (hit) {
          selectedIdx = hit.index;
          return hit;
        }
      }
      return lastResult.phrases[selectedIdx] || lastResult.phrases[0] || null;
    }
    function renderFloat() {
      floatEl.hidden = !floatOpen;
      if (!floatOpen) return;
      $('rvFloatBody').hidden = floatCollapsed;
      $('rvFloatFold').textContent = floatCollapsed ? '+' : '−';
      $('rvFloatFollow').setAttribute('aria-pressed', floatFollow);
      const dual = !!s.take;
      for (const id of ['rvFloatRef', 'rvFloatTake', 'rvFloatBoth']) $(id).hidden = !dual;
      $('rvFloatSlow').setAttribute('aria-pressed', slowMode);
      const p = activeFloatPhrase();
      $('rvFloatTitle').textContent = p ? `${time(p.start, false)} · ${p.text}` : (s.track?.name || '音高曲线');
      const looping = p ? isRowLooping(p.start, p.end) : false;
      $('rvFloatLoop').setAttribute('aria-pressed', looping);
      $('rvFloatLoop').textContent = looping ? '循环中' : '循环';
      applyFloatPos();
      if (!floatCollapsed && p) drawPhraseCanvas($('rvFloatCanvas'), p);
    }
    function setFloatOpen(on, phraseIdx = null) {
      floatOpen = !!on;
      if (phraseIdx != null) {
        selectedIdx = phraseIdx;
        if (!audio.paused) floatFollow = false;
      }
      if (floatOpen && !lastResult && s.track) refresh();
      renderFloat();
      const btn = $('rvFloatToggle');
      if (btn) btn.setAttribute('aria-pressed', floatOpen);
    }
    $('rvFloatFollow').onclick = () => { floatFollow = !floatFollow; renderFloat(); };
    $('rvFloatFold').onclick = () => { floatCollapsed = !floatCollapsed; renderFloat(); };
    $('rvFloatClose').onclick = () => setFloatOpen(false);
    $('rvFloatLoop').onclick = () => {
      const p = activeFloatPhrase();
      if (!p) return;
      if (isRowLooping(p.start, p.end)) resetAB?.();
      else { selectAB(p.start, p.end); if (audio.paused) play(); }
      renderFloat();
    };
    $('rvFloatRef').onclick = () => { practice.listen('ref'); const p = activeFloatPhrase(); if (p) seek(p.start); };
    $('rvFloatTake').onclick = () => { practice.listen('take'); const p = activeFloatPhrase(); if (p) seek(p.start); };
    $('rvFloatBoth').onclick = () => { practice.listen('both'); const p = activeFloatPhrase(); if (p) seek(p.start); };
    $('rvFloatSlow').onclick = () => {
      slowMode = !slowMode;
      setSpeed(slowMode ? 0.75 : 1);
      toast(slowMode ? '已切换至 0.75× 慢速试听' : '已恢复 1.0× 常速');
      renderFloat();
    };
    $('rvFloatRoll').onclick = () => {
      const p = activeFloatPhrase();
      showPitch();
      if (p) selectAB(p.start, p.end);
    };
    window.addEventListener('resize', () => { if (floatOpen) applyFloatPos(); });

    const shiftLabel = n => n === 0 ? '原调' : (n > 0 ? '升 ' : '降 ') + Math.abs(n);

    function drawPhraseCanvas(canvas, phrase) {
      if (!canvas || !phrase || !s.track) return;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 500;
      const h = canvas.clientHeight || 210;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const c = canvas.getContext('2d');
      c.scale(dpr, dpr);
      c.clearRect(0, 0, w, h);

      const padL = 44, padR = 28, padT = 16, padB = 24;
      const pw = Math.max(10, w - padL - padR);
      const ph = Math.max(10, h - padT - padB);
      const start = phrase.start, end = phrase.end, dur = Math.max(0.2, end - start);
      const take = s.take;
      const shift = take ? (take.shift || 0) : 0;

      const ptsRef = [], ptsTake = [];
      let lo = Infinity, hi = -Infinity;
      const step = Math.max(0.016, dur / 240);
      for (let t = start; t <= end; t += step) {
        const rf = at(s.track, t);
        if (rf?.value > 0) {
          const rv = rf.value + shift;
          ptsRef.push({ t, v: rv });
          lo = Math.min(lo, rv); hi = Math.max(hi, rv);
        }
        if (take) {
          const mf = at(take, t - (take.offset || 0));
          if (mf?.value > 0) {
            ptsTake.push({ t, v: mf.value });
            lo = Math.min(lo, mf.value); hi = Math.max(hi, mf.value);
          }
        }
      }
      if (!isFinite(lo)) { lo = 55; hi = 67; }
      lo = Math.floor(lo) - 2;
      hi = Math.ceil(hi) + 2;
      const x = t => padL + (t - start) / dur * pw;
      const y = v => padT + (hi - v) / Math.max(1, hi - lo) * ph;

      const paint = Theme.current;
      c.font = '11px Consolas, sans-serif';
      c.textAlign = 'right';
      c.textBaseline = 'middle';
      for (let m = lo; m <= hi; m++) {
        const yy = y(m);
        c.strokeStyle = m % 12 === 0 ? paint.line : paint.border;
        c.beginPath(); c.moveTo(padL, yy); c.lineTo(w - padR, yy); c.stroke();
        if ((hi - lo <= 16) || m % 2 === 0) {
          c.fillStyle = paint.muted;
          c.fillText(note(m, s.prefs), padL - 6, yy);
        }
      }
      c.textAlign = 'center'; c.textBaseline = 'top'; c.fillStyle = paint.muted;
      for (let k = 0; k <= 4; k++) {
        const t = start + dur * k / 4;
        c.fillText(time(t), x(t), h - padB + 6);
      }

      const drawCurve = (pts, color, glow, width) => {
        if (!pts.length) return;
        c.save();
        c.lineCap = 'round'; c.lineJoin = 'round';
        for (const [stroke, lw] of [[glow, width + 3], [color, width]]) {
          c.beginPath();
          let prev = null;
          for (const p of pts) {
            const xx = x(p.t), yy = y(p.v);
            if (!prev || p.t - prev.t > 0.14 || Math.abs(p.v - prev.v) > 3) c.moveTo(xx, yy);
            else c.lineTo(xx, yy);
            prev = p;
          }
          c.strokeStyle = stroke; c.lineWidth = lw; c.stroke();
        }
        c.restore();
      };
      drawCurve(ptsRef, paint.pitch, paint.pitch + '38', 2.2);
      if (take) drawCurve(ptsTake, paint.take, paint.take + '40', 2.4);

      if (s.t >= start && s.t <= end) {
        const px = x(s.t);
        c.strokeStyle = paint.fg + 'aa'; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(px, padT); c.lineTo(px, h - padB); c.stroke();
      }
    }

    function exportPng(res) {
      const paint = Theme.current;
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      const top = res.topIssues.length ? res.topIssues : res.phrases.slice(0, 5);
      canvas.height = 380 + top.length * 76;
      const c = canvas.getContext('2d');
      c.fillStyle = paint.bg;
      c.fillRect(0, 0, canvas.width, canvas.height);

      c.fillStyle = paint.fg;
      c.font = 'bold 34px "Microsoft YaHei UI", sans-serif';
      c.fillText('演唱复盘报告 · ' + (s.track?.name || ''), 56, 76);

      c.fillStyle = paint.muted;
      c.font = '18px "Microsoft YaHei UI", sans-serif';
      const sub = res.mode === 'dual'
        ? `双轨对比（与原唱 ${s.take?.name || ''} · ${shiftLabel(res.shift)}）`
        : '单轨自检模式（未载入参考原唱）';
      c.fillText(sub, 56, 114);

      const cards = [
        ['命中率', res.overall ? Math.round(res.overall.match) + '%' : '—'],
        ['平均偏差', res.overall ? Math.round(res.overall.meanAbs) + ' ct' : '—'],
        ['偏高比例', res.overall ? Math.round(res.overall.sharpPct) + '%' : '—'],
        ['偏低比例', res.overall ? Math.round(res.overall.flatPct) + '%' : '—']
      ];
      cards.forEach(([k, v], i) => {
        const cx = 56 + i * 246;
        c.fillStyle = paint.card;
        c.fillRect(cx, 152, 224, 110);
        c.fillStyle = paint.muted;
        c.font = '17px "Microsoft YaHei UI", sans-serif';
        c.fillText(k, cx + 22, 190);
        c.fillStyle = paint.signal;
        c.font = 'bold 34px "Segoe UI", sans-serif';
        c.fillText(v, cx + 22, 238);
      });

      c.fillStyle = paint.fg;
      c.font = 'bold 22px "Microsoft YaHei UI", sans-serif';
      c.fillText('重点练习 Top ' + top.length, 56, 318);

      top.forEach((p, i) => {
        const ry = 342 + i * 76;
        c.fillStyle = paint.card;
        c.fillRect(56, ry, 968, 62);
        c.fillStyle = p.level === 'green' ? paint.signal : p.level === 'yellow' ? paint.take : paint.danger;
        c.fillRect(56, ry, 6, 62);
        c.fillStyle = paint.fg;
        c.font = 'bold 18px "Microsoft YaHei UI", sans-serif';
        c.fillText(`${time(p.start, false)}  ${p.text.slice(0, 26)}`, 78, ry + 28);
        c.fillStyle = paint.muted;
        c.font = '15px "Microsoft YaHei UI", sans-serif';
        const tags = p.tags.length ? ' · ' + p.tags.join(' / ') : '';
        c.fillText(`偏离 ${Math.round(p.bias)} ct · 平均误差 ${Math.round(p.meanAbs)} ct${tags}`, 78, ry + 50);
        c.fillStyle = p.level === 'green' ? paint.signal : p.level === 'yellow' ? paint.take : paint.danger;
        c.font = 'bold 22px "Segoe UI", sans-serif';
        c.textAlign = 'right';
        c.fillText(Math.round(p.match) + '%', 1002, ry + 39);
        c.textAlign = 'left';
      });
      canvas.toBlob(blob => { if (blob) download(blob, 'png', '复盘报告 - ' + (s.track?.name || 'song')); });
    }

    function exportSheetPng(sheet) {
      const paint = Theme.current;
      const rows = onlyIssues ? sheet.rows.filter(r => r.hasIssue) : sheet.rows;
      if (!rows.length) return toast('当前没有可导出的歌词行');
      const W = 1200, padX = 48, lineW = W - padX * 2;
      const cellW = 54, maxCols = Math.floor((lineW - 110) / cellW);
      const blocks = [];
      let y = 136;
      const rowStep = sheet.mode === 'dual' ? (showCents ? 88 : 70) : 52;
      for (const r of rows) {
        const chunks = [];
        for (let i = 0; i < r.tokens.length; i += maxCols) chunks.push(r.tokens.slice(i, i + maxCols));
        if (!chunks.length) continue;
        blocks.push({ row: r, chunks, y });
        y += chunks.length * rowStep + 26;
      }
      const H = Math.min(12000, y + 40);
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const c = canvas.getContext('2d');
      c.fillStyle = paint.bg; c.fillRect(0, 0, W, H);
      c.fillStyle = paint.fg; c.font = 'bold 30px "Microsoft YaHei UI", sans-serif';
      c.fillText('歌词音高对照谱 · ' + (s.track?.name || ''), padX, 58);
      c.fillStyle = paint.muted; c.font = '15px "Microsoft YaHei UI", sans-serif';
      const meta = `${sheet.mode === 'dual' ? '双轨对比 · ' + shiftLabel(sheet.shift) : '单轨模式'} · 标音：${pitchFormat === 'jianpu' ? '简谱(' + sheet.keyName + ')' : '音名'}${sheet.estimated ? ' · 逐行歌词按句内有声区间估算' : ''}`;
      c.fillText(meta, padX, 92);

      for (const b of blocks) {
        if (b.y > H - 40) break;
        const r = b.row;
        c.fillStyle = paint.card;
        c.fillRect(padX, b.y - 12, lineW, b.chunks.length * rowStep + 14);
        c.fillStyle = r.level === 'green' ? paint.signal : r.level === 'yellow' ? paint.take : r.level === 'red' ? paint.danger : paint.line;
        c.fillRect(padX, b.y - 12, 5, b.chunks.length * rowStep + 14);
        c.fillStyle = paint.muted; c.font = '13px Consolas, sans-serif';
        c.fillText(time(r.start, false), padX + 14, b.y + 12);
        if (r.match != null) {
          c.fillStyle = r.level === 'green' ? paint.signal : r.level === 'yellow' ? paint.take : paint.danger;
          c.fillText(Math.round(r.match) + '%', padX + 14, b.y + 32);
        }
        b.chunks.forEach((chunk, ci) => {
          const cy = b.y + ci * rowStep;
          chunk.forEach((tok, ti) => {
            const tx = padX + 102 + ti * cellW + cellW / 2;
            c.textAlign = 'center';
            c.fillStyle = paint.fg; c.font = '600 18px "Microsoft YaHei UI", sans-serif';
            c.fillText(tok.text, tx, cy + 16);
            if (tok.singable) {
              c.fillStyle = tok.isHigh && sheet.mode === 'single' ? paint.accent : paint.signal;
              c.font = '600 12px Consolas, sans-serif';
              c.fillText(formatPitch(tok.refMidi, s.prefs, pitchFormat, sheet.keyId), tx, cy + 36);
              if (sheet.mode === 'dual') {
                if (tok.level === 'bad' || tok.level === 'warn') {
                  c.fillStyle = tok.level === 'bad' ? paint.danger + '38' : paint.take + '30';
                  c.fillRect(tx - 23, cy + 43, 46, 17);
                }
                c.fillStyle = tok.level === 'bad' ? paint.danger : paint.take;
                c.fillText(formatPitch(tok.takeMidi, s.prefs, pitchFormat, sheet.keyId), tx, cy + 56);
                if (showCents && tok.delta != null) {
                  c.fillStyle = tok.level === 'bad' ? paint.danger : tok.level === 'warn' ? paint.take : paint.muted;
                  c.font = '11px Consolas, sans-serif';
                  c.fillText((tok.delta > 0 ? '+' : '') + tok.delta, tx, cy + 73);
                }
              }
            }
          });
        });
        c.textAlign = 'left';
      }
      canvas.toBlob(blob => { if (blob) download(blob, 'png', '歌词音高谱 - ' + (s.track?.name || 'song')); });
    }

    function makeRow(p, selected) {
      const btn = document.createElement('button');
      btn.className = 'rv-row';
      btn.setAttribute('aria-current', selected);
      const dot = document.createElement('i');
      dot.className = 'rv-dot ' + p.level;
      const main = document.createElement('div');
      main.className = 'rv-row-main';
      const title = document.createElement('div');
      title.className = 'rv-row-title';
      const tm = document.createElement('span');
      tm.className = 'rv-row-time';
      tm.textContent = time(p.start, false);
      const txt = document.createElement('span');
      txt.className = 'rv-row-text';
      txt.textContent = p.text;
      title.append(tm, txt);
      const meta = document.createElement('div');
      meta.className = 'rv-row-meta';
      const dir = p.bias > 0 ? '偏高 +' : '偏低 ';
      meta.append(document.createTextNode(dir + Math.round(p.bias) + ' ct · 平均误差 ' + Math.round(p.meanAbs) + ' ct'));
      for (const tg of p.tags) {
        const chip = document.createElement('span');
        chip.className = 'rv-tag ' + (p.level === 'red' ? 'bad' : 'warn');
        chip.textContent = tg;
        meta.append(chip);
      }
      main.append(title, meta);
      const score = document.createElement('span');
      score.className = 'rv-score ' + p.level;
      score.textContent = Math.round(p.match) + '%';
      btn.append(dot, main, score);
      btn.onclick = () => {
        selectedIdx = p.index;
        selectAB(p.start, p.end);
        refresh();
      };
      return btn;
    }

    function renderHeader(mode, shift, res) {
      const keyControls = mode === 'dual'
        ? `<div class="rv-key">
            <button id="rvKeyDown" title="降 1 个半音">−</button>
            <b>${shiftLabel(shift)}</b>
            <button id="rvKeyUp" title="升 1 个半音">+</button>
            <button id="rvAutoKey">自动调Key</button>
          </div>`
        : '';
      const partBadge = res?.activePart && res.activePart !== 'all'
        ? `<span class="rv-part-badge">${res.activePart === 'male' ? '男声 + 合唱' : '女声 + 合唱'}${res.skippedPartCount ? ` · 已排除 ${res.skippedPartCount} 句${res.activePart === 'male' ? '女' : '男'}独唱` : ''}</span>`
        : '';
      const exportsHtml = viewTab === 'sheet'
        ? `<button class="btn" id="rvSheetTxt"><i data-i="table"></i>导出 TXT</button>
           <button class="btn primary" id="rvSheetPng"><i data-i="image"></i>歌词谱 PNG</button>`
        : `<button class="btn" id="rvCsv"><i data-i="table"></i>导出 CSV</button>
           <button class="btn primary" id="rvPng"><i data-i="image"></i>复盘报告 PNG</button>`;
      return `<div class="rv-head">
        <h2>演唱复盘</h2>
        <div class="rv-tabs" role="tablist" aria-label="复盘视图">
          <button id="rvTabOverview" role="tab" aria-selected="${viewTab === 'overview'}">整曲总览</button>
          <button id="rvTabPhrases" role="tab" aria-selected="${viewTab === 'phrases'}">逐句精查</button>
          <button id="rvTabSheet" role="tab" aria-selected="${viewTab === 'sheet'}">歌词音高谱</button>
        </div>
        <span class="rv-badge ${mode === 'single' ? 'single' : ''}">${mode === 'dual' ? '双轨对比' : '单轨自检'}</span>
        ${partBadge}
        ${keyControls}
        <span class="rv-spacer"></span>
        <button class="rv-chip rv-float-toggle" id="rvFloatToggle" aria-pressed="${floatOpen}" title="开启或关闭可拖动的跨页签悬浮音高曲线小窗">浮窗曲线</button>
        ${window.phonalyzeDesktop?.platform === 'windows' ? '<button class="btn" id="rvOnlineLyrics"><i data-i="search"></i>在线搜词</button>' : ''}
        <button class="btn" id="rvLyrics"><i data-i="upload"></i>导入歌词</button>
        ${exportsHtml}
      </div>`;
    }

    function bindHeader(res, sheet) {
      $('rvTabOverview').onclick = () => { viewTab = 'overview'; refresh(); };
      $('rvTabPhrases').onclick = () => { viewTab = 'phrases'; refresh(); };
      $('rvTabSheet').onclick = () => { viewTab = 'sheet'; refresh(); };
      if ($('rvFloatToggle')) $('rvFloatToggle').onclick = () => setFloatOpen(!floatOpen);
      if ($('rvKeyDown')) $('rvKeyDown').onclick = () => practice.setShift((s.take?.shift || 0) - 1);
      if ($('rvKeyUp')) $('rvKeyUp').onclick = () => practice.setShift((s.take?.shift || 0) + 1);
      if ($('rvAutoKey')) $('rvAutoKey').onclick = () => practice.autoKey();
      if ($('rvOnlineLyrics')) $('rvOnlineLyrics').onclick = () => lyrics.searchOnline?.();
      $('rvLyrics').onclick = () => $('file').click();
      if ($('rvCsv')) $('rvCsv').onclick = () => download(toCsv(res), 'csv', '复盘逐句 - ' + (s.track?.name || 'song'));
      if ($('rvPng')) $('rvPng').onclick = () => exportPng(res);
      if ($('rvSheetTxt')) $('rvSheetTxt').onclick = () => download(sheetToText(sheet, s.prefs, pitchFormat, showCents), 'txt', '歌词音高谱 - ' + (s.track?.name || 'song'));
      if ($('rvSheetPng')) $('rvSheetPng').onclick = () => exportSheetPng(sheet);
    }

    function renderSheet(snap) {
      const sheet = buildLyricSheet({
        ref: s.track,
        take: s.take || null,
        prefs: s.prefs,
        lyricLines: snap.lines,
        lyricDelayMs: snap.delay
      });
      lastSheet = sheet;
      const rows = onlyIssues ? sheet.rows.filter(r => r.hasIssue) : sheet.rows;

      const delayText = (snap.delay > 0 ? '+' : '') + (snap.delay / 1000).toFixed(1) + 's';
      const body = !sheet.hasLyrics
        ? `<div class="rv-panel rv-empty">
            <p style="margin-bottom:12px">当前歌曲还没有同步歌词，导入本地 LRC / SRT 或在线搜词后即可生成逐字「原唱 / 翻唱」音高对照谱。</p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              ${window.phonalyzeDesktop?.platform === 'windows' ? '<button class="btn primary" id="rvEmptySearch"><i data-i="search"></i>在线搜歌词（网易云 + LRCLIB）</button>' : ''}
              <button class="btn ${window.phonalyzeDesktop?.platform === 'windows' ? '' : 'primary'}" id="rvEmptyImport"><i data-i="upload"></i>导入本地歌词（LRC / SRT）</button>
            </div>
          </div>`
        : `<div class="rv-sheet-tools">
            <div class="rv-tabs" role="group" aria-label="标音格式">
              <button id="rvFmtNote" aria-pressed="${pitchFormat === 'note'}">音名 (G4)</button>
              <button id="rvFmtJp" aria-pressed="${pitchFormat === 'jianpu'}">简谱 (5 · ${sheet.keyName})</button>
            </div>
            ${sheet.mode === 'dual' ? `<button class="rv-chip" id="rvToggleCents" aria-pressed="${showCents}">显示音分偏差</button><button class="rv-chip" id="rvOnlyBad" aria-pressed="${onlyIssues}">只看偏差较大句</button>` : ''}
            <div class="rv-offset" title="普通 LRC 整体偏快或偏慢时微调">
              <span>歌词偏移</span>
              <button id="rvOffM5">−0.5s</button>
              <button id="rvOffM1">−0.1s</button>
              <button id="rvOffZero" title="点击归零">${delayText}</button>
              <button id="rvOffP1">+0.1s</button>
              <button id="rvOffP5">+0.5s</button>
            </div>
            <button class="rv-chip" id="rvAutoAlign" title="按当前人声有声区间自动搜索最优偏移与微速（0.95×–1.05×）">自动对齐</button>
            ${lyrics.canUndoAlign?.() ? '<button class="rv-chip" id="rvUndoAlign" title="撤销上次自动或锚点对齐">撤销对齐</button>' : ''}
            <span class="rv-legend">
              <i class="lg-ref"></i>${sheet.mode === 'dual' ? '原唱音高' : '音高'}
              ${sheet.mode === 'dual' ? `<i class="lg-take"></i>我的音高 <i class="lg-bad"></i>偏差 &gt;${sheet.warnTol}ct` : '<i class="lg-high"></i>高音区'}
            </span>
          </div>
          ${sheet.estimated ? '<div class="rv-note">注：当前为普通逐行 LRC，各字时间按句内有声区间估算分配；可用上方「歌词偏移」微调快慢。点击歌词行从该句顺序播放，点左侧「循环」开关单句循环。</div>' : ''}
          <div id="rvSheetList" class="rv-sheet-list"></div>
          <div class="rv-practice-bar">
            <button class="btn primary" id="rvSheetPlay"><i data-i="play"></i>循环当前句</button>
            ${sheet.mode === 'dual' ? '<button class="btn" id="rvSheetRef">只听原曲</button><button class="btn" id="rvSheetTake">只听自己</button><button class="btn" id="rvSheetBoth">合听</button>' : ''}
            <button class="btn" id="rvSheetSlow" aria-pressed="${slowMode}">0.75× 慢听</button>
            <button class="btn" id="rvSheetCurve">${floatOpen ? '关闭浮窗曲线' : '打开浮窗曲线'}</button>
          </div>`;

      root.innerHTML = renderHeader(sheet.mode, sheet.shift, lastResult) + body;
      drawIcons(root);
      bindHeader(lastResult, sheet);

      if ($('rvEmptySearch')) $('rvEmptySearch').onclick = () => lyrics.searchOnline?.();
      if ($('rvEmptyImport')) $('rvEmptyImport').onclick = () => $('file').click();
      if (!sheet.hasLyrics) return;

      $('rvFmtNote').onclick = () => { pitchFormat = 'note'; refresh(); };
      $('rvFmtJp').onclick = () => { pitchFormat = 'jianpu'; refresh(); };
      if ($('rvToggleCents')) $('rvToggleCents').onclick = () => { showCents = !showCents; refresh(); };
      if ($('rvOnlyBad')) $('rvOnlyBad').onclick = () => { onlyIssues = !onlyIssues; refresh(); };
      if ($('rvOffM5')) $('rvOffM5').onclick = () => lyrics.shiftBy?.(-500);
      if ($('rvOffM1')) $('rvOffM1').onclick = () => lyrics.shiftBy?.(-100);
      if ($('rvOffZero')) $('rvOffZero').onclick = () => lyrics.resetDelay?.();
      if ($('rvOffP1')) $('rvOffP1').onclick = () => lyrics.shiftBy?.(100);
      if ($('rvOffP5')) $('rvOffP5').onclick = () => lyrics.shiftBy?.(500);
      if ($('rvAutoAlign')) $('rvAutoAlign').onclick = () => {
        const res = autoAlignLyrics(s.track, snap.lines, snap.delay);
        if (!res) return toast('未检测到足够的人声或歌词，无法自动对齐');
        if (!res.improved && Math.abs(res.offsetMs) < 150 && res.rate === 1) {
          return toast('当前歌词与人声已经基本对齐（' + res.matchAfter + '%）');
        }
        lyrics.applyTimeTransform?.(res.rate, res.offsetMs);
        const shiftSec = (res.offsetMs / 1000).toFixed(2);
        const rateTxt = res.rate === 1 ? '原速' : res.rate.toFixed(3) + '×';
        toast(`已自动对齐歌词：偏移 ${res.offsetMs > 0 ? '+' : ''}${shiftSec}s · ${rateTxt}（匹配度 ${res.matchBefore}% → ${res.matchAfter}%）`, 5000);
      };
      if ($('rvUndoAlign')) $('rvUndoAlign').onclick = () => {
        if (lyrics.undoAlign?.()) toast('已撤销上次歌词对齐');
      };

      const listEl = $('rvSheetList');
      for (const type of ['wheel', 'pointerdown', 'touchmove']) {
        listEl.addEventListener(type, () => { sheetFollowAfter = Date.now() + 4000; }, { passive: true });
      }
      if (!rows.length) {
        listEl.innerHTML = '<div class="rv-empty">当前筛选下没有偏差较大的乐句</div>';
      } else {
        listEl.replaceChildren(...rows.map(row => {
          const card = document.createElement('div');
          card.className = 'rv-sheet-line ' + row.level;
          card.dataset.index = String(row.index);
          card.dataset.start = String(row.start);
          card.dataset.end = String(row.end);
          card.setAttribute('aria-current', row.index === selectedIdx);

          const side = document.createElement('div');
          side.className = 'rv-sheet-side';
          const tm = document.createElement('span');
          tm.className = 'rv-row-time';
          tm.textContent = time(row.start, false);
          side.append(tm);
          if (row.match != null) {
            const sc = document.createElement('strong');
            sc.className = 'rv-score ' + row.level;
            sc.textContent = Math.round(row.match) + '%';
            side.append(sc);
          }
          const looping = isRowLooping(row.start, row.end);
          const loopBtn = document.createElement('button');
          loopBtn.className = 'rv-mini-loop';
          loopBtn.setAttribute('aria-pressed', looping);
          loopBtn.textContent = looping ? '循环中' : '循环';
          loopBtn.onclick = e => {
            e.stopPropagation();
            selectedIdx = row.index;
            if (isRowLooping(row.start, row.end)) {
              resetAB?.();
              toast('已取消单句循环，恢复顺序播放');
            } else {
              selectAB(row.start, row.end);
              if (audio.paused) play();
            }
            highlightPlaying(true);
          };
          side.append(loopBtn);
          const syncBtn = document.createElement('button');
          syncBtn.className = 'rv-mini-sync';
          syncBtn.textContent = '对齐到此';
          syncBtn.title = '从本句起，将本句及后续所有歌词对齐到当前播放时间（前面不变）';
          syncBtn.onclick = e => {
            e.stopPropagation();
            const targetMs = Math.round(s.t * 1000);
            const r = lyrics.alignFromLine?.(row.origIndex, targetMs);
            if (!r) return;
            toast(`已将本句及后续歌词${r.deltaMs >= 0 ? '延后 ' : '提前 '}${Math.abs(r.deltaMs / 1000).toFixed(2)}s 对齐到 ${time(s.t, false)}`, 4200);
          };
          side.append(syncBtn);

          const grid = document.createElement('div');
          grid.className = 'rv-tokens';
          for (const tok of row.tokens) {
            const cell = document.createElement('div');
            cell.className = 'rv-tok' + (tok.singable ? '' : ' punct') + (tok.level !== 'none' ? ' ' + tok.level : '') + (tok.isHigh ? ' high' : '');
            const word = document.createElement('span');
            word.className = 't-word';
            word.textContent = tok.text;
            cell.append(word);
            if (tok.singable) {
              const refEl = document.createElement('span');
              refEl.className = 't-ref';
              refEl.textContent = formatPitch(tok.refMidi, s.prefs, pitchFormat, sheet.keyId);
              cell.append(refEl);
              if (sheet.mode === 'dual') {
                const takeEl = document.createElement('span');
                takeEl.className = 't-take';
                takeEl.textContent = formatPitch(tok.takeMidi, s.prefs, pitchFormat, sheet.keyId);
                cell.append(takeEl);
                if (showCents) {
                  const ctEl = document.createElement('span');
                  ctEl.className = 't-ct';
                  ctEl.textContent = tok.delta == null ? '—' : (tok.delta > 0 ? '+' : '') + tok.delta;
                  cell.append(ctEl);
                }
              }
            }
            grid.append(cell);
          }

          card.append(side, grid);
          card.onclick = () => {
            selectedIdx = row.index;
            sheetFollowAfter = 0;
            resetAB?.();
            seek(row.start);
            if (audio.paused) play();
            for (const el of listEl.children) el.setAttribute('aria-current', el === card);
            highlightPlaying(true);
          };
          return card;
        }));
      }

      const activeRow = () => sheet.rows[selectedIdx] || rows[0] || null;
      $('rvSheetPlay').onclick = () => {
        const r = activeRow();
        if (!r) return;
        if (isRowLooping(r.start, r.end)) {
          resetAB?.();
          toast('已取消单句循环');
        } else {
          selectAB(r.start, r.end);
          if (audio.paused) play();
        }
        highlightPlaying(true);
      };
      if ($('rvSheetRef')) $('rvSheetRef').onclick = () => { practice.listen('ref'); const r = activeRow(); if (r) seek(r.start); };
      if ($('rvSheetTake')) $('rvSheetTake').onclick = () => { practice.listen('take'); const r = activeRow(); if (r) seek(r.start); };
      if ($('rvSheetBoth')) $('rvSheetBoth').onclick = () => { practice.listen('both'); const r = activeRow(); if (r) seek(r.start); };
      $('rvSheetSlow').onclick = () => {
        slowMode = !slowMode;
        setSpeed(slowMode ? 0.75 : 1);
        $('rvSheetSlow').setAttribute('aria-pressed', slowMode);
        toast(slowMode ? '已切换至 0.75× 慢速试听' : '已恢复 1.0× 常速');
      };
      $('rvSheetCurve').onclick = () => {
        setFloatOpen(!floatOpen);
        $('rvSheetCurve').textContent = floatOpen ? '关闭浮窗曲线' : '打开浮窗曲线';
      };
      lastPlayingIdx = -1;
      highlightPlaying(false);
    }

    function highlightPlaying(forceScroll = false) {
      const listEl = $('rvSheetList');
      if (!listEl) return;
      let playingEl = null;
      let playingIdx = -1;
      for (const el of listEl.children) {
        const st = Number(el.dataset.start), en = Number(el.dataset.end);
        if (!Number.isFinite(st)) continue;
        const on = s.t >= st && s.t <= en;
        el.classList.toggle('playing', on);
        if (on && !playingEl) {
          playingEl = el;
          playingIdx = Number(el.dataset.index);
        }
        const loopBtn = el.querySelector('.rv-mini-loop');
        if (loopBtn) {
          const looping = isRowLooping(st, en);
          loopBtn.setAttribute('aria-pressed', looping);
          loopBtn.textContent = looping ? '循环中' : '循环';
        }
      }
      if (playingEl && playingIdx >= 0 && !audio.paused) {
        selectedIdx = playingIdx;
        for (const el of listEl.children) el.setAttribute('aria-current', el === playingEl);
      }
      const playBtn = $('rvSheetPlay');
      if (playBtn && lastSheet) {
        const r = lastSheet.rows[selectedIdx];
        const looping = r ? isRowLooping(r.start, r.end) : false;
        playBtn.innerHTML = icon(looping ? 'pause' : 'play') + (looping ? '取消单句循环' : '循环当前句');
        playBtn.setAttribute('aria-pressed', looping);
      }
      if (playingEl && (forceScroll || playingIdx !== lastPlayingIdx) && Date.now() >= sheetFollowAfter) {
        lastPlayingIdx = playingIdx;
        const top = playingEl.offsetTop - (listEl.clientHeight - playingEl.offsetHeight) / 2;
        listEl.scrollTo({ top: Math.max(0, top), behavior: forceScroll ? 'smooth' : 'auto' });
      } else if (!playingEl) {
        lastPlayingIdx = -1;
      }
    }

    function renderOverview(res) {
      if (selectedIdx >= res.phrases.length) selectedIdx = 0;
      const o = res.overall;
      const levelClass = o ? (o.match >= 75 ? 'good' : o.match >= 50 ? 'warn' : 'bad') : '';
      const hint = res.mode === 'single'
        ? '<div class="rv-note">当前为「单轨自检模式」（仅评估相对最近半音的稳定度）。如果整句唱错了音但刚好踩在另一个半音上，需要配合参考原唱做「双轨对比」才能抓出来。</div>'
        : (!res.hasLyrics ? '<div class="rv-note">当前暂无同步歌词，已按停顿自动切句。点击「导入歌词」或拖入本地 LRC / SRT 后即可精确到逐字练习参考。</div>' : '');

      let tiersHtml = '';
      let histHtml = '';
      let zonesHtml = '';
      if (o) {
        const t = o.tiers;
        tiersHtml = `<section class="rv-panel">
          <div class="rv-panel-head"><h3>多档精度阶梯命中率</h3><small>相对${res.mode === 'dual' ? '移调后原唱' : '最近半音'}</small></div>
          <div class="rv-tiers">
            <div class="rv-tier"><span class="lb">±25 ct 神准</span><strong class="t1">${Math.round(t.t25)}%</strong></div>
            <div class="rv-tier"><span class="lb">±50 ct 合格</span><strong class="t2">${Math.round(t.t50)}%</strong></div>
            <div class="rv-tier"><span class="lb">±75 ct 宽容</span><strong class="t3">${Math.round(t.t75)}%</strong></div>
            <div class="rv-tier"><span class="lb">&gt;100 ct 较大偏差</span><strong class="t4">${Math.round(t.over100)}%</strong></div>
          </div>
          <div class="rv-tier-bar" title="各误差区间帧占比">
            <i class="b25" style="width:${t.b25.toFixed(2)}%"></i>
            <i class="b50" style="width:${t.b50.toFixed(2)}%"></i>
            <i class="b75" style="width:${t.b75.toFixed(2)}%"></i>
            <i class="b100" style="width:${t.b100.toFixed(2)}%"></i>
            <i class="bover" style="width:${t.bOver.toFixed(2)}%"></i>
          </div>
          <div class="rv-tier-legend">
            <span><i class="b25"></i>≤25 ct (${Math.round(t.b25)}%)</span>
            <span><i class="b50"></i>25–50 (${Math.round(t.b50)}%)</span>
            <span><i class="b75"></i>50–75 (${Math.round(t.b75)}%)</span>
            <span><i class="b100"></i>75–100 (${Math.round(t.b100)}%)</span>
            <span><i class="bover"></i>&gt;100 ct (${Math.round(t.bOver)}%)</span>
          </div>
        </section>`;

        const slices = o.histograms?.length ? o.histograms : [{ key: 'all', label: '全曲', sub: '', count: o.count, match: o.match, meanAbs: o.meanAbs, medianBias: o.medianBias, bins: o.histogram }];
        if (!slices.some(sl => sl.key === histSlice)) histSlice = 'all';
        const activeSlice = slices.find(sl => sl.key === histSlice) || slices[0];
        const buildBarsHtml = sl => {
          const maxBin = Math.max(1, ...sl.bins.map(b => b.pct));
          return sl.bins.map(b => {
            const h = Math.max(b.count ? 4 : 0, (b.pct / maxBin) * 100);
            const cls = Math.abs(b.center) <= 25 ? 'good' : Math.abs(b.center) <= 75 ? 'mid' : 'bad';
            const lbl = (b.center === -150 || b.center === -100 || b.center === -50 || b.center === 0 || b.center === 50 || b.center === 100 || b.center === 150)
              ? (b.center > 0 ? '+' + b.center : String(b.center)) : '';
            return `<div class="rv-hcol" title="${sl.label} · ${b.center > 0 ? '+' : ''}${b.center} ct · ${b.pct.toFixed(1)}% (${b.count} 帧)"><div class="rv-hbar-wrap"><i class="rv-hbar ${cls}" style="height:${h.toFixed(1)}%"></i></div><span>${lbl}</span></div>`;
          }).join('');
        };
        const buildMetaText = sl => {
          const parts = [];
          if (sl.sub) parts.push(sl.sub);
          if (sl.match != null) parts.push(`命中率 ${Math.round(sl.match)}%`);
          parts.push(`中位 ${sl.medianBias > 0 ? '+' : ''}${Math.round(sl.medianBias)} ct`);
          return parts.join(' · ');
        };
        histHtml = `<section class="rv-panel" id="rvHistPanel">
          <div class="rv-panel-head"><h3>音分偏差分布（−150 ~ +150 ct）</h3><small id="rvHistMeta">${buildMetaText(activeSlice)}</small></div>
          ${slices.length > 1 ? `<div class="rv-hist-tabs" role="group" aria-label="偏差分布维度">${slices.map(sl =>
            `<button class="rv-hchip" data-hkey="${sl.key}" aria-pressed="${sl.key === activeSlice.key}" title="${sl.sub || sl.label}">${sl.label}</button>`
          ).join('')}</div>` : ''}
          <div class="rv-hist" id="rvHistBars">${buildBarsHtml(activeSlice)}</div>
        </section>`;

        zonesHtml = o.zones.length
          ? `<div class="rv-zones">${o.zones.map(z => {
              const lvl = z.match == null ? 'none' : rateLevel(z.match);
              return `<div class="rv-zone-row">
                <span class="rv-zlabel">${z.label}<small>${note(Math.round(z.low), s.prefs)}–${note(Math.round(z.high), s.prefs)}</small></span>
                <div class="rv-ztrack"><i class="${lvl}" style="width:${z.match == null ? 0 : z.match.toFixed(1)}%"></i></div>
                <strong class="rv-score ${lvl}">${z.match == null ? '—' : Math.round(z.match) + '%'}</strong>
              </div>`;
            }).join('')}</div>`
          : '';
      }

      let rangeHtml = '';
      if (res.refRange) {
        const minAll = Math.min(res.refRange.low, res.takeRange?.low ?? Infinity) - 1;
        const maxAll = Math.max(res.refRange.high, res.takeRange?.high ?? -Infinity) + 1;
        const span = Math.max(1, maxAll - minAll);
        const pct = v => clamp((v - minAll) / span * 100, 0, 100).toFixed(2) + '%';
        const refLeft = pct(res.refRange.low), refW = clamp((res.refRange.high - res.refRange.low) / span * 100, 3, 100).toFixed(2) + '%';
        const takeBar = res.takeRange
          ? `<div class="rv-bar take" style="left:${pct(res.takeRange.low)};width:${clamp((res.takeRange.high - res.takeRange.low) / span * 100, 3, 100).toFixed(2)}%"></div>`
          : '';
        rangeHtml = `<div class="rv-range-wrap">
          <div class="rv-range-head">
            <span>主音域对照（5%–95%）：${res.mode === 'dual' ? '原唱（青）' : '本曲（青）'} ${note(Math.round(res.refRange.low), s.prefs)}–${note(Math.round(res.refRange.high), s.prefs)}</span>
            ${res.takeRange ? `<span>我的演唱（橙） ${note(Math.round(res.takeRange.low), s.prefs)}–${note(Math.round(res.takeRange.high), s.prefs)}</span>` : ''}
          </div>
          <div class="rv-range-track"><div class="rv-bar ref" style="left:${refLeft};width:${refW}"></div>${takeBar}</div>
        </div>`;
      }

      const tagSummaryHtml = res.tagCounts?.length
        ? `<div class="rv-tag-summary">${res.tagCounts.map(x => `<button class="rv-chip rv-tag-jump" data-tag="${x.tag}">${x.tag} <b>${x.count} 句</b></button>`).join('')}</div>`
        : '<div class="rv-empty" style="padding:8px 0">整首未触发明显错误标签</div>';

      const profilePills = [res.profile?.trend, res.profile?.zone].filter(Boolean);
      const profileHtml = profilePills.length
        ? `<div class="rv-profile-bar">${profilePills.map(p => `<span class="rv-profile-pill ${p.level}">${p.label}</span>`).join('')}</div>`
        : '';
      const adviceHtml = (res.recommendations?.length || profilePills.length)
        ? `<section class="rv-panel">
            <div class="rv-panel-head"><h3>演唱画像与练唱建议（供练习参考）</h3></div>
            ${profileHtml}
            ${res.recommendations?.length ? `<div class="rv-advice-list">${res.recommendations.map((rec, i) => `
              <div class="rv-advice-item">
                <div class="rv-advice-copy">
                  <strong>${i + 1}. ${rec.title}</strong>
                  <small>${rec.detail}</small>
                </div>
                ${rec.action === 'autokey'
                  ? '<button class="rv-mini-act rv-rec-autokey">自动匹配调性</button>'
                  : rec.phraseIndex != null
                    ? `<button class="rv-mini-act rv-rec-jump" data-idx="${rec.phraseIndex}" data-tag="${rec.tag || ''}">去练典型句</button>`
                    : ''}
              </div>`).join('')}</div>` : ''}
          </section>`
        : '';

      root.innerHTML = `
        ${renderHeader(res.mode, res.shift, res)}
        ${hint}
        <div class="rv-summary">
          <div class="rv-card"><span>${res.mode === 'dual' ? `±${res.tolerance} ct 命中率` : '±25 ct 稳定率'}</span><strong class="${levelClass}">${o ? Math.round(o.match) + '%' : '—'}</strong><small>${o ? '有效时长 ' + o.seconds.toFixed(1) + ' 秒' + (res.mode === 'dual' && res.ignoreOctave ? '（忽略八度）' : '') : '暂无有效重合音高'}</small></div>
          <div class="rv-card"><span>平均绝对偏差</span><strong>${o ? Math.round(o.meanAbs) + ' ct' : '—'}</strong><small>${o ? '中位偏移 ' + (o.medianBias > 0 ? '+' : '') + Math.round(o.medianBias) + ' ct' : '相对移调后原唱'}</small></div>
          <div class="rv-card"><span>偏高 / 偏低占比</span><strong>${o ? Math.round(o.sharpPct) + '% / ' + Math.round(o.flatPct) + '%' : '—'}</strong><small>${o ? '整体抖动 σ = ' + Math.round(o.stability) + ' ct' : '超出容差帧分布'}</small></div>
          <div class="rv-card"><span>需重点练习</span><strong class="${res.topIssues.length ? 'warn' : 'good'}">${res.topIssues.length} 句</strong><small>共切分 ${res.phrases.length} 句</small></div>
        </div>
        ${adviceHtml}
        ${tiersHtml}
        <div class="rv-grid">
          ${histHtml}
          <section class="rv-panel">
            <div class="rv-panel-head"><h3>音区准确度与问题汇总</h3></div>
            ${zonesHtml}
            ${rangeHtml}
            ${tagSummaryHtml}
          </section>
        </div>
        <section class="rv-panel">
          <div class="rv-panel-head">
            <h3>重点练习 Top 5（供练唱参考，颤音/滑音可能引起瞬时偏移）</h3>
            <button class="rv-chip" id="rvGoPhrases">查看全部逐句精查 →</button>
          </div>
          <div id="rvTop" class="rv-top-list"></div>
        </section>`;
      drawIcons(root);
      bindHeader(res, lastSheet);

      if ($('rvGoPhrases')) $('rvGoPhrases').onclick = () => { viewTab = 'phrases'; tagFilter = ''; filterMode = 'all'; refresh(); };
      if (o?.histograms?.length) {
        root.querySelectorAll('.rv-hchip').forEach(btn => {
          btn.onclick = () => {
            const key = btn.dataset.hkey;
            const sl = o.histograms.find(x => x.key === key);
            if (!sl) return;
            histSlice = key;
            root.querySelectorAll('.rv-hchip').forEach(b => b.setAttribute('aria-pressed', b === btn));
            const maxBin = Math.max(1, ...sl.bins.map(b => b.pct));
            const bars = $('rvHistBars');
            if (bars) {
              bars.innerHTML = sl.bins.map(b => {
                const h = Math.max(b.count ? 4 : 0, (b.pct / maxBin) * 100);
                const cls = Math.abs(b.center) <= 25 ? 'good' : Math.abs(b.center) <= 75 ? 'mid' : 'bad';
                const lbl = (b.center === -150 || b.center === -100 || b.center === -50 || b.center === 0 || b.center === 50 || b.center === 100 || b.center === 150)
                  ? (b.center > 0 ? '+' + b.center : String(b.center)) : '';
                return `<div class="rv-hcol" title="${sl.label} · ${b.center > 0 ? '+' : ''}${b.center} ct · ${b.pct.toFixed(1)}% (${b.count} 帧)"><div class="rv-hbar-wrap"><i class="rv-hbar ${cls}" style="height:${h.toFixed(1)}%"></i></div><span>${lbl}</span></div>`;
              }).join('');
            }
            const metaEl = $('rvHistMeta');
            if (metaEl) {
              const parts = [];
              if (sl.sub) parts.push(sl.sub);
              if (sl.match != null) parts.push(`命中率 ${Math.round(sl.match)}%`);
              parts.push(`中位 ${sl.medianBias > 0 ? '+' : ''}${Math.round(sl.medianBias)} ct`);
              metaEl.textContent = parts.join(' · ');
            }
          };
        });
      }
      root.querySelectorAll('.rv-rec-autokey').forEach(btn => {
        btn.onclick = () => practice.autoKey();
      });
      root.querySelectorAll('.rv-rec-jump').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.idx);
          selectedIdx = Number.isFinite(idx) ? idx : 0;
          viewTab = 'phrases';
          filterMode = 'all';
          tagFilter = btn.dataset.tag || '';
          refresh();
          setFloatOpen(true, selectedIdx);
          const p = res.phrases[selectedIdx];
          if (p) loopPhrase(p);
        };
      });
      root.querySelectorAll('.rv-tag-jump').forEach(btn => {
        btn.onclick = () => {
          viewTab = 'phrases';
          filterMode = 'all';
          tagFilter = btn.dataset.tag || '';
          refresh();
        };
      });

      const topEl = $('rvTop');
      if (!res.topIssues.length) topEl.innerHTML = '<div class="rv-empty">整首音准较稳，暂无需要重点关注的乐句</div>';
      else {
        topEl.replaceChildren(...res.topIssues.map(p => {
          const row = makeRow(p, p.index === selectedIdx);
          row.onclick = () => {
            selectedIdx = p.index;
            viewTab = 'phrases';
            refresh();
            setFloatOpen(true, p.index);
          };
          return row;
        }));
      }
    }

    function renderPhrases(res, snap) {
      const sheet = buildLyricSheet({
        ref: s.track,
        take: s.take || null,
        prefs: s.prefs,
        lyricLines: snap.lines,
        lyricDelayMs: snap.delay
      });
      lastSheet = sheet;

      const findTokens = p => {
        if (p.auto || !sheet.rows.length) return null;
        return sheet.rows.find(r => Math.abs(r.start - p.start) < 0.08) || null;
      };

      let list = res.phrases.slice();
      if (filterMode === 'bad') list = list.filter(p => p.level !== 'green');
      if (tagFilter) list = list.filter(p => p.tags.includes(tagFilter));
      if (sortMode === 'bad') list.sort((a, b) => b.severity - a.severity);
      else if (sortMode === 'mean') list.sort((a, b) => b.meanAbs - a.meanAbs);

      const tagChips = (res.tagCounts || []).map(x =>
        `<button class="rv-chip rv-tag-filter" data-tag="${x.tag}" aria-pressed="${tagFilter === x.tag}">${x.tag} (${x.count})</button>`
      ).join('');

      root.innerHTML = `
        ${renderHeader(res.mode, res.shift, res)}
        <div class="rv-sheet-tools">
          <button class="rv-chip" id="rvFilterAll" aria-pressed="${filterMode === 'all' && !tagFilter}">全部 (${res.phrases.length})</button>
          <button class="rv-chip" id="rvFilterBad" aria-pressed="${filterMode === 'bad'}">仅看红黄句</button>
          ${tagChips}
          <span class="rv-spacer"></span>
          <button class="rv-chip" id="rvSortTime" aria-pressed="${sortMode === 'time'}">按时间</button>
          <button class="rv-chip" id="rvSortBad" aria-pressed="${sortMode === 'bad'}">按严重度</button>
          <button class="rv-chip" id="rvSortMean" aria-pressed="${sortMode === 'mean'}">按误差</button>
        </div>
        <div id="rvPhraseList" class="rv-phrase-list"></div>`;
      drawIcons(root);
      bindHeader(res, sheet);

      $('rvFilterAll').onclick = () => { filterMode = 'all'; tagFilter = ''; refresh(); };
      $('rvFilterBad').onclick = () => { filterMode = filterMode === 'bad' ? 'all' : 'bad'; refresh(); };
      root.querySelectorAll('.rv-tag-filter').forEach(btn => {
        btn.onclick = () => {
          const tg = btn.dataset.tag || '';
          tagFilter = tagFilter === tg ? '' : tg;
          refresh();
        };
      });
      $('rvSortTime').onclick = () => { sortMode = 'time'; refresh(); };
      $('rvSortBad').onclick = () => { sortMode = 'bad'; refresh(); };
      $('rvSortMean').onclick = () => { sortMode = 'mean'; refresh(); };

      const listEl = $('rvPhraseList');
      if (!list.length) {
        listEl.innerHTML = '<div class="rv-empty">当前筛选下没有乐句</div>';
        return;
      }
      listEl.replaceChildren(...list.map(p => {
        const card = document.createElement('div');
        card.className = 'rv-pcard ' + p.level;
        card.setAttribute('aria-current', p.index === selectedIdx);

        const top = document.createElement('div');
        top.className = 'rv-pcard-top';
        const dot = document.createElement('i');
        dot.className = 'rv-dot ' + p.level;
        const tm = document.createElement('span');
        tm.className = 'rv-row-time';
        tm.textContent = time(p.start, false);
        const dir = p.bias > 0 ? '偏高 +' : '偏低 ';
        const stat = document.createElement('span');
        stat.className = 'rv-pstat';
        stat.textContent = `${dir}${Math.round(p.bias)} ct · 平均 ${Math.round(p.meanAbs)} ct`;
        top.append(dot, tm, stat);
        for (const tg of p.tags) {
          const chip = document.createElement('span');
          chip.className = 'rv-tag ' + (p.level === 'red' ? 'bad' : 'warn');
          chip.textContent = tg;
          top.append(chip);
        }
        const spacer = document.createElement('span');
        spacer.className = 'rv-spacer';
        top.append(spacer);
        const score = document.createElement('strong');
        score.className = 'rv-score ' + p.level;
        score.textContent = Math.round(p.match) + '%';
        top.append(score);

        // Default inline per-character off-pitch highlights (2A).
        const sheetRow = findTokens(p);
        const lyricEl = document.createElement('div');
        lyricEl.className = 'rv-inline-toks';
        if (sheetRow?.tokens?.length) {
          for (const tok of sheetRow.tokens) {
            const sp = document.createElement('span');
            sp.className = 'rv-itok' + (tok.singable ? '' : ' punct') + (tok.level !== 'none' ? ' ' + tok.level : '');
            const ch = document.createElement('b');
            ch.textContent = tok.text;
            sp.append(ch);
            if (tok.singable && tok.delta != null && (tok.level === 'warn' || tok.level === 'bad')) {
              const ct = document.createElement('em');
              ct.textContent = (tok.delta > 0 ? '+' : '') + tok.delta;
              sp.append(ct);
            }
            if (tok.singable && tok.refMidi > 0) {
              const refTxt = formatPitch(tok.refMidi, s.prefs, pitchFormat, sheet.keyId);
              const takeTxt = tok.takeMidi > 0 ? formatPitch(tok.takeMidi, s.prefs, pitchFormat, sheet.keyId) : '—';
              const dTxt = tok.delta == null ? '' : ` (${tok.delta > 0 ? '+' : ''}${tok.delta} ct)`;
              sp.title = sheet.mode === 'dual' ? `原唱 ${refTxt} · 我 ${takeTxt}${dTxt}` : `音高 ${refTxt}`;
            }
            lyricEl.append(sp);
          }
        } else {
          lyricEl.textContent = p.text;
        }

        const actions = document.createElement('div');
        actions.className = 'rv-pactions';
        const mkBtn = (text, title, fn, pressed = null) => {
          const b = document.createElement('button');
          b.className = 'rv-mini-act';
          b.textContent = text;
          b.title = title;
          if (pressed != null) b.setAttribute('aria-pressed', pressed);
          b.onclick = e => { e.stopPropagation(); fn(b); };
          return b;
        };
        const looping = isRowLooping(p.start, p.end);
        actions.append(
          mkBtn('浮窗曲线', '弹出可拖动悬浮曲线小窗查看本句滑音与抖动', () => {
            setFloatOpen(true, p.index);
            for (const el of listEl.children) el.setAttribute('aria-current', el === card);
          }),
          mkBtn(looping ? '循环中' : '循环', '开关本句 A–B 单句循环', btn => {
            selectedIdx = p.index;
            if (isRowLooping(p.start, p.end)) {
              resetAB?.();
              btn.setAttribute('aria-pressed', false);
              btn.textContent = '循环';
            } else {
              selectAB(p.start, p.end);
              if (audio.paused) play();
              btn.setAttribute('aria-pressed', true);
              btn.textContent = '循环中';
            }
            if (floatOpen) renderFloat();
          }, looping),
          mkBtn('0.75×', '切换 0.75× 慢速试听本句', btn => {
            slowMode = !slowMode;
            setSpeed(slowMode ? 0.75 : 1);
            btn.setAttribute('aria-pressed', slowMode);
            toast(slowMode ? '已切换至 0.75× 慢速试听' : '已恢复 1.0× 常速');
            if (floatOpen) renderFloat();
          }, slowMode),
          mkBtn('看大图', '跳转到音高分析大图并框选本句', () => {
            showPitch();
            selectAB(p.start, p.end);
          })
        );

        if (p.tip) {
          const tipEl = document.createElement('div');
          tipEl.className = 'rv-ptip';
          tipEl.textContent = '建议：' + p.tip;
          card.append(top, lyricEl, tipEl, actions);
        } else {
          card.append(top, lyricEl, actions);
        }
        card.onclick = () => {
          selectedIdx = p.index;
          resetAB?.();
          seek(p.start);
          if (audio.paused) play();
          for (const el of listEl.children) el.setAttribute('aria-current', el === card);
          if (floatOpen) renderFloat();
        };
        return card;
      }));
    }

    function refresh() {
      if (!s.track) {
        root.innerHTML = '<div class="rv-empty">请先导入歌曲或录音</div>';
        return;
      }
      const snap = lyrics.snapshot();
      const res = ReviewEngine.analyze({
        ref: s.track,
        take: s.take || null,
        lyricLines: snap.lines,
        lyricDelayMs: snap.delay,
        prefs: s.prefs
      });
      lastResult = res;
      if (selectedIdx >= res.phrases.length) selectedIdx = 0;
      if (!root.hidden) {
        if (viewTab === 'sheet') renderSheet(snap);
        else if (viewTab === 'phrases') renderPhrases(res, snap);
        else renderOverview(res);
      }
      if (floatOpen) renderFloat();
    }

    function tick() {
      if (floatOpen) renderFloat();
      if (root.hidden) return;
      if (viewTab === 'sheet') {
        highlightPlaying();
      }
    }

    return { refresh, tick, syncPrefs, isFloatOpen: () => floatOpen };
  };
})();
