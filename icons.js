(() => {
  const paths = {
    palette:'<path d="M12 3a9 9 0 1 0 0 18c1.8 0 2.7-1.6 1.7-3.1-1.1-1.7.1-3.9 2.1-3.9H18c2 0 3-1.5 3-3.3C21 6.7 17 3 12 3Z"/><path d="M7.3 12h.1m2-4h.1m4-1h.1m3.2 3h.1" stroke-width="2.8"/>',
    arrowLeft:'M20 12H4m7-7-7 7 7 7',
    reset:'M4 5v6h6M4 11a8.5 8.5 0 1 1 2 7',
    toStart:'M5 5v14M19 5 9 12l10 7Z',
    markIn:'M11 4H6v16h5m-1-8h11m-4-4 4 4-4 4',
    markOut:'M13 4h5v16h-5m1-8H3m4-4-4 4 4 4',
    wide:'<rect x="2" y="5.5" width="20" height="13" rx="2"/>',
    tall:'<rect x="5.5" y="2" width="13" height="20" rx="2"/>',
    film:'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 9l5 3-5 3Z',
    stats:'M4 20v-6m5.3 6V8m5.4 12V4M20 20v-9',
    review:'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2m-6 9 2 2 4-4',
    fit:'M4 4v16M20 4v16M8 12h8m-6-3-3 3 3 3m4-6 3 3-3 3',
    library:'M3.5 5v14M8 5v14m4.5-14v14m3-14 5 14',
    trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    stack:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
    info:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M12 11v5M12 7.5v.2',
    upload:'M12 16V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    download:'M12 3v13m5-5-5 5-5-5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
    mic:'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6',
    settings:'m9.6 3 .5-1h3.8l.7 2.4 2.2 1.3 2.5-.5 1.9 3.3-1.8 1.9v3.2l1.8 1.9-1.9 3.3-2.5-.5-2.2 1.3-.7 2.4h-3.8l-.7-2.4-2.2-1.3-2.5.5-1.9-3.3 1.8-1.9v-3.2L2.8 8.5l1.9-3.3 2.5.5 2.2-1.3z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0',
    help:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M9 9a3 3 0 1 1 4.7 2.4c-1.5.9-1.7 1.2-1.7 2.2M12 17h.01',
    pulse:'M2 12h3l3-8 5 16 3.5-12 2.2 4H22',
    chevron:'m6 9 6 6 6-6',
    expand:'M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5',
    shrink:'M8 4v5H3m13-5v5h5m0 6h-5v5M3 15h5v5',
    volume:'M3 9v6h4l5 4V5L7 9z M16 9a5 5 0 0 1 0 6m2.8-9a9 9 0 0 1 0 12',
    muted:'M3 9v6h4l5 4V5L7 9z M16 10l5 5m0-5-5 5',
    loop:'m16 2 3 3-3 3M3 12V9c0-2.5 1.5-4 4-4h12M8 22l-3-3 3-3m13-4v3c0 2.5-1.5 4-4 4H5',
    play:'<path fill="currentColor" stroke-width="2.7" d="M7 4.5 20 12 7 19.5Z"/>',
    stop:'<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>',
    pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',
    ab:'<g stroke-width="1.6"><path d="M2 14 5 5l3 9m-5-3h4m9 0h3a2 2 0 1 1 0 4h-3zM16 15h3a2.2 2.2 0 1 1 0 4.4h-3zM12 4h6a2 2 0 0 1 2 2v1M4 18v.5a2 2 0 0 0 2 2h5"/></g>',
    music:'M9 18V5l12-2v13M9 18a3.5 2.7 0 1 1-7 0 3.5 2.7 0 1 1 7 0m12-2a3.5 2.7 0 1 1-7 0 3.5 2.7 0 1 1 7 0',
    table:'M4 4h16v16H4zM4 9h16M4 14h16M10 9v11',
    wave:'M3 10v4m4-8v12m5-16v20m5-15v10m4-7v4',
    image:'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M3 17l6-6 4 4 3-3 5 5M17 7a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
    close:'M6 6l12 12m0-12L6 18',
    tick:'m4 12 5 5L20 6'
  };
  const zoom = 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5M7.5 10.5h6';
  paths.plusZoom = zoom + 'm-3-3v6';
  paths.minusZoom = zoom;
  for (const name of ['back', 'forward']) {
    const mirror = name === 'forward' ? 'translate(24) scale(-1 1)' : '';
    paths[name] = `<path d="M8 2 5 5l3 3M5 5h7A8.4 8.4 0 1 1 3.8 11" transform="${mirror}"/><path stroke-width="1.65" d="M14 10h-4l-.3 3.2c3.5-1.5 5.6.7 4.1 2.9-.9 1.3-3.3 1.1-4.2.2"/>`;
  }
  globalThis.icon = name => {
    const p = paths[name];
    return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${p.startsWith('<') ? p : '<path d="' + p + '"/>'}</svg>`;
  };
  globalThis.drawIcons = root => root.querySelectorAll('[data-i]').forEach(el => el.outerHTML = icon(el.dataset.i));
  drawIcons(document);

  // A small twilight landscape drawn specifically for the demo.
  let seed = 8;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let stars = '', ranges = '', reflections = '';
  for (let j = 0; j < 95; j++) {
    stars += `<circle cx="${rand()*180}" cy="${rand()*82}" r="${rand()*.72+.25}" opacity="${rand()*.75+.2}" fill="#fff"/>`;
  }
  ['#9c6fbb','#805db1','#503e85','#312761','#1e1a44'].forEach((fill, i) => {
    const lake = i > 2;
    let y = 0, d = 'M0 180';
    for (let x = 0; x <= 180; x++) {
      y = y * .94 + (rand()-.5)*2.4;
      const height = (lake?157:101)+i*3-(lake?.78:.46)*Math.abs(84-x)+9*Math.sin(x*.064+i*1.84)+y;
      d += ' L'+x+' '+height.toFixed(1);
    }
    ranges += `<path fill="${fill}" d="${d} V180Z"/>`;
    if (i===2) ranges += '<rect y="110" width="180" height="70" fill="url(#lake)"/>';
  });
  for (let j=0; j<120; j++) {
    const y = 111+rand()*55;
    reflections += `<rect x="${88+(rand()-.5)*(y-95)-8}" y="${y}" width="${rand()*18}" height="${rand()*1.4}" opacity="${rand()*.65}" fill="#fff3ce"/>`;
  }
  document.querySelector('#art').innerHTML = `<svg viewBox="0 0 180 180"><defs>
    <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#393088"/><stop offset=".27" stop-color="#8968d7"/><stop offset=".44" stop-color="#f19ac2"/><stop offset=".6" stop-color="#ffcf93"/></linearGradient>
    <linearGradient id="lake" x2="0" y2="1"><stop stop-color="#f4a0c1"/><stop offset="1" stop-color="#543596"/></linearGradient>
    <radialGradient id="sun"><stop stop-color="#ffef99"/><stop offset="1" stop-color="#ff9da2" stop-opacity="0"/></radialGradient>
    </defs><rect fill="url(#sky)" width="180" height="180"/>${stars}
    <path stroke="#ffebff" stroke-width="1.6" d="M123 21l-17 10M39 33v8m-4-4h8"/>
    <circle cx="90" cy="78" r="59" fill="url(#sun)"/><circle cx="90" cy="78" r="15" fill="#fff1ca"/>
    ${ranges}${reflections}</svg>`;
})();
