/* ═══════════════════════════════════════════════════════════════
   FluidReveal — WebGL fluid-simulation reveal (noth.in style)
   Pointer movement injects dye into a GPU fluid sim; the dye field
   masks between a static base image and a video underneath:
     mask = smoothstep(edgeSoftness, edgeSoftness+edgeWidth, dye * revealSize)
   Based on the classic stable-fluids GPU implementation
   (Pavel Dobryakov, MIT). Falls back to null when WebGL2/float
   render targets are unavailable — caller should degrade gracefully.
   ═══════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  const BASE_VERTEX = `
    precision highp float;
    attribute vec2 aPosition;
    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform vec2 texelSize;
    void main () {
      vUv = aPosition * 0.5 + 0.5;
      vL = vUv - vec2(texelSize.x, 0.0);
      vR = vUv + vec2(texelSize.x, 0.0);
      vT = vUv + vec2(0.0, texelSize.y);
      vB = vUv - vec2(0.0, texelSize.y);
      gl_Position = vec4(aPosition, 0.0, 1.0);
    }`;

  const CLEAR_SHADER = `
    precision mediump float;
    precision mediump sampler2D;
    varying highp vec2 vUv;
    uniform sampler2D uTexture;
    uniform float value;
    void main () {
      gl_FragColor = value * texture2D(uTexture, vUv);
    }`;

  const SPLAT_SHADER = `
    precision highp float;
    precision highp sampler2D;
    varying vec2 vUv;
    uniform sampler2D uTarget;
    uniform float aspectRatio;
    uniform vec3 color;
    uniform vec2 point;
    uniform float radius;
    void main () {
      vec2 p = vUv - point.xy;
      p.x *= aspectRatio;
      vec3 splat = exp(-dot(p, p) / radius) * color;
      vec3 base = texture2D(uTarget, vUv).xyz;
      gl_FragColor = vec4(base + splat, 1.0);
    }`;

  const ADVECTION_SHADER = `
    precision highp float;
    precision highp sampler2D;
    varying vec2 vUv;
    uniform sampler2D uVelocity;
    uniform sampler2D uSource;
    uniform vec2 texelSize;
    uniform float dt;
    uniform float dissipation;
    void main () {
      vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
      vec4 result = texture2D(uSource, coord);
      float decay = 1.0 + dissipation * dt;
      gl_FragColor = result / decay;
    }`;

  const DIVERGENCE_SHADER = `
    precision mediump float;
    precision mediump sampler2D;
    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uVelocity;
    void main () {
      float L = texture2D(uVelocity, vL).x;
      float R = texture2D(uVelocity, vR).x;
      float T = texture2D(uVelocity, vT).y;
      float B = texture2D(uVelocity, vB).y;
      vec2 C = texture2D(uVelocity, vUv).xy;
      if (vL.x < 0.0) { L = -C.x; }
      if (vR.x > 1.0) { R = -C.x; }
      if (vT.y > 1.0) { T = -C.y; }
      if (vB.y < 0.0) { B = -C.y; }
      float div = 0.5 * (R - L + T - B);
      gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
    }`;

  const PRESSURE_SHADER = `
    precision mediump float;
    precision mediump sampler2D;
    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uPressure;
    uniform sampler2D uDivergence;
    void main () {
      float L = texture2D(uPressure, vL).x;
      float R = texture2D(uPressure, vR).x;
      float T = texture2D(uPressure, vT).x;
      float B = texture2D(uPressure, vB).x;
      float divergence = texture2D(uDivergence, vUv).x;
      float pressure = (L + R + B + T - divergence) * 0.25;
      gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);
    }`;

  const GRADIENT_SUBTRACT_SHADER = `
    precision mediump float;
    precision mediump sampler2D;
    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uPressure;
    uniform sampler2D uVelocity;
    void main () {
      float L = texture2D(uPressure, vL).x;
      float R = texture2D(uPressure, vR).x;
      float T = texture2D(uPressure, vT).x;
      float B = texture2D(uPressure, vB).x;
      vec2 velocity = texture2D(uVelocity, vUv).xy;
      velocity.xy -= vec2(R - L, T - B);
      gl_FragColor = vec4(velocity, 0.0, 1.0);
    }`;

  /* Composite pass — decompiled from noth.in's reveal shader */
  const DISPLAY_SHADER = `
    precision highp float;
    precision highp sampler2D;
    varying vec2 vUv;
    uniform sampler2D uBaseTexture;
    uniform sampler2D uRevealTexture;
    uniform sampler2D uDye;
    uniform float uRevealSize;
    uniform float uEdgeSoftness;
    uniform float uEdgeWidth;
    uniform float uBaseImageAspect;
    uniform float uRevealImageAspect;
    uniform float uPlaneAspect;
    uniform float uOffsetY;
    vec2 coverUv (vec2 uv, float imageAspect, float planeAspect) {
      vec2 scale = (planeAspect > imageAspect)
        ? vec2(1.0, imageAspect / planeAspect)
        : vec2(planeAspect / imageAspect, 1.0);
      return (uv - 0.5) * scale + 0.5;
    }
    void main () {
      /* Lift the artwork up in SCREEN space (constant fraction of the
         viewport height at every aspect ratio), so BOTH layers move by the
         exact same amount and stay locked to each other — fully responsive. */
      vec2 sUv = vUv - vec2(0.0, uOffsetY);
      vec2 baseUv = clamp(coverUv(sUv, uBaseImageAspect, uPlaneAspect), 0.001, 0.999);
      vec4 baseColor = texture2D(uBaseTexture, baseUv);
      vec2 revealUv = clamp(coverUv(sUv, uRevealImageAspect, uPlaneAspect), 0.001, 0.999);
      vec4 revealColor = texture2D(uRevealTexture, revealUv);
      float dye = texture2D(uDye, vUv).x;
      float raw = dye * uRevealSize;
      float mask = smoothstep(uEdgeSoftness, uEdgeSoftness + uEdgeWidth, raw);
      mask = clamp(mask, 0.0, 1.0);
      gl_FragColor = mix(baseColor, revealColor, mask);
    }`;

  /* Based on noth.in production settings (extracted from their bundle),
     with a wider splat so the reveal reads as a bold liquid wipe */
  const DEFAULTS = {
    simResolution: 256,
    dyeResolution: 512,
    velocityDissipation: 0.22,
    densityDissipation: 0.62,
    pressure: 0.8,
    pressureIterations: 20,
    splatRadius: 1.5e-3,
    splatForce: 5900,
    revealSize: 3.9,
    edgeSoftness: 0.32,
    edgeWidth: 0.03,
    dyeAmount: 0.9,
    /* shifts the artwork up so the headline never covers the mark */
    imageOffsetY: 0.115,
  };

  function compileShader (gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('FluidReveal shader error:', gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  }

  function createProgram (gl, vertexSource, fragmentSource) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('FluidReveal link error:', gl.getProgramInfoLog(program));
      return null;
    }
    const uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const name = gl.getActiveUniform(program, i).name;
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  window.createFluidReveal = function createFluidReveal (opts) {
    const { canvas, container, image, video } = opts;
    const cfg = Object.assign({}, DEFAULTS, opts.settings || {});

    let destroyed = false;
    let paused = false;
    let failed = false;
    let apiRef = null;
    function fail () {
      if (failed) return;
      failed = true;
      if (apiRef) apiRef.destroy();
      destroyed = true;
      if (typeof opts.onFail === 'function') opts.onFail();
    }

    const gl = canvas.getContext('webgl2', {
      alpha: false, depth: false, stencil: false,
      antialias: false, preserveDrawingBuffer: false,
    });
    if (!gl) return null;
    if (!gl.getExtension('EXT_color_buffer_float')) return null;
    gl.getExtension('OES_texture_float_linear');

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      fail();
    });

    /* ---- fullscreen quad ---- */
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    const quadIndex = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);

    function blit (target) {
      if (target == null) {
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else {
        gl.viewport(0, 0, target.width, target.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      }
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }

    /* ---- programs ---- */
    const programs = {
      clear: createProgram(gl, BASE_VERTEX, CLEAR_SHADER),
      splat: createProgram(gl, BASE_VERTEX, SPLAT_SHADER),
      advection: createProgram(gl, BASE_VERTEX, ADVECTION_SHADER),
      divergence: createProgram(gl, BASE_VERTEX, DIVERGENCE_SHADER),
      pressure: createProgram(gl, BASE_VERTEX, PRESSURE_SHADER),
      gradientSubtract: createProgram(gl, BASE_VERTEX, GRADIENT_SUBTRACT_SHADER),
      display: createProgram(gl, BASE_VERTEX, DISPLAY_SHADER),
    };
    for (const key in programs) if (!programs[key]) return null;

    /* ---- FBO helpers ---- */
    const liveFBOs = [];
    function createFBO (w, h, internalFormat, format, type, filter) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const handle = {
        texture, fbo, width: w, height: h,
        texelSizeX: 1 / w, texelSizeY: 1 / h,
        attach (id) {
          gl.activeTexture(gl.TEXTURE0 + id);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          return id;
        },
        dispose () {
          gl.deleteTexture(texture);
          gl.deleteFramebuffer(fbo);
        },
      };
      liveFBOs.push(handle);
      return handle;
    }

    function createDoubleFBO (w, h, internalFormat, format, type, filter) {
      let fbo1 = createFBO(w, h, internalFormat, format, type, filter);
      let fbo2 = createFBO(w, h, internalFormat, format, type, filter);
      return {
        width: w, height: h,
        texelSizeX: 1 / w, texelSizeY: 1 / h,
        get read () { return fbo1; },
        get write () { return fbo2; },
        swap () { const t = fbo1; fbo1 = fbo2; fbo2 = t; },
      };
    }

    function getResolution (base) {
      let aspect = gl.drawingBufferWidth / Math.max(1, gl.drawingBufferHeight);
      if (aspect < 1) aspect = 1 / aspect;
      const min = Math.round(base);
      const max = Math.round(base * aspect);
      return gl.drawingBufferWidth > gl.drawingBufferHeight
        ? { width: max, height: min }
        : { width: min, height: max };
    }

    let velocity, dye, divergence, pressure;
    function initFramebuffers () {
      /* free the previous generation before allocating a new one */
      while (liveFBOs.length) liveFBOs.pop().dispose();
      const simRes = getResolution(cfg.simResolution);
      const dyeRes = getResolution(cfg.dyeResolution);
      velocity = createDoubleFBO(simRes.width, simRes.height, gl.RG16F, gl.RG, gl.HALF_FLOAT, gl.LINEAR);
      dye = createDoubleFBO(dyeRes.width, dyeRes.height, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.LINEAR);
      divergence = createFBO(simRes.width, simRes.height, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
      pressure = createDoubleFBO(simRes.width, simRes.height, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
    }

    /* ---- media textures ---- */
    function createMediaTexture () {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([246, 247, 249, 255]));
      return texture;
    }

    const baseTexture = createMediaTexture();
    const revealTexture = createMediaTexture();
    let baseAspect = 1.5;
    let revealAspect = 16 / 9;
    let baseReady = false;

    function uploadImage () {
      try {
        gl.bindTexture(gl.TEXTURE_2D, baseTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        baseAspect = image.naturalWidth / image.naturalHeight;
        baseReady = true;
      } catch (e) {
        console.warn('FluidReveal: image upload failed', e);
        fail();
      }
    }
    if (image.complete && image.naturalWidth) uploadImage();
    else image.addEventListener('load', uploadImage);
    image.addEventListener('error', fail);
    /* tainted texture detected synchronously (e.g. file://): bail out now
       so the caller can fall back before ever showing this canvas */
    if (failed) return null;

    function uploadVideo () {
      if (video.readyState < 2) return;
      try {
        gl.bindTexture(gl.TEXTURE_2D, revealTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        revealAspect = video.videoWidth / video.videoHeight;
      } catch (e) {
        console.warn('FluidReveal: video upload failed', e);
        fail();
      }
    }

    /* ---- sizing ---- */
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    function resize () {
      const w = Math.max(2, Math.round(container.clientWidth * dpr));
      const h = Math.max(2, Math.round(container.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        initFramebuffers();
      }
    }
    resize();
    /* debounced: the mobile URL bar fires resize storms */
    let resizeTimer = 0;
    function onResize () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 150);
    }
    window.addEventListener('resize', onResize);

    /* ---- pointer → splat queue ---- */
    const splats = [];
    let lastPointer = null;

    function queueSplatFromClient (clientX, clientY) {
      if (paused || destroyed) return;
      const rect = container.getBoundingClientRect();
      const x = (clientX - rect.left) / rect.width;
      const y = 1 - (clientY - rect.top) / rect.height;
      if (lastPointer) {
        const dx = (x - lastPointer.x) * cfg.splatForce;
        const dy = (y - lastPointer.y) * cfg.splatForce;
        if (dx !== 0 || dy !== 0) {
          if (splats.length > 24) splats.shift();
          splats.push({ x, y, dx, dy });
        }
      }
      lastPointer = { x, y };
    }

    function onPointerMove (e) { queueSplatFromClient(e.clientX, e.clientY); }
    function onPointerLeave () { lastPointer = null; }
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerleave', onPointerLeave);

    /* ---- simulation ---- */
    function splatPass (s) {
      const p = programs.splat;
      gl.useProgram(p.program);
      gl.uniform1i(p.uniforms.uTarget, velocity.read.attach(0));
      gl.uniform1f(p.uniforms.aspectRatio, canvas.width / canvas.height);
      gl.uniform2f(p.uniforms.point, s.x, s.y);
      gl.uniform3f(p.uniforms.color, s.dx, s.dy, 0);
      gl.uniform1f(p.uniforms.radius, cfg.splatRadius);
      blit(velocity.write);
      velocity.swap();

      gl.uniform1i(p.uniforms.uTarget, dye.read.attach(0));
      gl.uniform3f(p.uniforms.color, cfg.dyeAmount, 0, 0);
      blit(dye.write);
      dye.swap();
    }

    function step (dt) {
      gl.disable(gl.BLEND);

      while (splats.length) splatPass(splats.pop());

      let p = programs.advection;
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(p.uniforms.uVelocity, velocity.read.attach(0));
      gl.uniform1i(p.uniforms.uSource, velocity.read.attach(0));
      gl.uniform1f(p.uniforms.dt, dt);
      gl.uniform1f(p.uniforms.dissipation, cfg.velocityDissipation);
      blit(velocity.write);
      velocity.swap();

      gl.uniform2f(p.uniforms.texelSize, dye.texelSizeX, dye.texelSizeY);
      gl.uniform1i(p.uniforms.uVelocity, velocity.read.attach(0));
      gl.uniform1i(p.uniforms.uSource, dye.read.attach(1));
      gl.uniform1f(p.uniforms.dissipation, cfg.densityDissipation);
      blit(dye.write);
      dye.swap();

      p = programs.divergence;
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(p.uniforms.uVelocity, velocity.read.attach(0));
      blit(divergence);

      p = programs.clear;
      gl.useProgram(p.program);
      gl.uniform1i(p.uniforms.uTexture, pressure.read.attach(0));
      gl.uniform1f(p.uniforms.value, cfg.pressure);
      blit(pressure.write);
      pressure.swap();

      p = programs.pressure;
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(p.uniforms.uDivergence, divergence.attach(0));
      for (let i = 0; i < cfg.pressureIterations; i++) {
        gl.uniform1i(p.uniforms.uPressure, pressure.read.attach(1));
        blit(pressure.write);
        pressure.swap();
      }

      p = programs.gradientSubtract;
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(p.uniforms.uPressure, pressure.read.attach(0));
      gl.uniform1i(p.uniforms.uVelocity, velocity.read.attach(1));
      blit(velocity.write);
      velocity.swap();
    }

    function render () {
      const p = programs.display;
      gl.useProgram(p.program);
      gl.uniform1i(p.uniforms.uBaseTexture, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture);
      gl.uniform1i(p.uniforms.uRevealTexture, 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, revealTexture);
      gl.uniform1i(p.uniforms.uDye, dye.read.attach(2));
      gl.uniform1f(p.uniforms.uRevealSize, cfg.revealSize);
      gl.uniform1f(p.uniforms.uEdgeSoftness, cfg.edgeSoftness);
      gl.uniform1f(p.uniforms.uEdgeWidth, cfg.edgeWidth);
      gl.uniform1f(p.uniforms.uBaseImageAspect, baseAspect);
      gl.uniform1f(p.uniforms.uRevealImageAspect, revealAspect);
      gl.uniform1f(p.uniforms.uPlaneAspect, canvas.width / Math.max(1, canvas.height));
      gl.uniform1f(p.uniforms.uOffsetY, cfg.imageOffsetY);
      blit(null);
    }

    let lastTime = performance.now();
    function frame (now) {
      if (destroyed) return;
      requestAnimationFrame(frame);
      if (paused) return;
      const dt = Math.min((now - lastTime) / 1000, 1 / 30);
      lastTime = now;
      if (!baseReady) return;
      uploadVideo();
      step(dt);
      render();
    }
    requestAnimationFrame(frame);

    const api = {
      /* roaming auto-splat for touch devices: coords in 0..1 (y from top) */
      splat (x, yTop) {
        const rect = container.getBoundingClientRect();
        queueSplatFromClient(rect.left + x * rect.width, rect.top + yTop * rect.height);
      },
      resetPointer () { lastPointer = null; },
      setPaused (v) {
        paused = v;
        if (v) {
          splats.length = 0;
          lastPointer = null;
        } else {
          lastTime = performance.now();
        }
      },
      destroy () {
        if (destroyed) return;
        destroyed = true;
        container.removeEventListener('pointermove', onPointerMove);
        container.removeEventListener('pointerleave', onPointerLeave);
        window.removeEventListener('resize', onResize);
        clearTimeout(resizeTimer);
        while (liveFBOs.length) liveFBOs.pop().dispose();
        gl.deleteTexture(baseTexture);
        gl.deleteTexture(revealTexture);
        for (const key in programs) programs[key] && gl.deleteProgram(programs[key].program);
        gl.deleteBuffer(quad);
        gl.deleteBuffer(quadIndex);
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      },
    };
    apiRef = api;
    return api;
  };
})();
