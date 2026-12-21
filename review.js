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

  function diagnoseDual(errors, refVals, tailErrors, userHigh, ignoreOctave = false) {
    const tags = [];
    const med = median(errors);
    const absErrs = errors.map(Math.abs);
    const octaves = absErrs.filter(e => Math.abs(e - 1200) <= 120).length;
    if (!ignoreOctave && errors.length >= 6 && octaves / errors.length >= 0.35) {
      tags.push('疑似八度跳变');
    }
    if (med > 45) tags.push('整体偏高');
    else if (med < -45) tags.push('整体偏低');

    if (tailErrors.length >= 4 && errors.length >= 8) {
      const midSlice = errors.slice(Math.floor(errors.length * 0.25), Math.floor(errors.length * 0.7));
      const midMean = midSlice.length ? midSlice.reduce((a, b) => a + b, 0) / midSlice.length : 0;
      const tailMean = tailErrors.reduce((a, b) => a + b, 0) / tailErrors.length;
      if (midMean - tailMean >= 35 && tailMean <= -40) tags.push('尾音掉音');
    }
    if (userHigh != null && refVals.length) {
      const refTop = percentile(refVals, 0.9);
      const meanErr = errors.reduce((a, b) => a + b, 0) / errors.length;
      if (refTop != null && refTop > userHigh + 0.5 && meanErr < -35) tags.push('高音吃力');
    }
    const residual = errors.map(e => e - med);
    if (errors.length >= 6 && stddev(residual) > 45) {
      tags.push('音高抖动');
    }
    return tags;
  }

  function diagnoseSingle(errors) {
    const tags = [];
    if (errors.length < 4) return tags;
    const med = median(errors);
    if (Math.abs(med) >= 25) tags.push(med > 0 ? '偏高倾向' : '偏低倾向');
    if (stddev(errors) >= 26) tags.push('音高抖动');
    return tags;
  }

  function analyze({ ref, take = null, lyricLines = [], lyricDelayMs = 0, prefs = {} }) {
    const dual = !!take;
    const dualTol = Number(prefs?.tolerance) || 50;
    const ignoreOctave = !!prefs?.ignoreOctave;
    const hideCredits = prefs?.hideLyricCredits !== false;
    const activeTol = dual ? dualTol : 25;
    if (!ref?.frames?.length) {
      return { mode: dual ? 'dual' : 'single', shift: 0, tolerance: activeTol, ignoreOctave, overall: null, refRange: null, takeRange: null, phrases: [], topIssues: [], hasLyrics: false };
    }
    const shift = dual ? (take.shift || 0) : 0;
    const refRange = trackRange(ref);
    const takeRange = dual ? trackRange(take) : null;
    const rawPhrases = segmentPhrases(ref, take, lyricLines, lyricDelayMs, hideCredits);
    const hasLyrics = rawPhrases.some(p => !p.auto);

    let gCount = 0, gHits = 0, gAbsSum = 0, gSharp = 0, gFlat = 0;
    const phrases = [];

    for (let i = 0; i < rawPhrases.length; i++) {
      const seg = rawPhrases[i];
      const errors = [];
      const tailErrors = [];
      const refVals = [];
      const tailStart = seg.start + (seg.end - seg.start) * 0.7;

      if (dual) {
        const step = Math.max(0.016, take.hop || 0.016);
        for (let t = seg.start; t <= seg.end; t += step) {
          const mf = at(take, t - (take.offset || 0));
          const rf = at(ref, t);
          if (!mf?.value || !rf?.value) continue;
          const target = rf.value + shift;
          const err = signedErrorCents(mf.value, target, ignoreOctave);
          errors.push(err);
          refVals.push(target);
          if (t >= tailStart) tailErrors.push(err);
          gCount++;
          gAbsSum += Math.abs(err);
          if (Math.abs(err) <= dualTol) gHits++;
          else if (err > dualTol) gSharp++;
          else gFlat++;
        }
      } else {
        const step = Math.max(0.016, ref.hop || 0.016);
        for (let t = seg.start; t <= seg.end; t += step) {
          const rf = at(ref, t);
          if (!rf?.value) continue;
          const err = (rf.value - Math.round(rf.value)) * 100;
          errors.push(err);
          refVals.push(rf.value);
          gCount++;
          gAbsSum += Math.abs(err);
          if (Math.abs(err) <= 25) gHits++;
          else if (err > 25) gSharp++;
          else gFlat++;
        }
      }

      if (errors.length < 4) continue;
      const hits = errors.filter(e => Math.abs(e) <= activeTol).length;
      const match = 100 * hits / errors.length;
      const meanAbs = errors.reduce((a, b) => a + Math.abs(b), 0) / errors.length;
      const bias = median(errors);
      const tags = dual
        ? diagnoseDual(errors, refVals, tailErrors, takeRange?.high ?? null, ignoreOctave)
        : diagnoseSingle(errors);
      const severity = (100 - match) + Math.min(meanAbs, 180) * 0.35;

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
        tags,
        level: rateLevel(match),
        severity
      });
    }

    const overall = gCount ? {
      count: gCount,
      seconds: gCount * ((dual ? take.hop : ref.hop) || 0.016),
      match: 100 * gHits / gCount,
      meanAbs: gAbsSum / gCount,
      sharpPct: 100 * gSharp / gCount,
      flatPct: 100 * gFlat / gCount
    } : null;

    const topIssues = phrases
      .filter(p => p.level !== 'green' || p.tags.length > 0)
      .sort((a, b) => b.severity - a.severity)
      .slice(0, 5);

    return { mode: dual ? 'dual' : 'single', shift, tolerance: activeTol, ignoreOctave, overall, refRange, takeRange, phrases, topIssues, hasLyrics };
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

  globalThis.ReviewEngine = { segmentPhrases, analyze, toCsv, formatPitch, tokenizeLyric, buildLyricSheet, sheetToText, isCreditLine, filterLyricLines, autoAlignLyrics, signedErrorCents, KEY_NAMES };

  globalThis.createReview = function ({ s, lyrics, practice, audio, seek, selectAB, resetAB, play, showPitch, setSpeed, download, toast }) {
    const $ = id => document.getElementById(id);
    const root = $('review');
    let lastResult = null;
    let lastSheet = null;
    let selectedIdx = 0;
    let filterMode = 'all';
    let sortMode = 'time';
    let slowMode = false;
    let viewTab = 'diag'; // 'diag' | 'sheet'
    let pitchFormat = s.prefs?.sheetFormat === 'jianpu' ? 'jianpu' : 'note'; // 'note' | 'jianpu'
    let showCents = true;
    let onlyIssues = false;
    let lastPlayingIdx = -1;
    let sheetFollowAfter = 0;
    const isRowLooping = (st, en) => s.a != null && s.b != null && Math.abs(s.a - st) < 0.05 && Math.abs(s.b - en) < 0.05;
    function syncPrefs() {
      pitchFormat = s.prefs?.sheetFormat === 'jianpu' ? 'jianpu' : 'note';
    }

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

      c.font = '11px Consolas, sans-serif';
      c.textAlign = 'right';
      c.textBaseline = 'middle';
      for (let m = lo; m <= hi; m++) {
        const yy = y(m);
        c.strokeStyle = m % 12 === 0 ? '#ffffff26' : '#ffffff10';
        c.beginPath(); c.moveTo(padL, yy); c.lineTo(w - padR, yy); c.stroke();
        if ((hi - lo <= 16) || m % 2 === 0) {
          c.fillStyle = '#9ea1b8';
          c.fillText(note(m, s.prefs), padL - 6, yy);
        }
      }
      c.textAlign = 'center'; c.textBaseline = 'top'; c.fillStyle = '#8d90a8';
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
      drawCurve(ptsRef, '#5cead7', '#5cead738', 2.2);
      if (take) drawCurve(ptsTake, '#ffbc85', '#ffbc8540', 2.4);

      if (s.t >= start && s.t <= end) {
        const px = x(s.t);
        c.strokeStyle = '#ffffffaa'; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(px, padT); c.lineTo(px, h - padB); c.stroke();
      }
    }

    function exportPng(res) {
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      const top = res.topIssues.length ? res.topIssues : res.phrases.slice(0, 5);
      canvas.height = 380 + top.length * 76;
      const c = canvas.getContext('2d');
      c.fillStyle = '#12131d';
      c.fillRect(0, 0, canvas.width, canvas.height);

      c.fillStyle = '#f2f2fa';
      c.font = 'bold 34px "Microsoft YaHei UI", sans-serif';
      c.fillText('演唱复盘报告 · ' + (s.track?.name || ''), 56, 76);

      c.fillStyle = '#a7a9bf';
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
        c.fillStyle = '#1c1e2c';
        c.fillRect(cx, 152, 224, 110);
        c.fillStyle = '#a7a9bf';
        c.font = '17px "Microsoft YaHei UI", sans-serif';
        c.fillText(k, cx + 22, 190);
        c.fillStyle = '#66f8dc';
        c.font = 'bold 34px "Segoe UI", sans-serif';
        c.fillText(v, cx + 22, 238);
      });

      c.fillStyle = '#e6e7f5';
      c.font = 'bold 22px "Microsoft YaHei UI", sans-serif';
      c.fillText('重点练习 Top ' + top.length, 56, 318);

      top.forEach((p, i) => {
        const ry = 342 + i * 76;
        c.fillStyle = '#1b1d2a';
        c.fillRect(56, ry, 968, 62);
        c.fillStyle = p.level === 'green' ? '#5cead7' : p.level === 'yellow' ? '#ffcb6b' : '#ff6b7a';
        c.fillRect(56, ry, 6, 62);
        c.fillStyle = '#f2f2fa';
        c.font = 'bold 18px "Microsoft YaHei UI", sans-serif';
        c.fillText(`${time(p.start, false)}  ${p.text.slice(0, 26)}`, 78, ry + 28);
        c.fillStyle = '#a9abc0';
        c.font = '15px "Microsoft YaHei UI", sans-serif';
        const tags = p.tags.length ? ' · ' + p.tags.join(' / ') : '';
        c.fillText(`偏离 ${Math.round(p.bias)} ct · 平均误差 ${Math.round(p.meanAbs)} ct${tags}`, 78, ry + 50);
        c.fillStyle = p.level === 'green' ? '#66f8dc' : p.level === 'yellow' ? '#ffd384' : '#ff8e99';
        c.font = 'bold 22px "Segoe UI", sans-serif';
        c.textAlign = 'right';
        c.fillText(Math.round(p.match) + '%', 1002, ry + 39);
        c.textAlign = 'left';
      });
      canvas.toBlob(blob => { if (blob) download(blob, 'png', '复盘报告 - ' + (s.track?.name || 'song')); });
    }

    function exportSheetPng(sheet) {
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
      c.fillStyle = '#12131d'; c.fillRect(0, 0, W, H);
      c.fillStyle = '#f2f2fa'; c.font = 'bold 30px "Microsoft YaHei UI", sans-serif';
      c.fillText('歌词音高对照谱 · ' + (s.track?.name || ''), padX, 58);
      c.fillStyle = '#a7a9bf'; c.font = '15px "Microsoft YaHei UI", sans-serif';
      const meta = `${sheet.mode === 'dual' ? '双轨对比 · ' + shiftLabel(sheet.shift) : '单轨模式'} · 标音：${pitchFormat === 'jianpu' ? '简谱(' + sheet.keyName + ')' : '音名'}${sheet.estimated ? ' · 逐行歌词按句内有声区间估算' : ''}`;
      c.fillText(meta, padX, 92);

      for (const b of blocks) {
        if (b.y > H - 40) break;
        const r = b.row;
        c.fillStyle = '#1a1c28';
        c.fillRect(padX, b.y - 12, lineW, b.chunks.length * rowStep + 14);
        c.fillStyle = r.level === 'green' ? '#5cead7' : r.level === 'yellow' ? '#ffcb6b' : r.level === 'red' ? '#ff6b7a' : '#4a4d66';
        c.fillRect(padX, b.y - 12, 5, b.chunks.length * rowStep + 14);
        c.fillStyle = '#9ea1b8'; c.font = '13px Consolas, sans-serif';
        c.fillText(time(r.start, false), padX + 14, b.y + 12);
        if (r.match != null) {
          c.fillStyle = r.level === 'green' ? '#66f8dc' : r.level === 'yellow' ? '#ffd384' : '#ff8e99';
          c.fillText(Math.round(r.match) + '%', padX + 14, b.y + 32);
        }
        b.chunks.forEach((chunk, ci) => {
          const cy = b.y + ci * rowStep;
          chunk.forEach((tok, ti) => {
            const tx = padX + 102 + ti * cellW + cellW / 2;
            c.textAlign = 'center';
            c.fillStyle = '#f2f2fa'; c.font = '600 18px "Microsoft YaHei UI", sans-serif';
            c.fillText(tok.text, tx, cy + 16);
            if (tok.singable) {
              c.fillStyle = tok.isHigh && sheet.mode === 'single' ? '#ffbe55' : '#66f8dc';
              c.font = '600 12px Consolas, sans-serif';
              c.fillText(formatPitch(tok.refMidi, s.prefs, pitchFormat, sheet.keyId), tx, cy + 36);
              if (sheet.mode === 'dual') {
                if (tok.level === 'bad' || tok.level === 'warn') {
                  c.fillStyle = tok.level === 'bad' ? '#ff6b7a38' : '#ffcb6b30';
                  c.fillRect(tx - 23, cy + 43, 46, 17);
                }
                c.fillStyle = tok.level === 'bad' ? '#ff9ea7' : tok.level === 'warn' ? '#ffe0a3' : '#ffbc85';
                c.fillText(formatPitch(tok.takeMidi, s.prefs, pitchFormat, sheet.keyId), tx, cy + 56);
                if (showCents && tok.delta != null) {
                  c.fillStyle = tok.level === 'bad' ? '#ff9ea7' : tok.level === 'warn' ? '#ffd384' : '#8d90a8';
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

    function renderHeader(mode, shift) {
      const keyControls = mode === 'dual'
        ? `<div class="rv-key">
            <button id="rvKeyDown" title="降 1 个半音">−</button>
            <b>${shiftLabel(shift)}</b>
            <button id="rvKeyUp" title="升 1 个半音">+</button>
            <button id="rvAutoKey">自动调Key</button>
          </div>`
        : '';
      const exportsHtml = viewTab === 'sheet'
        ? `<button class="btn" id="rvSheetTxt"><i data-i="table"></i>导出 TXT</button>
           <button class="btn primary" id="rvSheetPng"><i data-i="image"></i>歌词谱 PNG</button>`
        : `<button class="btn" id="rvCsv"><i data-i="table"></i>导出 CSV</button>
           <button class="btn primary" id="rvPng"><i data-i="image"></i>复盘报告 PNG</button>`;
      return `<div class="rv-head">
        <h2>演唱复盘</h2>
        <div class="rv-tabs" role="tablist" aria-label="复盘视图">
          <button id="rvTabDiag" role="tab" aria-selected="${viewTab === 'diag'}">跑调诊断</button>
          <button id="rvTabSheet" role="tab" aria-selected="${viewTab === 'sheet'}">歌词音高谱</button>
        </div>
        <span class="rv-badge ${mode === 'single' ? 'single' : ''}">${mode === 'dual' ? '双轨对比' : '单轨自检'}</span>
        ${keyControls}
        <span class="rv-spacer"></span>
        <button class="btn" id="rvLyrics"><i data-i="search"></i>在线搜歌词</button>
        ${exportsHtml}
      </div>`;
    }

    function bindHeader(res, sheet) {
      $('rvTabDiag').onclick = () => { viewTab = 'diag'; refresh(); };
      $('rvTabSheet').onclick = () => { viewTab = 'sheet'; refresh(); };
      if ($('rvKeyDown')) $('rvKeyDown').onclick = () => practice.setShift((s.take?.shift || 0) - 1);
      if ($('rvKeyUp')) $('rvKeyUp').onclick = () => practice.setShift((s.take?.shift || 0) + 1);
      if ($('rvAutoKey')) $('rvAutoKey').onclick = () => practice.autoKey();
      $('rvLyrics').onclick = () => lyrics.searchOnline();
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
            <p style="margin-bottom:12px">当前歌曲还没有同步歌词，挂载歌词后即可生成逐字「原唱 / 翻唱」音高对照谱。</p>
            <button class="btn primary" id="rvEmptySearch"><i data-i="search"></i>在线搜歌词（网易云 + LRCLIB）</button>
          </div>`
        : `<div class="rv-sheet-tools">
            <div class="rv-tabs" role="group" aria-label="标音格式">
              <button id="rvFmtNote" aria-pressed="${pitchFormat === 'note'}">音名 (G4)</button>
              <button id="rvFmtJp" aria-pressed="${pitchFormat === 'jianpu'}">简谱 (5 · ${sheet.keyName})</button>
            </div>
            ${sheet.mode === 'dual' ? `<button class="rv-chip" id="rvToggleCents" aria-pressed="${showCents}">显示音分偏差</button><button class="rv-chip" id="rvOnlyBad" aria-pressed="${onlyIssues}">只看含跑调句</button>` : ''}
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
              ${sheet.mode === 'dual' ? `<i class="lg-take"></i>我的音高 <i class="lg-bad"></i>跑调 &gt;${sheet.warnTol}ct` : '<i class="lg-high"></i>高音区'}
            </span>
          </div>
          ${sheet.estimated ? '<div class="rv-note">注：当前为普通逐行 LRC，各字时间按句内有声区间估算分配；可用上方「歌词偏移」微调快慢。点击歌词行从该句顺序播放，点左侧「循环」开关单句循环。</div>' : ''}
          <div id="rvSheetList" class="rv-sheet-list"></div>
          <div class="rv-practice-bar">
            <button class="btn primary" id="rvSheetPlay"><i data-i="play"></i>循环当前句</button>
            ${sheet.mode === 'dual' ? '<button class="btn" id="rvSheetRef">只听原曲</button><button class="btn" id="rvSheetTake">只听自己</button><button class="btn" id="rvSheetBoth">合听</button>' : ''}
            <button class="btn" id="rvSheetSlow" aria-pressed="${slowMode}">0.75× 慢听</button>
            <button class="btn" id="rvSheetCurve">切到跑调诊断看曲线</button>
          </div>`;

      root.innerHTML = renderHeader(sheet.mode, sheet.shift) + body;
      drawIcons(root);
      bindHeader(lastResult, sheet);

      if ($('rvEmptySearch')) $('rvEmptySearch').onclick = () => lyrics.searchOnline();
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
        listEl.innerHTML = '<div class="rv-empty">太棒了，当前筛选下没有跑调句</div>';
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
      $('rvSheetCurve').onclick = () => { viewTab = 'diag'; refresh(); };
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
      if (viewTab === 'sheet') {
        renderSheet(snap);
        return;
      }
      if (selectedIdx >= res.phrases.length) selectedIdx = 0;
      const selected = res.phrases[selectedIdx] || null;
      const o = res.overall;
      const levelClass = o ? (o.match >= 75 ? 'good' : o.match >= 50 ? 'warn' : 'bad') : '';

      const hint = res.mode === 'single'
        ? '<div class="rv-note">当前为「单轨自检模式」（仅评估相对最近半音的稳定度）。如果整句唱错了音但刚好踩在另一个半音上，需要配合参考原唱做「双轨对比」才能抓出来。</div>'
        : (!res.hasLyrics ? '<div class="rv-note">当前暂无同步歌词，已按停顿自动切句。点击「在线搜歌词」挂载 LRC 后即可精确把跑调定位到具体哪一句歌词。</div>' : '');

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

      root.innerHTML = `
        ${renderHeader(res.mode, res.shift)}
        ${hint}
        <div class="rv-summary">
          <div class="rv-card"><span>${res.mode === 'dual' ? `±${res.tolerance} ct 命中率` : '±25 ct 稳定率'}</span><strong class="${levelClass}">${o ? Math.round(o.match) + '%' : '—'}</strong><small>${o ? '有效时长 ' + o.seconds.toFixed(1) + ' 秒' + (res.mode === 'dual' && res.ignoreOctave ? '（忽略八度）' : '') : '暂无有效重合音高'}</small></div>
          <div class="rv-card"><span>平均绝对偏差</span><strong>${o ? Math.round(o.meanAbs) + ' ct' : '—'}</strong><small>${res.mode === 'dual' ? '相对移调后原唱' : '相对最近半音'}</small></div>
          <div class="rv-card"><span>偏高 / 偏低占比</span><strong>${o ? Math.round(o.sharpPct) + '% / ' + Math.round(o.flatPct) + '%' : '—'}</strong><small>超出容差帧分布</small></div>
          <div class="rv-card"><span>需重点练习</span><strong class="${res.topIssues.length ? 'warn' : 'good'}">${res.topIssues.length} 句</strong><small>共切分 ${res.phrases.length} 句</small></div>
        </div>
        ${rangeHtml}
        <div class="rv-grid">
          <section class="rv-panel">
            <div class="rv-panel-head"><h3>最需要练的 Top 5 跑调句</h3></div>
            <div id="rvTop" class="rv-top-list"></div>
          </section>
          <section class="rv-panel">
            <div class="rv-panel-head">
              <h3 id="rvSelTitle">${selected ? time(selected.start, false) + ' · ' + selected.text : '单句放大对比'}</h3>
            </div>
            <div class="rv-canvas-box"><canvas id="rvCanvas"></canvas></div>
            <div class="rv-practice-bar">
              <button class="btn primary" id="rvLoopPlay"><i data-i="play"></i>循环练这一句</button>
              ${res.mode === 'dual' ? `<button class="btn" id="rvListenRef">只听原曲</button><button class="btn" id="rvListenTake">只听自己</button><button class="btn" id="rvListenBoth">合听</button>` : ''}
              <button class="btn" id="rvSlow" aria-pressed="${slowMode}">0.75× 慢听</button>
              <button class="btn" id="rvToRoll">看大图</button>
            </div>
          </section>
        </div>
        <section class="rv-panel">
          <div class="rv-panel-head">
            <h3>全部逐句音准榜单</h3>
            <button class="rv-chip" id="rvFilterAll" aria-pressed="${filterMode === 'all'}">全部 (${res.phrases.length})</button>
            <button class="rv-chip" id="rvFilterBad" aria-pressed="${filterMode === 'bad'}">仅看红黄句</button>
            <button class="rv-chip" id="rvSortTime" aria-pressed="${sortMode === 'time'}">按时间</button>
            <button class="rv-chip" id="rvSortBad" aria-pressed="${sortMode === 'bad'}">按严重度</button>
          </div>
          <div id="rvAll" class="rv-all-list"></div>
        </section>`;
      drawIcons(root);
      bindHeader(res, lastSheet);

      const topEl = $('rvTop');
      if (!res.topIssues.length) topEl.innerHTML = '<div class="rv-empty">整首表现很稳，没有明显跑调句</div>';
      else topEl.replaceChildren(...res.topIssues.map(p => makeRow(p, p.index === selectedIdx)));

      let list = res.phrases.slice();
      if (filterMode === 'bad') list = list.filter(p => p.level !== 'green');
      if (sortMode === 'bad') list.sort((a, b) => b.severity - a.severity);
      const allEl = $('rvAll');
      if (!list.length) allEl.innerHTML = '<div class="rv-empty">当前筛选下没有乐句</div>';
      else allEl.replaceChildren(...list.map(p => makeRow(p, p.index === selectedIdx)));

      drawPhraseCanvas($('rvCanvas'), selected);

      $('rvFilterAll').onclick = () => { filterMode = 'all'; refresh(); };
      $('rvFilterBad').onclick = () => { filterMode = 'bad'; refresh(); };
      $('rvSortTime').onclick = () => { sortMode = 'time'; refresh(); };
      $('rvSortBad').onclick = () => { sortMode = 'bad'; refresh(); };

      $('rvLoopPlay').onclick = () => {
        if (!selected) return;
        selectAB(selected.start, selected.end);
        if (audio.paused) play();
      };
      if ($('rvListenRef')) $('rvListenRef').onclick = () => { practice.listen('ref'); if (selected) seek(selected.start); };
      if ($('rvListenTake')) $('rvListenTake').onclick = () => { practice.listen('take'); if (selected) seek(selected.start); };
      if ($('rvListenBoth')) $('rvListenBoth').onclick = () => { practice.listen('both'); if (selected) seek(selected.start); };
      $('rvSlow').onclick = () => {
        slowMode = !slowMode;
        setSpeed(slowMode ? 0.75 : 1);
        $('rvSlow').setAttribute('aria-pressed', slowMode);
        toast(slowMode ? '已切换至 0.75× 慢速试听' : '已恢复 1.0× 常速');
      };
      $('rvToRoll').onclick = () => {
        showPitch();
        if (selected) selectAB(selected.start, selected.end);
      };
    }

    function tick() {
      if (root.hidden) return;
      if (viewTab === 'sheet') {
        highlightPlaying();
        return;
      }
      if (!lastResult) return;
      const selected = lastResult.phrases[selectedIdx];
      if (selected) drawPhraseCanvas($('rvCanvas'), selected);
    }

    return { refresh, tick, syncPrefs };
  };
})();
