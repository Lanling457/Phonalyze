// Pitch values are never rounded in the curve. A separate run-length pass
// groups nearby frames into the semitone blocks used for MIDI and the roll.
function initMusic(){
  const clamp = (x, a, b) => Math.max(a, Math.min(x, b));
  const midi = (hz, tuning = 440) => hz > 0 ? 69 + 12 * Math.log2(hz / tuning) : 0;
  const sharp = 'C C♯ D D♯ E F F♯ G G♯ A A♯ B'.split(' ');
  const flat = 'C D♭ D E♭ E F G♭ G A♭ A B♭ B'.split(' ');
  function note(value, prefs) {
    if (!value) return '—';
    const n = Math.round(value);
    return (prefs.notation === 'flat' ? flat : sharp)[n % 12] + (Math.floor(n / 12) - 1);
  }
  // A gradient anchored to the same semitone coordinates as the grid. Both
  // the live canvas and the offline renderer use it for continuous glides.
  function pitchStroke(c,paint,y,low,high) {
    if(!paint.multi || high<=low)return paint.pitch;
    const gradient=c.createLinearGradient(0,y(low),0,y(high));
    for(let n=low;n<=high;n++)gradient.addColorStop((n-low)/(high-low),paint.notes[(n%12+12)%12]);
    return gradient;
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
  function filteredMidi(f, prefs) {
    if (f.hz < prefs.cutoff) return 0;
    return midi(f.hz, prefs.tuning);
  }
  function prepare(track, prefs) {
    const { frames, hop } = track, radius = prefs.smoothing;
    for (const f of frames) f.value=filteredMidi(f,prefs);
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
        prev.last=i;
        prev.confidence += (f.confidence - prev.confidence) / ++prev.count;
      } else {
        runs.push({first:i,last:i,start:f.time - hop / 2, end:f.time + hop / 2, n:Math.round(f.y),confidence:f.confidence,count:1});
      }
    }
    const notes = [];
    for (const run of runs) {
      // Test the run before clipping half a frame off the file boundaries.
      if (run.end - run.start + 1e-9 < Math.min(0.064, track.duration * .5)) continue;
      run.start = Math.max(0, run.start);
      run.end = Math.min(run.end, track.duration);
      const prev = notes[notes.length - 1];
      if (prev && prev.n === run.n && run.start - prev.end < .08) {
        prev.end = run.end;
        prev.last=run.last;
        prev.count += run.count;
        prev.confidence += (run.confidence - prev.confidence) * run.count / prev.count;
      }
      else notes.push(run);
    }
    // Freeze segmentation before applying confidence. Never split a note
    // at a weak frame or regroup neighbours when the threshold changes.
    track.blocks=notes;
    for(const f of frames) {
      f.rawValue=f.value;
      f.rawY=f.y;
      f.block=null;
    }
    for(const block of notes) {
      for(let i=block.first;i<=block.last;i++) frames[i].block=block;
    }
    filterBlocks(track,prefs.minConfidence);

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

  function percent(score) {
    return Math.floor((score??0)*100+1e-9);
  }
  function filterBlocks(track,min=0) {
    const notes=[];
    for(const block of track.blocks) {
      block.visible=percent(block.confidence)>=min;
      if(block.visible) notes.push(block);
    }
    track.notes=notes;
    const observed=new Uint8Array(128);
    let voiced=0, kept=0;
    for(const f of track.frames) {
      const keep=!min || f.block?.visible;
      f.value=keep ? f.rawValue : 0;
      f.y=keep ? f.rawY : 0;
      if(f.hz>0) voiced++;
      if(f.value) {
        kept++;
        observed[Math.round(f.value)]=1;
      }
    }
    track.retained=voiced ? kept/voiced : null;
    // Stable blocks bound the distribution. Smoothing can create a semitone
    // never sung, so only report endpoints backed by actual filtered frames.
    let low=Infinity, high=-Infinity;
    for(const {n} of notes) {
      low=Math.min(low,n);
      high=Math.max(high,n);
    }
    low=observed.indexOf(1,Math.max(1,low));
    high=observed.lastIndexOf(1,Math.max(0,high));
    if(low<1 || low>high) {
      low=kept ? observed.indexOf(1) : Infinity;
      high=kept ? observed.lastIndexOf(1) : -Infinity;
    }
    track.low=low;
    track.high=high;
  }

  function wave(samples, sampleRate, right=null, subtract=null, gain=1) {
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
      view.setInt16(offset,clamp((samples[i]-sub)*gain,-1,1)*32767,true);offset+=2;
      if(right){view.setInt16(offset,clamp((right[i]-sub)*gain,-1,1)*32767,true);offset+=2}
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
  // Store the PCM files verbatim. Stream CRC calculation to avoid copying
  // both full recordings into another contiguous buffer.
  async function stemZip(vocal,backing,demo=false) {
    const table=Uint32Array.from({length:256},(_,n)=>{
      for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
      return n;
    });
    const u16=n=>[n&255,n>>>8&255];
    const u32=n=>[...u16(n),...u16(n>>>16)];
    const parts=[],directory=[];
    let offset=0;
    for(const [name,file] of [[demo?'主旋律.wav':'人声.wav',vocal],['伴奏.wav',backing]]) {
      const label=new TextEncoder().encode(name);
      let crc=-1;
      for await(const chunk of file.stream()){
        for(let i=0;i<chunk.length;i++)crc=table[(crc^chunk[i])&255]^(crc>>>8);
      }
      const fields=[...u16(20),...u16(2048),0,0,0,0,33,0,...u32(~crc),
        ...u32(file.size),...u32(file.size),...u16(label.length),0,0];
      const header=new Uint8Array([80,75,3,4,...fields,...label]);
      parts.push(header,file);
      directory.push(new Uint8Array([80,75,1,2,20,0,...fields,...new Array(10).fill(0),...u32(offset),...label]));
      offset+=header.length+file.size;
    }
    const end=new Uint8Array([80,75,5,6,0,0,0,0,2,0,2,0,...u32(directory[0].length+directory[1].length),...u32(offset),0,0]);
    return new Blob([...parts,...directory,end],{type:'application/zip'});
  }
  globalThis.Music = {clamp,midi,note,pitchStroke,time,lower,at,filteredMidi,prepare,percent,filterBlocks,wave,csv,midiFile,stemZip};
}
initMusic();
