// A multiresolution short-time Fourier transform. Each band has the same
// transform size, with longer analysis windows for lower frequencies.
function initSpectrogram(){
  const makeCanvas=()=>typeof document==='undefined'?new OffscreenCanvas(1,1):document.createElement('canvas');
  const N = 256, ROWS = 224, COLS = 128;
  const tau = Math.PI * 2;
  const hann = Float32Array.from({length: N}, (_, i) => (1 - Math.cos(tau * i / N)) * 2 / N);
  const cosine = Float32Array.from({length: N / 2}, (_, i) => Math.cos(tau * i / N));
  const sine = Float32Array.from({length: N / 2}, (_, i) => -Math.sin(tau * i / N));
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
          re[z] = re[j] - r;
          im[z] = im[j] - s;
          re[j] += r;
          im[j] += s;
        }
      }
    }
    for (let i = 0; i <= N / 2; i++) re[i] = re[i] ** 2 + im[i] ** 2;
  }

  // Hann-windowed sinc prevents high harmonics folding into the lower bands.
  function lowpass(stride) {
    if (stride === 1) return [1];
    const radius = 5 * stride;
    return Float32Array.from({length: 2 * radius + 1}, (_, i) => {
      const t = Math.PI * (i - radius) / stride;
      return (t ? Math.sin(t) / t : 1) * (1 + Math.cos(t / 5)) / (2 * stride);
    });
  }

  globalThis.createSpectrogram = function createSpectrogram(samples, sampleRate) {
    let lastPalette;
    const rgba=new Uint8ClampedArray(256*4);
    const rgb=new Uint32Array(rgba.buffer);
    function recolor(stops){
      const key=stops.join('');
      if(key===lastPalette)return;
      lastPalette=key;
      lastView=null;
      cache.clear();
      const colors=stops.map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
      for(let i=0;i<256;i++){
        const pos=i*(colors.length-1)/255;
        const j=Math.min(colors.length-2,Math.floor(pos));
        for(let k=0;k<3;k++){
          rgba[i*4+k]=colors[j][k]+(colors[j+1][k]-colors[j][k])*(pos-j);
        }
        rgba[i*4+3]=255;
      }
    }
    const duration = samples.length / sampleRate;
    // Keep a fixed display gain as the timeline moves. Short probes of the
    // whole track lift quiet recordings without changing playback volume.
    let peak = 0;
    const step = Math.max(128, Math.ceil(samples.length / 512));
    for (let i = 0; i < samples.length; i += step) {
      const end = Math.min(samples.length, i + 128);
      for (let j = i; j < end; j++) peak = Math.max(peak, Math.abs(samples[j]));
    }
    const gainDb = Math.max(0, Math.min(24, 20 * Math.log10(0.6 / (peak || 1))));
    const bands = [1500, 4200, 11000].map(rate => {
      const stride = Math.max(1, Math.floor(sampleRate / rate));
      return {stride, taps: lowpass(stride), rows: []};
    });
    for (let y = 0; y < ROWS; y++) {
      const hz = 4096 * (65 / 4096) ** ((y + 0.5) / ROWS);
      const mid = Math.max(0, Math.min(1, (hz - 340) / 160));
      const high = Math.max(0, Math.min(1, (hz - 1020) / 420));
      [1 - mid, mid - high, high].forEach((weight, i) => {
        const pos = hz * N * bands[i].stride / sampleRate;
        if (weight > 0 && pos < N / 2) {
          const bin = Math.floor(pos);
          bands[i].rows.push({y, bin, fraction: pos - bin, weight});
        }
      });
    }
    const re = new Float32Array(N), im = new Float32Array(N);
    const power = new Float32Array(COLS * ROWS);
    const cache = new Map();

    function tile(index, density) {
      const key = density + ':' + index;
      if (cache.has(key)) {
        const saved = cache.get(key);
        cache.delete(key);
        cache.set(key, saved);
        return saved;
      }
      const canvas = makeCanvas();
      canvas.width = COLS;
      canvas.height = ROWS;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(COLS, ROWS);
      const rgba = new Uint32Array(pixels.data.buffer);
      power.fill(0);
      for (const {stride, taps, rows} of bands) {
        // Consecutive windows overlap. Filter each input sample only once
        // per band, skipping gaps at the wide zoom levels.
        const hop = sampleRate / (stride * density);
        const start = (index * COLS + 0.5) * hop;
        const frame = new Float32Array(N);
        let previous = -Infinity;
        for (let x = 0; x < COLS; x++) {
          const offset = Math.round(start + x * hop) - N / 2;
          const fresh = Math.min(N, offset - previous);
          if (fresh < N) frame.copyWithin(0, fresh);
          for (let j = N - fresh; j < N; j++) {
            const i = (offset + j) * stride - (taps.length >> 1);
            let value = 0;
            const end = Math.min(taps.length, samples.length - i);
            for (let k = Math.max(0, -i); k < end; k++) value += samples[i + k] * taps[k];
            frame[j] = value;
          }
          previous = offset;
          transform(frame, re, im);
          for (const row of rows) {
            const a = re[row.bin], b = re[row.bin + 1];
            power[row.y * COLS + x] += (a + (b - a) * row.fraction) * row.weight;
          }
        }
      }
      for (let i = 0; i < rgba.length; i++) {
        const db = 10 * Math.log10(power[i] + 1e-12) + gainDb;
        rgba[i] = rgb[Math.max(0, Math.min(255, Math.round((db + 70) * 255 / 59)))];
      }
      ctx.putImageData(pixels, 0, 0);
      // Reduce the same log-frequency bins for the optional scope views.
      // Store only eight magnitudes per column, independent of display size.
      const peaks=new Float32Array(COLS*8);
      for(let i=0;i<power.length;i++){
        const j=Math.floor(i/(COLS*ROWS/8))*COLS+i%COLS;
        if(power[i]>peaks[j])peaks[j]=power[i];
      }
      const result={canvas,peaks};
      cache.set(key,result);
      if (cache.size > 32) cache.delete(cache.keys().next().value);
      return result;
    }

    // Compose whole tiles before cropping the fractional view. This avoids
    // seams and allows continuous scrolling with one drawImage per frame.
    const strip = makeCanvas();
    strip.height = ROWS;
    let lastView;
    function draw(ctx, x, y, width, height, startSeconds, endSeconds, stops) {
      recolor(stops);
      const span = endSeconds - startSeconds;
      if (span <= 0 || width <= 0 || height <= 0) return;
      ctx.save();
      ctx.fillStyle = stops[0];
      ctx.fillRect(x, y, width, height);
      const start = Math.max(0, startSeconds), end = Math.min(duration, endSeconds);
      if (end > start) {
        const density = Math.min(256, 2 ** Math.round(Math.log2(Math.min(width, 2048) / span)));
        const first = Math.floor(start * density / COLS);
        const last = Math.ceil(end * density / COLS);
        const view = [density, first, last].join(':');
        if (lastView !== view) {
          strip.width = (last - first) * COLS;
          const target = strip.getContext('2d');
          for (let i = first; i < last; i++) target.drawImage(tile(i, density).canvas, (i - first) * COLS, 0);
          lastView = view;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(strip, start * density - first * COLS, 0, (end - start) * density, ROWS,
          x + (start - startSeconds) / span * width, y, (end - start) / span * width, height);
      }
      ctx.restore();
    }
    let hold;
    function scope(ctx,x,y,width,height,start,end,paint,motion){
      const span=end-start,led=paint.style==='titanium';
      if(span<=0||width<=0||height<=0)return;
      const density=Math.min(256,2**Math.round(Math.log2(Math.min(2048,width)/span)));
      // On the VFD the segments are mounted in a fixed grid. Sample a
      // moving interval per column instead of sliding the display itself.
      const lanes=Math.max(1,Math.min(76,Math.floor(width/7)));
      const stride=led?density*span/lanes:Math.max(1,Math.round(density*span*9/width));
      const dx=led?width/lanes:stride*width/(density*span);
      const first=led?start*density:Math.floor(start*density/stride)*stride;
      const bands=led?1:8;
      const values=Array.from({length:bands},()=>[]);
      let index=-1,data;
      const columns=led?lanes:Math.ceil((end*density-first)/stride)+1;
      const peak=new Float32Array(bands);
      for(let i=0;i<columns;i++){
        const pos=first+i*stride;
        peak.fill(0);
        for(let col=Math.floor(pos);col<pos+stride;col++){
          if(col<0||col>=duration*density)continue;
          if(index!==Math.floor(col/COLS)){
            index=Math.floor(col/COLS);
            data=tile(index,density).peaks;
          }
          for(let b=0;b<8;b++){
            const k=led?0:b;
            peak[k]=Math.max(peak[k],data[b*COLS+col%COLS]);
          }
        }
        for(let b=0;b<bands;b++){
          const value=Math.min(1,Math.max(0,(10*Math.log10(peak[b]+1e-12)+gainDb+52)/55));
          values[b].push(led?value**1.55:value);
        }
      }
      ctx.save();ctx.translate(x,y);
      ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
      ctx.fillStyle=paint.screen;ctx.fillRect(0,0,width,height);
      const left=led?0:(first/density-start)*width/span;
      if(led){
        const rows=Math.max(8,Math.floor(height/7)),step=height/(rows+1);
        const animate=motion?.animated&&!motion.jump;
        // A fractional pan can change the computed span by a few ulps.
        if(!animate||hold?.lanes!==lanes||hold.rows!==rows||Math.abs(hold.span-span)>1e-6||motion.now-hold.time>150)
          hold={lanes,rows,span,peaks:new Float32Array(lanes)};
        hold.time=motion?.now;
        for(let row=0;row<rows;row++){
          ctx.fillStyle=row/rows>.8?paint.hot:row/rows>.6?paint.gold:paint.signal;
          for(let i=0;i<values[0].length;i++){
            if(values[0][i]*rows>row)ctx.fillRect(left+i*dx+1,height-(row+1)*step+1,Math.max(1,dx-2),step-2);
          }
        }
        ctx.fillStyle=paint.hot;
        for(let i=0;i<lanes;i++){
          const level=Math.ceil(values[0][i]*rows);
          const cap=hold.peaks[i]=Math.max(level,hold.peaks[i]-(motion?.dt||0)*9.5);
          if(cap>0)ctx.fillRect(left+i*dx+1,Math.max(0,height-(cap+.75)*step),Math.max(1,dx-2),2);
        }
      }else{
        hold=null;
        for(let b=0;b<8;b++){
          const color=paint.notes[10-Math.round(b*10/7)];
          ctx.beginPath();
          // Stagger the ridgelines vertically but preserve silence and use
          // the magnitude of each band directly for the relief.
          const lift=Math.min(36,height*.34),base=lift+b*(height-lift-3)/7;
          for(let i=0;i<values[b].length;i++)ctx.lineTo(left+i*dx,base-lift*values[b][i]);
          ctx.strokeStyle=color;ctx.lineWidth=1.4;ctx.stroke();
          ctx.lineTo(width,height);ctx.lineTo(left,height);ctx.closePath();
          ctx.fillStyle=color+'31';ctx.fill();
        }
      }
      ctx.restore();
    }
    return {draw,scope};
  };
}
initSpectrogram();
