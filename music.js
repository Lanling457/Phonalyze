// Pitch values are never rounded in the curve. A separate run-length pass
// groups nearby frames into the semitone blocks used for MIDI and the roll.
(() => {
  const clamp = (x, a, b) => Math.max(a, Math.min(x, b));
  const midi = (hz, tuning = 440) => hz > 0 ? 69 + 12 * Math.log2(hz / tuning) : 0;
  const sharp = 'C C♯ D D♯ E F F♯ G G♯ A A♯ B'.split(' ');
  const flat = 'C D♭ D E♭ E F G♭ G A♭ A B♭ B'.split(' ');
  function note(value, prefs) {
    if (!value) return '—';
    const n = Math.round(value);
    return (prefs.notation === 'flat' ? flat : sharp)[n % 12] + (Math.floor(n / 12) - 1);
  }
  function time(t, decimal = true) {
    const cs = Math.max(0, Math.round(t * 100));
    const two = n => String(Math.floor(n)).padStart(2, '0');
    return two(cs / 6000) + ':' + two(cs / 100 % 60) + (decimal ? '.' + two(cs % 100) : '');
  }
  function lower(frames, t) {
    let a = 0, b = frames.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (frames[m].time < t) a = m + 1;
      else b = m;
    }
    return a;
  }
  function at(track, t) {
    if (t < 0 || t > track.duration) return;
    const i = lower(track.frames, t), p = track.frames[i - 1], q = track.frames[i];
    return (!q || (p && t - p.time < q.time - t)) ? p : q;
  }
  function prepare(track, prefs) {
    const { frames, hop } = track, radius = prefs.smoothing;
    for (const f of frames) f.value = f.hz < prefs.cutoff ? 0 : midi(f.hz, prefs.tuning);
    const runs = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      f.y = f.value;
      if (!f.value) continue;
      let total = f.value * (radius + 1), count = radius + 1;
      for (const dir of [-1, 1]) {
        for (let j = 1; j <= radius; j++) {
          const next = frames[i + dir * j];
          if (!next?.value || Math.abs(next.value - f.value) > 1.4) break;
          total += next.value * (radius - j + 1);
          count += radius - j + 1;
        }
      }
      f.y = total / count;
      const prev = runs[runs.length - 1];
      if (prev && f.time - prev.end < hop && Math.abs(f.y - prev.n) < 0.58) {
        prev.end = f.time + hop / 2;
      } else {
        runs.push({start:f.time - hop / 2, end:f.time + hop / 2, n:Math.round(f.y)});
      }
    }
    const notes = [];
    for (const run of runs) {
      // Test the run before clipping half a frame off the file boundaries.
      if (run.end - run.start + 1e-9 < Math.min(0.064, track.duration * .5)) continue;
      run.start = Math.max(0, run.start);
      run.end = Math.min(run.end, track.duration);
      const prev = notes[notes.length - 1];
      if (prev && prev.n === run.n && run.start - prev.end < .08) prev.end = run.end;
      else notes.push(run);
    }
    track.notes = notes;
    const ns = notes.length ? notes.map(v => v.n) : frames.filter(f => f.value).map(f => Math.round(f.value));
    track.low = ns.reduce((n, x) => Math.min(n, x), Infinity);
    track.high = ns.reduce((n, x) => Math.max(n, x), -Infinity);
    if (prefs.energy && !track.levels) {
      const {samples,sampleRate}=track;
      const radius = Math.ceil(sampleRate*.02);
      track.levels=frames.map(f=>{
        const pos=Math.round(f.time*sampleRate);
        const a=Math.max(0,pos-radius),b=Math.min(samples.length,pos+radius);
        let sum=0;
        for (let j=a; j<b; j++) sum+=samples[j]**2;
        return 10*Math.log10(sum/Math.max(1,b-a)+1e-12);
      });
    }
  }

  function wave(samples, sampleRate, right=null, subtract=null) {
    const channels=right?2:1;
    const data = new ArrayBuffer(44 + samples.length * channels * 2);
    const view = new DataView(data);
    const str = (offset, s) => [...s].forEach((c,i) => view.setUint8(offset+i, c.charCodeAt(0)));
    const u16 = (o, v) => view.setUint16(o, v, true);
    const u32 = (o, v) => view.setUint32(o, v, true);
    str(0, 'RIFF'); u32(4, data.byteLength - 8); str(8, 'WAVEfmt ');
    u32(16, 16); u16(20, 1); u16(22, channels); u32(24, sampleRate);
    u32(28, sampleRate * 2 * channels); u16(32, 2 * channels); u16(34, 16); str(36, 'data'); u32(40, samples.length * 2 * channels);
    for (let i=0,offset=44;i<samples.length;i++) {
      const sub=subtract?.[i]||0;
      view.setInt16(offset,clamp(samples[i]-sub,-1,1)*32767,true);offset+=2;
      if(right){view.setInt16(offset,clamp(right[i]-sub,-1,1)*32767,true);offset+=2}
    }
    return new Blob([data], {type:'audio/wav'});
  }

  function csv(track, prefs) {
    const rows = ['\uFEFF时间(s),基频(Hz),音名,MIDI,偏差(ct),置信度\r\n'];
    for (const f of track.frames) {
      const {time, hz, value, confidence} = f;
      const n = Math.round(value);
      const fields = value ? [hz.toFixed(3), note(n,prefs), n, ((value - n)*100).toFixed(2)] : ['','','',''];
      rows.push([time.toFixed(4), ...fields, (value ? confidence : 0).toFixed(4)].join(',') + '\r\n');
    }
    return new Blob(rows, { type:'text/csv;charset=utf-8' });
  }

  function midiFile(track) {
    // Format 0, 120 bpm, 480 ticks per beat. Encode absolute note boundaries
    // before differencing to avoid accumulated timing drift on long clips.
    const bytes = [0,255,81,3,7,161,32];
    let tick = 0;
    function delta(t) {
      const next = Math.round(t * 960);
      let diff = next - tick;
      const a = [diff & 127];
      while (diff >>= 7) a.unshift((diff & 127) | 128);
      bytes.push(...a);
      tick = next;
    }
    for (const {start,end,n} of track.notes) {
      delta(start); bytes.push(144, n, 96);
      delta(end); bytes.push(128, n, 0);
    }
    delta(track.duration);
    bytes.push(255,47,0);
    const len = bytes.length;
    const head = [77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,len>>24,len>>16,len>>8,len];
    return new Blob([new Uint8Array(head), new Uint8Array(bytes)], {type:'audio/midi'});
  }
  globalThis.Music = {clamp,midi,note,time,lower,at,prepare,wave,csv,midiFile};
})();
