(() => {
  'use strict';

  // Like Music.at, a frame represents the time up to the midpoint between
  // it and the next frame. Exclude unvoiced and filtered frames everywhere.
  function summarize({frames, duration, low=1, high=127}) {
    const buckets = new Map(), cents = new Float64Array(101);
    let voiced = 0, run = null;
    for (let i = 0; i < frames.length; i++) {
      const {time, value} = frames[i];
      const n = Math.round(value);
      // Use the same stable limits as the header. Keep in-range glides and
      // vibrato, but do not count isolated outliers or bridge across them.
      if (!Number.isFinite(n) || n < 1 || n > 127 || n < low || n > high) { run = null; continue; }
      const start = i ? Math.max(0, (time + frames[i-1].time) / 2) : 0;
      const end = i + 1 < frames.length ? Math.min(duration, (time + frames[i+1].time) / 2) : duration;
      const dt = end - start;
      if (!(dt > 0)) continue;
      voiced += dt;
      const deviation = Math.round((value - n) * 100);
      cents[50 + deviation] += dt;
      let bin = buckets.get(n);
      if (!bin) {
        bin = {n, seconds:0, longest:0, at:time};
        buckets.set(n, bin);
      }
      bin.seconds += dt;
      // Seek to the first frame itself, avoiding a midpoint rounding back
      // to the preceding note on the pitch curve.
      if (run?.n !== n) run = {n, start, at:time};
      if (end - run.start > bin.longest + 1e-9) {
        bin.longest = end - run.start;
        bin.at = run.at;
      }
    }
    if (!voiced) return null;
    const notes = Array.from(buckets.values()).sort((a,b) => a.n - b.n);
    const ranked = notes.slice().sort((a,b) => Math.abs(b.seconds-a.seconds) < 1e-9 ? a.n-b.n : b.seconds-a.seconds);
    const longest = notes.reduce((a,b) => a.longest >= b.longest ? a : b);
    function percentile(p) {
      let sum = 0;
      for (const note of notes) {
        sum += note.seconds;
        if (sum + 1e-9 >= voiced * p) return note.n;
      }
      return notes[notes.length - 1].n;
    }
    // The deviation is measured against the nearest equal-tempered note.
    // At an exact 50/50 split, take the midpoint of the two central values.
    let sum = 0, median = 0;
    for (let i = 0; i < cents.length; i++) {
      sum += cents[i];
      if (sum + 1e-9 < voiced / 2) continue;
      median = i - 50;
      if (Math.abs(sum - voiced / 2) < 1e-9) {
        let j = i + 1;
        while (j < cents.length && !cents[j]) j++;
        if (j < cents.length) median += (j - i) / 2;
      }
      break;
    }
    return {voiced, coverage:voiced/duration, notes, ranked, longest, cents, median,
            mainLow:percentile(.05), mainHigh:percentile(.95)};
  }

  function scale(peak) {
    const step = [1,2,3,4,5,10,15,20,25].find(v => v * 5 + 1e-9 >= peak) || 25;
    const count = Math.max(3, Math.ceil((peak - 1e-9) / step));
    return {step, count, max:step * count};
  }
  globalThis.summarizePitch=summarize;
  if (typeof module !== 'undefined') module.exports = {summarize, scale};

  const barsIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2.6" aria-hidden="true"><path d="M3 19v-5m6 5V5m6 14V9m6 10v-8"/></svg>';
  const jumpIcon = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15 15 5M5.5 5H15v9.5"/></svg>';
  const pct = share => (100 * share).toFixed(1) + '%';
  const seconds = s => s < .01 ? '<0.01 s' : s.toFixed(2) + ' s';
  const signed = n => (n > 0 ? '+' : '') + n;
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };

  globalThis.createInsights = function createInsights({seek, showPitch}) {
    const panel = document.getElementById('insights');
    const {note, time, at} = Music;
    let track, prefs, data, needsDraw, columns, active, signature;
    let marks = new Map();
    const name = n => note(n, prefs);
    const jump = bin => { showPitch(); seek(bin.at); };
    const query = cls => panel.querySelector('.is-' + cls);
    function highlight(n, on) {
      for (const el of marks.get(n) || []) {
        if (on) el.setAttribute('aria-current', 'true');
        else el.removeAttribute('aria-current');
      }
    }
    function link(el, bin) {
      const label = name(bin.n) + '，累计 ' + seconds(bin.seconds) + '，占比 ' + pct(bin.seconds / data.voiced)
        + '，跳转到最长片段 ' + time(bin.at);
      el.setAttribute('aria-label', label);
      el.onclick = () => jump(bin);
      if (!marks.has(bin.n)) marks.set(bin.n, []);
      marks.get(bin.n).push(el);
      el.style.setProperty('--tone','var(--tone-'+bin.n%12+')');
    }
    function resize() {
      if (!columns || panel.hidden) return;
      const last=columns.childElementCount-1;
      const width = columns.clientWidth / (last+1);
      columns.classList.toggle('is-compact', width < 25);
      columns.classList.toggle('is-narrow', width < 14);
      // Keep both limits legible even when there is only room for a few ticks.
      const gap=Math.ceil(31/Math.max(1,width));
      let previous=0;
      for(let i=0;i<=last;i++){
        const cell=columns.children[i];
        const visible=i===0 || i===last || (i-previous>=gap && last-i>=gap &&
          (width>=34 || !cell.classList.contains('is-black')));
        cell.querySelector('.is-label').hidden=!visible;
        if(visible) previous=i;
      }
    }
    new ResizeObserver(resize).observe(panel);

    function distribution() {
      const grid = query('grid'), detail = query('detail');
      const hint = '点击音柱，跳转到该音持续最久的片段';
      detail.textContent = hint;
      const axis = scale(100 * data.ranked[0].seconds / data.voiced);
      for (let i = 0; i <= axis.count; i++) {
        const line = make('div', 'is-line');
        line.style.bottom = i * 100 / axis.count + '%';
        line.append(make('span', '', i * axis.step + '%'));
        grid.append(line);
      }
      columns = make('div', 'is-columns');
      const first = data.notes[0].n, last = data.notes.at(-1).n;
      const bins = new Map(data.notes.map(bin => [bin.n, bin]));
      for (let n = first; n <= last; n++) {
        const bin = bins.get(n);
        const cell = make(bin ? 'button' : 'div', 'is-column');
        const label = make('span', 'is-label', name(n));
        const pc = n % 12;
        if ([1,3,6,8,10].includes(pc)) cell.classList.add('is-black');
        if (pc === 0) cell.classList.add('is-octave');
        if (bin) {
          const share = bin.seconds / data.voiced;
          link(cell, bin);
          const bar = make('span', 'is-bar');
          bar.style.height = Math.min(100, share * 10000 / axis.max) + '%';
          if (n < data.mainLow || n > data.mainHigh) cell.classList.add('is-outer');
          const show = () => {
            const hz = prefs.tuning * 2 ** ((n-69)/12);
            detail.replaceChildren(
              make('b', '', name(n)), make('span', '', hz.toFixed(1) + ' Hz'),
              make('span', '', seconds(bin.seconds)), make('b', '', pct(share)),
              make('span', 'is-jump', '定位 ' + time(bin.at))
            );
            cell.classList.add('is-highlight');
          };
          const reset = () => {
            cell.classList.remove('is-highlight');
            detail.textContent = hint;
          };
          cell.onpointerenter = cell.onfocus = show;
          cell.onpointerleave = cell.onblur = reset;
          cell.append(bar);
        } else cell.classList.add('is-absent');
        cell.append(label);
        columns.append(cell);
      }
      grid.append(columns);
      resize();
    }
    function frequent() {
      const rows = query('ranks');
      for (const bin of data.ranked.slice(0,4)) {
        const row = make('button', 'is-rank');
        const meter = make('span', 'is-meter'), fill = make('i', '');
        fill.style.width = 100 * bin.seconds / data.ranked[0].seconds + '%';
        meter.append(fill);
        row.append(make('b', '', name(bin.n)), meter,
          make('span', 'is-seconds', seconds(bin.seconds)), make('span', '', pct(bin.seconds / data.voiced)));
        link(row, bin);
        row.title = '跳转到 ' + time(bin.at);
        rows.append(row);
      }
    }
    function pitchClasses() {
      // Combine octaves using the same filtered frame durations as the bars.
      const totals=new Float64Array(12);
      for(const bin of data.notes)totals[bin.n%12]+=bin.seconds;
      const max=Math.max(...totals),peak=totals.indexOf(max);
      const names=Array.from(totals,(_,i)=>name(60+i).slice(0,-1));
      const point=(i,r)=>[Math.sin(i*Math.PI/6)*r,-Math.cos(i*Math.PI/6)*r];
      const ring=[23,46,69,92].map(r=>'<circle r="'+r+'"/>').join('');
      const spokes=[],labels=[],sectors=[],points=[];
      for(let i=0;i<12;i++){
        const [x,y]=point(i,109),[u,v]=point(i,92);
        const r=92*totals[i]/max;
        const label=names[i]+' · '+pct(totals[i]/data.voiced);
        spokes.push('<path d="M0 0L'+u+' '+v+'"/>');
        labels.push('<text x="'+x+'" y="'+y+'"><title>'+label+'</title>'+names[i]+'</text>');
        points.push(point(i,r).join(','));
        if(r>0)sectors.push('<path fill="var(--tone-'+i+')" d="M0 0L'+point(i-.44,r)+'A'+r+' '+r+' 0 0 1 '+point(i+.44,r)+'Z"><title>'+label+'</title></path>');
      }
      query('wheel').innerHTML='<h3>十二音级分布</h3><small>合并八度 · 按有效时长</small>'+
        '<svg viewBox="-122 -122 244 244" role="img" aria-label="十二音级时长占比">'+
        '<g class="is-rings">'+ring+spokes.join('')+'</g><polygon points="'+points.join(' ')+'"/>'+
        '<g class="is-petals">'+sectors.join('')+'</g>'+labels.join('')+'</svg>'+
        '<span>最常出现 <b>'+names[peak]+' · '+pct(max/data.voiced)+'</b></span>';
    }
    function deviations() {
      const histogram = query('cents');
      const max = Math.max(...data.cents);
      data.cents.forEach((duration,i) => {
        const column = make('span', '');
        const bar = make('i', '');
        bar.style.height = duration * 100 / max + '%';
        column.title = signed(i - 50) + ' ct · ' + pct(duration / data.voiced);
        column.append(bar);
        histogram.append(column);
      });
      query('median').textContent = signed(data.median) + ' ct';
      query('tuning').textContent = '相对最近半音 · A4 = ' + prefs.tuning + ' Hz';
    }
    function draw() {
      needsDraw = false;
      columns = null;
      active = null;
      marks.clear();
      data = summarize(track);
      if (!data) {
        panel.innerHTML = '<div class="is-empty">' + barsIcon + '<h2>没有可统计的音高</h2><p></p></div>';
        panel.querySelector('p').textContent = prefs.cutoff || prefs.minConfidence
          ? '过滤后没有可统计的音高，请在音高轨迹中降低最低置信度，或在设置中降低低音过滤门限。'
          : '试试清晰的独唱或单音乐器录音。';
        return;
      }
      panel.innerHTML = `
        <aside class="is-wheel"></aside>
        <div class="is-main">
          <div class="is-head">
            <h2>${barsIcon}音高分布 <small class="is-full"></small></h2>
            <span class="is-legend">主要音域</span><span class="is-legend is-current">当前音高</span>
          </div>
          <div class="is-metrics">
            <div title="按有效时长加权，取第 5 到第 95 百分位的音高">
              <span>主要音域 · 90%</span><strong class="is-range"></strong>
            </div>
            <div title="检测到音高的累计时长及其占全曲时长的比例">
              <span>有效时长</span><strong class="is-length"></strong>
            </div>
            <button class="is-held">
              <span>最长持续音 ${jumpIcon}</span><strong></strong>
            </button>
          </div>
          <div class="is-grid" aria-label="各半音占有效时长的比例"></div>
          <div class="is-detail"></div>
        </div>
        <aside class="is-side">
          <div class="is-popular">
            <div class="is-rank-head"><h3>常用音符</h3><span>时长</span><span>占比</span></div>
            <div class="is-ranks"></div>
          </div>
          <div class="is-deviation">
            <div class="is-head"><h3>音分偏差</h3><span>中位数 <b class="is-median"></b></span></div>
            <div class="is-cents" aria-label="音分偏差的时长分布"></div>
            <div class="is-axis"><span>−50</span><span>−25</span><span>0</span><span>+25</span><span>+50</span></div>
            <div class="is-tuning"></div>
          </div>
        </aside>`;
      const {mainLow, mainHigh, longest} = data;
      const first=data.notes[0].n, last=data.notes.at(-1).n;
      query('full').textContent=name(first)+(first===last?'':' – '+name(last));
      query('range').textContent = name(mainLow) + (mainHigh === mainLow ? '' : ' – ' + name(mainHigh));
      query('length').append(time(data.voiced), make('small', '', pct(data.coverage)));
      const held = query('held');
      held.querySelector('strong').append(name(longest.n), make('small', '', seconds(longest.longest)));
      held.title = '定位到 ' + time(longest.at);
      held.onclick = () => jump(longest);
      pitchClasses();
      distribution();
      frequent();
      deviations();
    }
    function load(song, settings) {
      const id = [settings.tuning, settings.notation, settings.cutoff, settings.minConfidence, song.low, song.high, song.frames.length, song.duration].join(':');
      if (track?.frames !== song.frames || signature !== id) {
        // Keep only what Music.at needs. A cached view must not pin the
        // original audio, separated stems or spectrogram of a previous song.
        track = {frames:song.frames, duration:song.duration, low:song.low, high:song.high};
        prefs = settings;
        signature = id;
        needsDraw = true;
      }
      if (needsDraw && !panel.hidden) draw();
    }
    function tick(seconds) {
      if (panel.hidden || !track) return;
      if (needsDraw) draw();
      if (!data) return;
      const n = Math.round(at(track, seconds)?.value || 0);
      if (n === active) return;
      highlight(active, false);
      highlight(n, true);
      active = n;
    }
    return {load, tick};
  };
})();
