/* ═══════════════════════════════════════════
   Biopet — Animated Demo
   GSAP + ScrollTrigger + Lenis + FluidReveal
   ═══════════════════════════════════════════ */

document.documentElement.classList.add('js');

gsap.registerPlugin(ScrollTrigger);

const isTouch = !window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ───────── Smooth scroll (Lenis) ───────── */
const lenis = new Lenis({ duration: 1.15, smoothWheel: true });
lenis.on('scroll', ScrollTrigger.update);
gsap.ticker.add((time) => lenis.raf(time * 1000));
gsap.ticker.lagSmoothing(0);

/* Anchor links → smooth scroll ('#' alone would crash querySelector) */
document.querySelectorAll('a[href^="#"]').forEach((a) => {
  a.addEventListener('click', (e) => {
    const href = a.getAttribute('href');
    if (href === '#') { e.preventDefault(); return; }
    let target = null;
    try { target = document.querySelector(href); } catch (err) { /* malformed hash */ }
    if (!target) return;
    e.preventDefault();
    lenis.scrollTo(target, { offset: 0, duration: 1.4 });
  });
});

/* ───────── Split words utility ───────── */
function splitWords(el) {
  const words = el.textContent.trim().split(/\s+/);
  el.innerHTML = words
    .map((w) => `<span class="w" style="display:inline-block">${w}</span>`)
    .join(' ');
  return el.querySelectorAll('.w');
}

const heroTitleWords = splitWords(document.querySelector('.hero__title'));
const heroSubWords = splitWords(document.querySelector('.hero__sub'));
const statementWords = splitWords(document.getElementById('statementText'));
const footerWords = splitWords(document.querySelector('.footer__cta h2'));

/* ───────── Loader → hero intro ───────── */
const introTl = gsap.timeline();
introTl
  .to('.loader__logo span', {
    y: 0, opacity: 1, duration: 0.7, stagger: 0.06, ease: 'back.out(1.8)',
  })
  .to('.loader__paw', { opacity: 1, duration: 0.3, ease: 'power2.out' }, '-=0.25')
  .to('#loader', {
    yPercent: -100, duration: 0.9, ease: 'power4.inOut', delay: 0.35,
  })
  .set('#loader', { display: 'none' })
  .from(heroTitleWords, {
    y: 90, opacity: 0, duration: 0.9, stagger: 0.08, ease: 'power4.out',
  }, '-=0.55')
  .from(heroSubWords, {
    y: 30, opacity: 0, duration: 0.6, stagger: 0.03, ease: 'power3.out',
  }, '-=0.5')
  .from('.hero__corner', {
    y: -14, opacity: 0, duration: 0.6, stagger: 0.1, ease: 'power3.out',
  }, '-=0.4');

