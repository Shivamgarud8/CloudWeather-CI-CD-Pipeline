/* Everything that moves: card tilt, the sky particles and the glass orb. */
const Glass = (() => {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Only Chromium can bend the backdrop with an SVG filter; other browsers keep the plain blur.
  if (window.chrome && CSS.supports("backdrop-filter", "url(#lens)")) document.documentElement.classList.add("has-lens");

  /* Cards lean toward the pointer */
  if (!still && matchMedia("(hover: hover)").matches) {
    document.querySelectorAll("[data-tilt]").forEach(card => {
      card.addEventListener("pointermove", event => {
        const box = card.getBoundingClientRect();
        const px = (event.clientX - box.left) / box.width, py = (event.clientY - box.top) / box.height;
        const reach = box.width > 400 ? 4 : 9;
        card.classList.add("is-tilting");
        card.style.setProperty("--ry", `${(px - .5) * reach}deg`);
        card.style.setProperty("--rx", `${(.5 - py) * reach}deg`);
        card.style.setProperty("--mx", `${px * 100}%`);
        card.style.setProperty("--my", `${py * 100}%`);
      });
      card.addEventListener("pointerleave", () => {
        card.classList.remove("is-tilting");
        card.style.setProperty("--rx", "0deg");
        card.style.setProperty("--ry", "0deg");
      });
    });
  }

  /* Sky: rain, snow or stars */
  const canvas = document.getElementById("sky-canvas"), ctx = canvas.getContext("2d");
  let bits = [], kind = "none", flash = 0;

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = innerWidth * ratio;
    canvas.height = innerHeight * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  function fill() {
    const amount = { rain: 130, storm: 190, snow: 110, stars: 120, none: 0 }[kind];
    bits = Array.from({ length: amount }, () => ({
      x: Math.random() * innerWidth, y: Math.random() * innerHeight, depth: .35 + Math.random() * .65, phase: Math.random() * 6.28,
    }));
  }
  function drawSky(t, dt) {
    const w = innerWidth, h = innerHeight;
    ctx.clearRect(0, 0, w, h);
    if (kind === "rain" || kind === "storm") {
      ctx.lineCap = "round";
      for (const b of bits) {
        b.y += 900 * b.depth * dt; b.x -= 130 * b.depth * dt;
        if (b.y > h) { b.y = -30; b.x = Math.random() * (w + 120); }
        ctx.strokeStyle = `rgba(205,230,255,${.34 * b.depth})`;
        ctx.lineWidth = 1.5 * b.depth;
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - 4 * b.depth, b.y + 26 * b.depth); ctx.stroke();
      }
      if (kind === "storm") { // one soft glow every several seconds, never a strobe
        if (flash <= 0 && Math.random() < dt / 9) flash = 1;
        if (flash > 0) { ctx.fillStyle = `rgba(214,205,255,${.2 * flash})`; ctx.fillRect(0, 0, w, h); flash -= dt * 1.4; }
      }
    } else if (kind === "snow") {
      for (const b of bits) {
        b.y += 46 * b.depth * dt; b.x += Math.sin(t + b.phase) * 14 * dt;
        if (b.y > h + 5) { b.y = -5; b.x = Math.random() * w; }
        ctx.fillStyle = `rgba(255,255,255,${.75 * b.depth})`;
        ctx.beginPath(); ctx.arc(b.x, b.y, 3 * b.depth, 0, 7); ctx.fill();
      }
    } else if (kind === "stars") {
      for (const b of bits) {
        ctx.fillStyle = `rgba(255,255,255,${(.45 + .35 * Math.sin(t * .8 + b.phase)) * b.depth})`;
        ctx.beginPath(); ctx.arc(b.x, b.y * .8, 1.4 * b.depth, 0, 7); ctx.fill();
      }
    }
  }

  /* Orb: a glass ball filled with liquid up to the humidity level */
  const orb = document.getElementById("orb"), orbCanvas = document.getElementById("orb-canvas");
  const gl = orbCanvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: still });
  let level = .5, target = .5, slosh = 0, push = 0, orbVisible = true, uniforms;

  const FRAGMENT = `
    precision highp float;
    uniform vec2 size; uniform float time, level, slosh;
    float surface(vec2 p) { // height of the liquid at a point seen from above
      return level * 1.84 - .92 + slosh * p.x
        + .030 * sin(p.x * 5.0 + time * 1.7) + .022 * sin(p.y * 6.0 - time * 1.3 + p.x * 3.0);
    }
    void main() {
      vec2 p = (gl_FragCoord.xy / size * 2.0 - 1.0) * 1.08;
      float r = length(p), edge = fwidth1(r);
      if (r > 1.0 + edge) { gl_FragColor = vec4(0.0); return; }
      float z = sqrt(max(1.0 - r * r, 0.0));
      vec3 n = vec3(p, z), dir = refract(vec3(0.0, 0.0, -1.0), n, 1.0 / 1.22);
      float span = -2.0 * dot(n, dir), stepSize = span / 36.0, wet = 0.0, hit = -1.0;
      float before = n.y - surface(n.xz);
      for (int i = 1; i <= 36; i++) {
        vec3 q = n + dir * stepSize * float(i);
        float now = q.y - surface(q.xz);
        if (now < 0.0) wet += stepSize;
        if (hit < 0.0 && before * now < 0.0) hit = float(i) * stepSize;
        before = now;
      }
      vec3 deep = vec3(.03, .22, .60), light = vec3(.24, .68, .98);
      float body = 1.0 - exp(-wet * 1.9);
      vec3 liquid = mix(light, deep, clamp(wet * .5 + (level - .5 - p.y) * .22, 0.0, 1.0));
      vec3 color = liquid * body; float alpha = body * .93;
      if (hit > 0.0) { // the bright skin of the liquid
        vec3 q = n + dir * hit; float e = .02;
        vec3 sn = normalize(vec3(surface(q.xz - vec2(e, 0.0)) - surface(q.xz + vec2(e, 0.0)), 2.0 * e,
                                 surface(q.xz - vec2(0.0, e)) - surface(q.xz + vec2(0.0, e))));
        float shine = pow(max(dot(reflect(dir, sn), normalize(vec3(.35, .75, -.5))), 0.0), 18.0);
        color += (vec3(.30, .55, .75) * .5 + shine * .8) * (n.y > surface(n.xz) ? 1.0 : .35);
        alpha = max(alpha, .72);
      }
      for (int i = 0; i < 7; i++) { // bubbles rising under the surface
        float f = float(i), rise = fract(time * (.05 + .012 * f) + f * .37);
        vec2 c = vec2(sin(f * 2.4) * .5 + .03 * sin(time * 2.0 + f), mix(-.85, level * 1.84 - .98, rise));
        float d = length(p - c), size = .018 + .009 * mod(f, 3.0);
        float ring = smoothstep(size, size * .75, d) - .75 * smoothstep(size * .75, size * .3, d);
        color += ring * .45 * step(length(c), .9) * step(.06, level);
      }
      float rim = pow(1.0 - z, 2.6);
      vec3 mirrored = reflect(vec3(0.0, 0.0, -1.0), n);
      float sky = smoothstep(-.2, 1.0, mirrored.y);
      float key = pow(max(dot(n, normalize(vec3(-.48, .62, .62))), 0.0), 70.0);
      float window = smoothstep(.10, .0, abs(length(p - vec2(-.10, .02)) - .84)) * smoothstep(.25, .8, dot(normalize(p + 1e-4), normalize(vec2(-.7, .75))));
      float caustic = pow(max(dot(n, normalize(vec3(.55, -.70, .40))), 0.0), 9.0);
      float add = rim * (.35 + .5 * sky) + key * .95 + window * .38 + caustic * .26 + .035;
      color += vec3(.93, .97, 1.0) * add; alpha = clamp(alpha + add, 0.0, 1.0);
      float cover = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r);
      gl_FragColor = vec4(min(color, vec3(1.0)) * cover, alpha * cover);
    }`.replace("fwidth1(r)", "2.2 / size.x");

  function startOrb() {
    if (!gl) return false;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }"], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.warn("Orb shader:", gl.getShaderInfoLog(shader)); return false; }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.bindAttribLocation(program, 0, "a");
    gl.vertexAttribPointer(gl.getAttribLocation(program, "a"), 2, gl.FLOAT, false, 0, 0);
    uniforms = Object.fromEntries(["size", "time", "level", "slosh"].map(name => [name, gl.getUniformLocation(program, name)]));
    gl.uniform2f(uniforms.size, orbCanvas.width, orbCanvas.height);
    return true;
  }
  const orbReady = startOrb();
  if (!orbReady) orb.classList.add("no-webgl");

  function drawOrb(t, dt) {
    level += (target - level) * Math.min(dt * 1.8, 1);
    push += (-slosh * 26 - push * 2.2) * dt; // a damped spring: the liquid swings back
    slosh += push * dt;
    gl.uniform1f(uniforms.time, t);
    gl.uniform1f(uniforms.level, level);
    gl.uniform1f(uniforms.slosh, Math.max(Math.min(slosh, .5), -.5));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  if (orbReady && !still) {
    addEventListener("pointermove", event => { push += Math.max(Math.min(event.movementX, 40), -40) * .006; }, { passive: true });
    new IntersectionObserver(entries => { orbVisible = entries[0].isIntersecting; }).observe(orb);
  }

  let last = 0;
  function frame(ms) {
    requestAnimationFrame(frame); // browsers pause this in hidden tabs
    if (ms - last < 24) return; // about 40 frames a second is enough and saves battery
    const dt = Math.min((ms - last) / 1000, .05);
    last = ms;
    if (kind !== "none") drawSky(ms / 1000, dt);
    if (orbReady && orbVisible) drawOrb(ms / 1000, dt);
  }
  resize();
  addEventListener("resize", () => { resize(); fill(); if (still) drawSky(1, 0); });
  if (!still) requestAnimationFrame(frame);

  return {
    setScene(scene, isDay) {
      document.body.dataset.scene = scene;
      document.body.dataset.day = isDay ? "1" : "0";
      const next = { rain: "rain", storm: "storm", snow: "snow", clear: isDay ? "none" : "stars" }[scene] || "none";
      if (next !== kind) { kind = next; fill(); ctx.clearRect(0, 0, innerWidth, innerHeight); }
      if (still) drawSky(1, 0);
    },
    setLevel(percent) {
      target = percent / 100;
      orb.style.setProperty("--fill", `${percent}%`);
      if (still) { level = target; if (orbReady) drawOrb(1, 0); } else push += 1.1;
    },
  };
})();
