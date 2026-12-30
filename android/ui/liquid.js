'use strict';
// Physical Apple iOS 26 Liquid Glass engine:
// 1) Daylight studio prism substrate drifting softly behind floating controls
// 2) Real Snell's-law rounded-rect SDF displacement filters (<feImage blob:> + <feDisplacementMap>)
//    so Chromium / Android WebView 159 visibly bends pixels at the curved glass bezel
// 3) Spring-sliding crystal droplet pill lenses for dock, #stems & #libTabs (survives innerHTML resets)
// 4) Sensor-driven pure white Fresnel rim grazing angle from Main.java gravity/accelerometer
(() => {
  // 1. Mount soft daylight studio substrate once
  if (!document.getElementById('liquidAura')) {
    const aura = document.createElement('div');
    aura.id = 'liquidAura';
    aura.setAttribute('aria-hidden', 'true');
    aura.innerHTML = '<i class="orb-1"></i><i class="orb-2"></i><i class="orb-3"></i><i class="orb-4"></i>';
    document.body.prepend(aura);
  }

  // 2. Real Snell's-law SDF displacement map SVG filter bank (uses blob: URL to satisfy CSP img-src 'self' blob:)
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let svgDefs = document.getElementById('lgSvgDefs');
  if (!svgDefs) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;overflow:hidden';
    svg.setAttribute('aria-hidden', 'true');
    svgDefs = document.createElementNS(SVG_NS, 'defs');
    svgDefs.id = 'lgSvgDefs';
    svg.append(svgDefs);
    document.body.append(svg);
  }

  const blobUrls = new Map();
  // Convex squircle glass surface height profile h(t) = (1 - (1 - t)^4)^(1/4) for t in [0..1]
  // Numerically differentiate inside the bezel zone to get Snell refraction offset (dx, dy)
  function buildDisplacementBlob(w, h, radius, bezel, cb) {
    const iw = Math.max(24, Math.round(w));
    const ih = Math.max(24, Math.round(h));
    const r = Math.min(radius, iw / 2, ih / 2);
    const b = Math.min(bezel, r, Math.min(iw, ih) / 2);
    const canvas = document.createElement('canvas');
    canvas.width = iw;
    canvas.height = ih;
    const g = canvas.getContext('2d');
    const img = g.createImageData(iw, ih);
    const data = img.data;
    const hx = iw / 2 - r;
    const hy = ih / 2 - r;

    for (let y = 0; y < ih; y++) {
      const py = y + 0.5 - ih / 2;
      const ay = Math.abs(py) - hy;
      for (let x = 0; x < iw; x++) {
        const px = x + 0.5 - iw / 2;
        const ax = Math.abs(px) - hx;
        const qx = ax > 0 ? ax : 0;
        const qy = ay > 0 ? ay : 0;
        const outLen = Math.hypot(qx, qy);
        const insideMax = Math.min(Math.max(ax, ay), 0);
        // Signed distance to rounded rect boundary (negative inside)
        const sdf = outLen + insideMax - r;
        const depth = -sdf; // distance inward from edge

        let offX = 0, offY = 0;
        if (depth >= 0 && depth < b) {
          // Normalized position across curved glass lip [0 at edge .. 1 at flat interior]
          const t = depth / b;
          const u = 1 - t;
          // Derivative of convex squircle dome -> steep bending at outer lip, zero at interior
          const mag = Math.pow(u, 3) / Math.max(0.08, Math.pow(1 - Math.pow(u, 4), 0.75));
          const clamped = Math.min(1, mag * 0.42);
          // Outward unit normal of rounded rectangle SDF
          let nx = 0, ny = 0;
          if (outLen > 1e-4) {
            nx = (qx / outLen) * (px < 0 ? -1 : 1);
            ny = (qy / outLen) * (py < 0 ? -1 : 1);
          } else if (ax > ay) {
            nx = px < 0 ? -1 : 1;
          } else {
            ny = py < 0 ? -1 : 1;
          }
          // Snell bend samples slightly further inward near the curved edge (convex magnification)
          offX = -nx * clamped;
          offY = -ny * clamped;
        }
        const i = (y * iw + x) * 4;
        data[i] = Math.round(128 + offX * 127);
        data[i + 1] = Math.round(128 + offY * 127);
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    canvas.toBlob(blob => {
      if (blob) cb(URL.createObjectURL(blob));
    }, 'image/png');
  }

  function registerRefractFilter(id, cssVar, selector, bezel, scale, blurPx, satPct) {
    let filter = document.getElementById(id);
    if (!filter) {
      filter = document.createElementNS(SVG_NS, 'filter');
      filter.id = id;
      filter.setAttribute('x', '0%');
      filter.setAttribute('y', '0%');
      filter.setAttribute('width', '100%');
      filter.setAttribute('height', '100%');
      filter.setAttribute('filterUnits', 'objectBoundingBox');
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      filter.innerHTML =
        `<feImage x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="dispMap"/>` +
        `<feDisplacementMap in="SourceGraphic" in2="dispMap" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="bent"/>`;
      svgDefs.append(filter);
    }
    const feImg = filter.querySelector('feImage');
    let lastKey = '';
    const update = () => {
      const el = document.querySelector(selector);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) return;
      const rad = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 999, Math.min(r.width, r.height) / 2);
      // Generate map at half resolution for fast crisp filtering & tiny memory footprint
      const mw = Math.round(r.width);
      const mh = Math.round(r.height);
      const key = `${mw}x${mh}r${Math.round(rad)}`;
      if (key === lastKey) return;
      lastKey = key;
      buildDisplacementBlob(mw, mh, rad, bezel, url => {
        const prev = blobUrls.get(id);
        if (prev) URL.revokeObjectURL(prev);
        blobUrls.set(id, url);
        feImg.setAttribute('href', url);
        document.documentElement.style.setProperty(
          cssVar,
          `url(#${id}) blur(${blurPx}px) saturate(${satPct}%)`
        );
      });
    };
    return update;
  }

  const refractUpdaters = [
    registerRefractFilter('lgNavRefract', '--lg-filter-nav', 'nav', 22, 28, 3.5, 180),
    registerRefractFilter('lgSegRefract', '--lg-filter-seg', '#stems', 15, 18, 3.5, 170),
    registerRefractFilter('lgPillRefract', '--lg-filter-pill', '#lyric', 14, 16, 4, 170),
  ];

  // Disable SVG URL backdrop filter only if browser truly lacks it
  const supportsSvgBackdrop = CSS.supports('backdrop-filter', 'url(#lgNavRefract) blur(4px)');
  const refreshRefract = () => {
    if (!supportsSvgBackdrop) return;
    requestAnimationFrame(() => refractUpdaters.forEach(fn => fn()));
  };
  window.addEventListener('resize', () => setTimeout(refreshRefract, 60), { passive: true });
  setTimeout(refreshRefract, 120);
  setTimeout(refreshRefract, 500);

  // 3. Spring-sliding crystal droplet pill lenses (self-healing when innerHTML changes!)
  function attachLens(container, lensClass, verticalAware = false) {
    if (!container) return () => {};
    const ensureGlass = () => {
      if (container !== document.querySelector('nav')) return;
      if (!container.querySelector('.lg-nav-glass')) {
        const g = document.createElement('span');
        g.className = 'lg-nav-glass';
        g.setAttribute('aria-hidden', 'true');
        container.prepend(g);
      }
    };
    const ensureLens = () => {
      ensureGlass();
      let lens = container.querySelector('.' + lensClass);
      if (!lens) {
        lens = document.createElement('span');
        lens.className = lensClass;
        lens.setAttribute('aria-hidden', 'true');
        const g = container.querySelector('.lg-nav-glass');
        if (g) g.after(lens); else container.prepend(lens);
      }
      return lens;
    };
    const obs = new MutationObserver(muts => {
      if (container.classList.contains('is-dragging')) return;
      if (muts.every(m => m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(n => n.classList?.contains?.(lensClass) || n.classList?.contains?.('lg-nav-glass')))) return;
      requestAnimationFrame(place);
    });
    const observe = () => obs.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    const place = () => {
      if (container.classList.contains('is-dragging')) return;
      const lens = ensureLens();
      const active = container.querySelector('button.active');
      if (!active || (!container.offsetParent && container.getBoundingClientRect().width === 0)) {
        lens.style.opacity = '0';
        return;
      }
      lens.style.opacity = '1';
      if (verticalAware && document.body.classList.contains('wide')) {
        lens.style.width = 'auto';
        lens.style.height = active.offsetHeight + 'px';
        lens.style.top = '0px';
        lens.style.bottom = 'auto';
        lens.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
      } else {
        lens.style.top = '';
        lens.style.bottom = '';
        lens.style.height = '';
        lens.style.width = active.offsetWidth + 'px';
        lens.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
      }
    };
    observe();
    container.addEventListener('click', () => requestAnimationFrame(place), true);
    window.addEventListener('resize', () => requestAnimationFrame(place), { passive: true });
    requestAnimationFrame(place);
    setTimeout(place, 120);
    setTimeout(place, 420);
    return place;
  }

  const navEl = document.querySelector('nav');
  const syncNavLens = attachLens(navEl, 'lg-nav-lens', true);
  const syncStemLens = attachLens(document.getElementById('stems'), 'lg-seg-lens', false);
  let syncLibLens = null;

  // 3b. Apple iOS 26 press-and-drag scrubbing on floating dock capsule (horizontal & landscape vertical)
  if (navEl) {
    let dragging = false, moved = false, startCoord = 0, grabOffset = 0, pointerId = null;
    let hoverIdx = -1, suppressClickUntil = 0, buttons = [], lens = null;

    const isVertical = () => document.body.classList.contains('wide');
    const rubber = (val, min, max) => {
      if (val < min) return min - Math.tanh((min - val) / 42) * 8;
      if (val > max) return max + Math.tanh((val - max) / 42) * 8;
      return val;
    };
    const clearHover = () => {
      buttons.forEach(b => b.classList.remove('is-hover'));
      hoverIdx = -1;
    };
    const updateDrag = (clientX, clientY) => {
      if (!buttons.length || !lens) return;
      const vert = isVertical();
      const navRect = navEl.getBoundingClientRect();
      const first = buttons[0], last = buttons[buttons.length - 1];
      const size = vert ? first.offsetHeight : first.offsetWidth;
      const minPos = vert ? first.offsetTop : first.offsetLeft;
      const maxPos = vert ? last.offsetTop : last.offsetLeft;
      const raw = (vert ? clientY - navRect.top : clientX - navRect.left) - grabOffset;
      const pos = rubber(raw, minPos, maxPos);

      // Keep crystal droplet glued 1:1 under finger with subtle elastic magnification
      lens.style.opacity = '1';
      if (vert) {
        lens.style.width = 'auto';
        lens.style.height = size + 'px';
        lens.style.top = '0px';
        lens.style.bottom = 'auto';
        lens.style.transform = `translate3d(0, ${pos.toFixed(1)}px, 0) scale(1.04, 1.05)`;
      } else {
        lens.style.top = '';
        lens.style.bottom = '';
        lens.style.height = '';
        lens.style.width = size + 'px';
        lens.style.transform = `translate3d(${pos.toFixed(1)}px, 0, 0) scale(1.04, 1.05)`;
      }

      // Highlight nearest tab slot and pulse subtle haptic tick on boundary crossing
      const center = pos + size / 2;
      let best = 0, bestDist = Infinity;
      buttons.forEach((b, i) => {
        const bc = vert ? b.offsetTop + b.offsetHeight / 2 : b.offsetLeft + b.offsetWidth / 2;
        const d = Math.abs(bc - center);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      if (best !== hoverIdx) {
        buttons.forEach((b, i) => b.classList.toggle('is-hover', i === best));
        hoverIdx = best;
        try { navigator.vibrate?.(6); } catch {}
      }
    };

    navEl.addEventListener('pointerdown', e => {
      if (e.button && e.button !== 0) return;
      buttons = Array.from(navEl.querySelectorAll('button'));
      lens = navEl.querySelector('.lg-nav-lens');
      if (!buttons.length || !lens) return;
      const vert = isVertical();
      const navRect = navEl.getBoundingClientRect();
      const activeIdx = Math.max(0, buttons.findIndex(b => b.classList.contains('active')));
      const activeBtn = buttons[activeIdx];
      const pointerPos = vert ? e.clientY - navRect.top : e.clientX - navRect.left;
      const lensStart = vert ? activeBtn.offsetTop : activeBtn.offsetLeft;
      const btnSize = vert ? activeBtn.offsetHeight : activeBtn.offsetWidth;

      dragging = true;
      moved = false;
      pointerId = e.pointerId;
      startCoord = vert ? e.clientY : e.clientX;
      // Grab inside active droplet smoothly, or center lens directly under finger on another tab
      grabOffset = (pointerPos >= lensStart && pointerPos <= lensStart + btnSize)
        ? (pointerPos - lensStart)
        : btnSize / 2;
      hoverIdx = activeIdx;
    });

    navEl.addEventListener('pointermove', e => {
      if (!dragging || e.pointerId !== pointerId) return;
      const cur = isVertical() ? e.clientY : e.clientX;
      if (!moved) {
        if (Math.abs(cur - startCoord) < 6) return;
        moved = true;
        // Capture only once a drag starts so normal taps still hit <button onclick>
        try { navEl.setPointerCapture(pointerId); } catch {}
        navEl.classList.add('is-dragging');
        document.body.classList.add('is-dragging-nav');
        hoverIdx = -1;
      }
      updateDrag(e.clientX, e.clientY);
    });

    const finishDrag = (e, cancelled) => {
      if (!dragging || (e && e.pointerId !== pointerId)) return;
      const target = (!cancelled && hoverIdx >= 0) ? hoverIdx : -1;
      const wasMoved = moved;
      dragging = false;
      moved = false;
      try { if (pointerId != null) navEl.releasePointerCapture(pointerId); } catch {}
      pointerId = null;
      navEl.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging-nav');
      clearHover();
      if (wasMoved && target >= 0 && typeof window.go === 'function') {
        suppressClickUntil = performance.now() + 360;
        window.go(target);
      } else {
        requestAnimationFrame(syncNavLens);
      }
    };

    navEl.addEventListener('pointerup', e => finishDrag(e, false));
    navEl.addEventListener('pointercancel', e => finishDrag(e, true));
    navEl.addEventListener('click', e => {
      if (performance.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  const libEl = document.getElementById('library');
  if (libEl) {
    const libObs = new MutationObserver(() => {
      const tabs = document.getElementById('libTabs');
      if (tabs && !tabs.dataset.lgBound) {
        tabs.dataset.lgBound = '1';
        syncLibLens = attachLens(tabs, 'lg-seg-lens', false);
      } else if (syncLibLens) {
        requestAnimationFrame(syncLibLens);
      }
    });
    libObs.observe(libEl, { childList: true, subtree: true });
  }

  const origGo = window.go;
  if (typeof origGo === 'function') {
    window.go = function () {
      const res = origGo.apply(this, arguments);
      requestAnimationFrame(() => {
        syncNavLens();
        syncStemLens();
        if (syncLibLens) syncLibLens();
        refreshRefract();
      });
      return res;
    };
  }

  // Also refresh displacement map on lyric text resize (skip during live mic/playback to avoid churn)
  const lyricEl = document.getElementById('lyric');
  if (lyricEl && window.ResizeObserver) {
    let lyricTimer = 0;
    new ResizeObserver(() => {
      if (document.body.classList.contains('is-live')) return;
      if (typeof run !== 'undefined' && run) return;
      clearTimeout(lyricTimer);
      lyricTimer = setTimeout(refreshRefract, 120);
    }).observe(lyricEl);
  }

  // 4. Hardware gravity/accelerometer Fresnel rim highlight angle (from Main.java)
  let smoothX = 0, smoothY = 0;
  window.liquidTilt = (gx, gy) => {
    if (document.body.classList.contains('is-live') || document.body.classList.contains('is-dragging-nav')) return;
    const cx = Math.max(-1, Math.min(1, Number(gx) || 0));
    const cy = Math.max(-1, Math.min(1, Number(gy) || 0));
    smoothX += (cx - smoothX) * 0.25;
    smoothY += (cy - smoothY) * 0.25;
    const angle = 135 + smoothX * 52 + smoothY * 22;
    const root = document.documentElement.style;
    root.setProperty('--light-angle', angle.toFixed(1) + 'deg');
    root.setProperty('--tilt-x', (smoothX * 12).toFixed(1) + 'px');
    root.setProperty('--tilt-y', (smoothY * 8).toFixed(1) + 'px');
    root.setProperty('--spec-x', (28 + smoothX * 22).toFixed(1) + '%');
    root.setProperty('--spec-y', (12 + smoothY * 16).toFixed(1) + '%');
  };

  // 5. Subtle fingertip caustic flash (skip inside nav dock so sliding droplet stays flicker-free)
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.addEventListener('pointerdown', e => {
      const btn = e.target.closest?.('button');
      if (!btn || btn.disabled || btn.closest('nav')) return;
      const r = btn.getBoundingClientRect();
      if (r.width < 28 || r.height < 28) return;
      const rip = document.createElement('span');
      rip.className = 'lg-ripple';
      rip.style.left = (e.clientX - r.left) + 'px';
      rip.style.top = (e.clientY - r.top) + 'px';
      btn.append(rip);
      rip.addEventListener('animationend', () => rip.remove(), { once: true });
    }, { passive: true });
  }
})();