/* ───────── Custom cursor ───────── */
if (isTouch) {
  document.getElementById('cursor').remove();
  document.getElementById('cursorRing').remove();
} else {
  const cursor = document.getElementById('cursor');
  const ring = document.getElementById('cursorRing');
  const pos = { x: innerWidth / 2, y: innerHeight / 2 };
  const ringPos = { x: pos.x, y: pos.y };

  window.addEventListener('pointermove', () => {
    cursor.classList.add('is-live');
    ring.classList.add('is-live');
  }, { once: true });

  window.addEventListener('pointermove', (e) => {
    pos.x = e.clientX;
    pos.y = e.clientY;
    cursor.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%,-50%)`;
  });

  gsap.ticker.add(() => {
    ringPos.x += (pos.x - ringPos.x) * 0.16;
    ringPos.y += (pos.y - ringPos.y) * 0.16;
    ring.style.transform = `translate(${ringPos.x}px, ${ringPos.y}px) translate(-50%,-50%)`;
  });

  document.querySelectorAll('[data-hover]').forEach((el) => {
    el.addEventListener('pointerenter', () => ring.classList.add('is-hover'));
    el.addEventListener('pointerleave', () => ring.classList.remove('is-hover'));
  });
}

/* ───────── Nav + scroll progress ───────── */
const nav = document.getElementById('nav');
const progressBar = document.getElementById('scrollProgress');
ScrollTrigger.create({
  start: 0,
  end: 'max',
  onUpdate: (self) => {
    progressBar.style.width = (self.progress * 100).toFixed(2) + '%';
    nav.classList.toggle('is-scrolled', self.scroll() > 50);
  },
});

/* ───────── Nav switches to a dark skin over dark sections ───────── */
document.querySelectorAll('.product, .footer').forEach((section) => {
  ScrollTrigger.create({
    trigger: section,
    start: 'top 70px',
    end: 'bottom 70px',
    onEnter: () => nav.classList.add('is-dark'),
    onEnterBack: () => nav.classList.add('is-dark'),
    onLeave: () => nav.classList.remove('is-dark'),
    onLeaveBack: () => nav.classList.remove('is-dark'),
  });
});

/* ───────── HERO: fluid-simulation reveal (noth.in style) ─────────
   Pointer movement injects dye into a GPU fluid; the dye organically
   melts the logo away and the video shows through. Where WebGL2 is
   unavailable (or textures are tainted under file://), fall back to
   a soft 2D brush that behaves similarly. */
const heroMedia = document.getElementById('heroMedia');
const heroCanvas = document.getElementById('heroCanvas');
const heroVideo = document.getElementById('heroVideo');

const logoImg = new Image();
logoImg.src = 'assets/logo-hero.png';

let reveal = null;

/* Soft-brush 2D fallback: feathered stamps + gradual healing.
   Always builds on a FRESH canvas — the original may already be
   claimed by a (failed) WebGL2 context, which locks out '2d'. */
function initSoftBrushFallback() {
  const oldCanvas = heroMedia.querySelector('canvas');
  const canvas2d = oldCanvas.cloneNode();
  oldCanvas.replaceWith(canvas2d);
  const hctx = canvas2d.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let heroW = 0, heroH = 0, last = null;
  let fbPaused = false;

  /* Matches the WebGL shader: lift both layers by the same fraction of the
     viewport height, each covered with its own aspect → locked & responsive. */
  const OFFSET = 0.115;
  const scratch = document.createElement('canvas'); // logo with reveal holes
  const sctx = scratch.getContext('2d');
  const mask = document.createElement('canvas');    // opaque = revealed
  const mctx = mask.getContext('2d');

  function coverRect(iw, ih) {
    const s = Math.max(heroW / iw, heroH / ih);
    const w = iw * s, h = ih * s;
    return { x: (heroW - w) / 2, y: (heroH - h) / 2 - heroH * OFFSET, w, h };
  }
  function size() {
    heroW = heroMedia.clientWidth;
    heroH = heroMedia.clientHeight;
    [canvas2d, scratch, mask].forEach((c) => { c.width = heroW * dpr; c.height = heroH * dpr; });
    [hctx, sctx, mctx].forEach((c) => c.setTransform(dpr, 0, 0, dpr, 0, 0));
  }
  if (logoImg.complete && logoImg.naturalWidth) size();
  else logoImg.addEventListener('load', size);
  window.addEventListener('resize', size);

  function stampMask(x, y, r) {
    const g = mctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    mctx.globalCompositeOperation = 'source-over';
    mctx.fillStyle = g;
    mctx.beginPath();
    mctx.arc(x, y, r, 0, Math.PI * 2);
    mctx.fill();
  }
  function brushTo(x, y) {
    if (!last) { last = { x, y }; return; }
    const dx = x - last.x, dy = y - last.y;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.floor(dist / 10));
    for (let i = 1; i <= steps; i++) {
      stampMask(last.x + (dx * i) / steps, last.y + (dy * i) / steps, 70 + Math.min(dist, 90));
    }
    last = { x, y };
  }
  gsap.ticker.add(() => {
    if (!heroW || fbPaused || !logoImg.complete || !logoImg.naturalWidth) return;
    /* heal the reveal a little every frame */
    mctx.globalCompositeOperation = 'destination-out';
    mctx.fillStyle = 'rgba(0,0,0,0.03)';
    mctx.fillRect(0, 0, heroW, heroH);
    mctx.globalCompositeOperation = 'source-over';

    /* scratch = logo with holes punched where revealed */
    const lr = coverRect(logoImg.naturalWidth, logoImg.naturalHeight);
    sctx.globalCompositeOperation = 'source-over';
    sctx.clearRect(0, 0, heroW, heroH);
    sctx.drawImage(logoImg, lr.x, lr.y, lr.w, lr.h);
    sctx.globalCompositeOperation = 'destination-out';
    sctx.drawImage(mask, 0, 0, heroW, heroH);

    /* composite: video base (same cover+lift) + logo-with-holes on top */
    const vr = coverRect(heroVideo.videoWidth || 1280, heroVideo.videoHeight || 720);
    hctx.globalCompositeOperation = 'source-over';
    hctx.clearRect(0, 0, heroW, heroH);
    try { hctx.drawImage(heroVideo, vr.x, vr.y, vr.w, vr.h); } catch (e) {}
    hctx.drawImage(scratch, 0, 0, heroW, heroH);
  });
  heroMedia.addEventListener('pointermove', (e) => {
    if (fbPaused) return;
    const rect = heroMedia.getBoundingClientRect();
    brushTo(e.clientX - rect.left, e.clientY - rect.top);
  });
  heroMedia.addEventListener('pointerleave', () => { last = null; });

  reveal = {
    splat(x01, y01) { if (!fbPaused) brushTo(x01 * heroW, y01 * heroH); },
    setPaused(v) { fbPaused = v; if (v) last = null; },
  };
}

try {
  reveal = window.createFluidReveal({
    canvas: heroCanvas,
    container: heroMedia,
    image: logoImg,
    video: heroVideo,
    onFail: initSoftBrushFallback,
  });
} catch (e) {
  reveal = null;
}
if (!reveal) initSoftBrushFallback();

/* Touch devices: the reveal wanders by itself */
let roamOn = true;
if (isTouch) {
  const roamPt = { x: 0.5, y: 0.45 };
  const roam = () => {
    if (!roamOn) return;
    gsap.to(roamPt, {
      x: gsap.utils.random(0.15, 0.85),
      y: gsap.utils.random(0.15, 0.7),
      duration: gsap.utils.random(1.4, 2.4),
      ease: 'sine.inOut',
      onUpdate: () => reveal.splat(roamPt.x, roamPt.y),
      onComplete: roam,
    });
  };
  window.__resumeRoam = () => { if (!roamOn) return; roam(); };
  roam();
}

/* Pause hero video + reveal + roaming when off screen */
new IntersectionObserver((entries) => {
  entries.forEach((en) => {
    if (en.isIntersecting) {
      heroVideo.play().catch(() => {});
      reveal.setPaused && reveal.setPaused(false);
      if (isTouch && !roamOn) { roamOn = true; window.__resumeRoam(); }
    } else {
      heroVideo.pause();
      reveal.setPaused && reveal.setPaused(true);
      roamOn = false;
    }
  });
}, { threshold: 0.05 }).observe(heroMedia);

/* ───────── STATEMENT: words light up while scrolling ───────── */
gsap.to(statementWords, {
  opacity: 1,
  stagger: 0.06,
  ease: 'none',
  scrollTrigger: {
    trigger: '.statement',
    start: 'top 72%',
    end: 'bottom 60%',
    scrub: 0.6,
  },
});

/* Stats count up once they enter the viewport */
document.querySelectorAll('.stat__num').forEach((el) => {
  const end = parseFloat(el.dataset.count);
  const state = { v: 0 };
  gsap.to(state, {
    v: end,
    duration: 1.8,
    ease: 'power3.out',
    scrollTrigger: { trigger: el, start: 'top 88%' },
    onUpdate: () => { el.textContent = Math.round(state.v).toLocaleString('he-IL'); },
  });
});

/* ───────── PRODUCT: scroll scrubs the video (scroll only) ───────── */
const scrubVideo = document.getElementById('scrubVideo');
const scrubWrap = document.getElementById('scrubWrap');
const scrubFill = document.getElementById('scrubFill');
const steps = document.querySelectorAll('.product__step');
const stepsNav = document.querySelectorAll('.product__steps-nav span');

const scrub = { current: 0, target: 0, duration: 0 };

function adoptDuration() {
  if (scrubVideo.duration && !scrub.duration) scrub.duration = scrubVideo.duration;
}
scrubVideo.addEventListener('loadedmetadata', adoptDuration);
scrubVideo.addEventListener('durationchange', adoptDuration);
adoptDuration();

/* Preload the whole clip as a blob: blob URLs are always fully seekable,
   even on servers without HTTP Range support, and scrubbing never hits
   the network. Falls back to the plain src (e.g. when opened via file://). */
let scrubSrcReady = null;
function startScrubFetch() {
  fetch(scrubVideo.getAttribute('src'))
    .then((r) => (r.ok ? r.blob() : Promise.reject()))
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      scrub.duration = 0;
      scrubVideo.src = url;
      scrubSrcReady = url;
    })
    .catch(() => (scrubSrcReady = scrubVideo.getAttribute('src')));
}
/* wait for the hero video to win the bandwidth race first */
if (document.readyState === 'complete') startScrubFetch();
else window.addEventListener('load', startScrubFetch, { once: true });

/* Scroll drives the video while the section is pinned */
ScrollTrigger.create({
  trigger: '.product',
  start: 'top top',
  end: 'bottom bottom',
  onUpdate: (self) => {
    /* everything settles by 85% so the last stage gets a quiet
       "read me" hold before the section unpins */
    const p = Math.min(self.progress / 0.85, 1);
    scrub.target = p * (scrub.duration || 0);

    /* Swap the text stages */
    const stage = p < 0.34 ? 0 : p < 0.67 ? 1 : 2;
    steps.forEach((s, i) => s.classList.toggle('is-active', i === stage));
    stepsNav.forEach((s, i) => s.classList.toggle('is-on', i === stage));

    /* Floating badges drift gently in opposite directions */
    gsap.set('#badgeA', { y: p * -18, rotation: p * -3 });
    gsap.set('#badgeB', { y: p * 22, rotation: p * 3 });
  },
});

/* Chase the target time, but never stack seeks: waiting for the previous
   seek to finish before issuing the next one is what keeps it lag free. */
const FRAME = 1 / 24;
gsap.ticker.add(() => {
  if (!scrub.duration) return;
  scrub.current += (scrub.target - scrub.current) * 0.16;
  if (!scrubVideo.seeking) {
    const quantized = Math.round(scrub.current / FRAME) * FRAME;
    if (Math.abs(quantized - scrubVideo.currentTime) > FRAME * 0.5) {
      scrubVideo.currentTime = Math.min(quantized, Math.max(0, scrub.duration - 0.05));
    }
  }
  scrubFill.style.width = (scrub.current / scrub.duration) * 100 + '%';
});

/* ───────── LIGHTBOX: click the product, drag to spin it ───────── */
const lightbox = document.getElementById('lightbox');
const lbVideo = document.getElementById('lightboxVideo');
const lbCard = document.querySelector('.lightbox__card');
const lb = { current: 0, target: 0, duration: 0, open: false, dragging: false, lastX: 0 };

function openLightbox() {
  if (!lbVideo.getAttribute('src')) {
    lbVideo.src = scrubSrcReady || scrubVideo.currentSrc || scrubVideo.getAttribute('src');
  }
  const sync = () => {
    lb.duration = lbVideo.duration || 0;
    lb.current = lb.target = Math.min(scrub.current, lb.duration || scrub.current);
    if (lb.duration) lbVideo.currentTime = lb.current;
  };
  if (lbVideo.readyState >= 1) sync();
  else lbVideo.addEventListener('loadedmetadata', sync, { once: true });

  lb.open = true;
  lightbox.classList.add('is-open');
  lightbox.setAttribute('aria-hidden', 'false');
  lenis.stop();
  document.getElementById('lightboxClose').focus({ preventScroll: true });
}

function closeLightbox() {
  lb.open = false;
  lb.dragging = false;
  lightbox.classList.remove('is-open');
  lightbox.setAttribute('aria-hidden', 'true');
  lenis.start();
  scrubWrap.focus && scrubWrap.focus({ preventScroll: true });
}

scrubWrap.addEventListener('click', openLightbox);
document.getElementById('zoomChip').addEventListener('click', openLightbox);
document.getElementById('lightboxClose').addEventListener('click', closeLightbox);
document.getElementById('lightboxBackdrop').addEventListener('click', closeLightbox);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && lb.open) closeLightbox(); });

/* Drag horizontally to spin: pixels → seconds, with the same smooth chase */
lbCard.addEventListener('pointerdown', (e) => {
  lb.dragging = true;
  lb.lastX = e.clientX;
  lbCard.setPointerCapture(e.pointerId);
  lbCard.classList.add('is-grabbing');
});
lbCard.addEventListener('pointermove', (e) => {
  if (!lb.dragging || !lb.duration) return;
  const dx = e.clientX - lb.lastX;
  lb.lastX = e.clientX;
  const rect = lbCard.getBoundingClientRect();
  lb.target = gsap.utils.clamp(0, lb.duration, lb.target + (dx / rect.width) * lb.duration * 1.4);
});
['pointerup', 'pointercancel'].forEach((ev) =>
  lbCard.addEventListener(ev, () => {
    lb.dragging = false;
    lbCard.classList.remove('is-grabbing');
  })
);

gsap.ticker.add(() => {
  if (!lb.open || !lb.duration) return;
  lb.current += (lb.target - lb.current) * 0.16;
  if (!lbVideo.seeking) {
    const quantized = Math.round(lb.current / FRAME) * FRAME;
    if (Math.abs(quantized - lbVideo.currentTime) > FRAME * 0.5) {
      lbVideo.currentTime = Math.min(quantized, Math.max(0, lb.duration - 0.05));
    }
  }
});

/* ───────── Generic reveal on scroll ───────── */
document.querySelectorAll('.reveal').forEach((el, i) => {
  gsap.to(el, {
    opacity: 1,
    y: 0,
    duration: 0.9,
    ease: 'power3.out',
    delay: (i % 3) * 0.08,
    scrollTrigger: { trigger: el, start: 'top 88%' },
  });
});

/* ───────── Footer headline reveal ───────── */
gsap.from(footerWords, {
  y: 60,
  opacity: 0,
  duration: 0.8,
  stagger: 0.07,
  ease: 'power4.out',
  scrollTrigger: { trigger: '.footer__cta', start: 'top 82%' },
});

gsap.from('.footer__giant', {
  y: 120,
  opacity: 0,
  duration: 1.1,
  ease: 'power4.out',
  scrollTrigger: { trigger: '.footer__giant', start: 'top 92%' },
});

/* ───────── Recalculate trigger positions once fonts/media settle ───────── */
window.addEventListener('load', () => ScrollTrigger.refresh());
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => ScrollTrigger.refresh());
}

/* ───────── Reduced motion: show everything, skip the show ───────── */
if (reducedMotion) {
  gsap.globalTimeline.timeScale(100);
  document.querySelectorAll('.reveal').forEach((el) => {
    el.style.opacity = 1;
    el.style.transform = 'none';
  });
}
