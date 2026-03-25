/* Flappy Bird - Vanilla JS (no frameworks)
   Pastel theme, rounded UI, canvas-based gameplay.
*/

(() => {
  "use strict";

  // -----------------------------
  // DOM references
  // -----------------------------
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const startScreen = document.getElementById("startScreen");
  const startBtn = document.getElementById("startBtn");

  const gameOverScreen = document.getElementById("gameOverScreen");
  const retryBtn = document.getElementById("retryBtn");
  const finalScoreEl = document.getElementById("finalScore");
  const highScoreEl = document.getElementById("highScore");

  const pauseScreen = document.getElementById("pauseScreen");
  const resumeBtn = document.getElementById("resumeBtn");

  const scoreLabel = document.getElementById("scoreLabel");
  const soundToggleBtn = document.getElementById("soundToggleBtn");
  const pauseBtn = document.getElementById("pauseBtn");

  const STORAGE_KEY = "flappyBirdHighScore";

  // -----------------------------
  // World & tuning constants
  // -----------------------------
  const WORLD = Object.freeze({
    w: 360,
    h: 640,
  });

  const CONFIG = Object.freeze({
    groundH: 96,
    topMargin: 88,
    bottomMargin: 72,

    birdRadius: 16,
    jumpVelocity: -660, // px/s
    gravity: 2150, // px/s^2

    // Pipes
    pipeW: 74,
    baseGap: 238,
    minGap: 150,
    gapReductionPerSecond: 52,
    baseSpeed: 245,
    speedIncreasePerSecond: 72,
    spawnEvery: 1.22, // seconds (will shrink as difficulty increases)
    minSpawnEvery: 0.82,

    // Rendering
    bgColor: "#fff5fb",
    skyDotColor: "rgba(183, 156, 255, 0.55)",
    shakeDuration: 0.22,
    shakeMagnitude: 11,
  });

  // -----------------------------
  // Helpers
  // -----------------------------
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  function nowSeconds() {
    return performance.now() / 1000;
  }

  function roundRectPath(ctx2, x, y, w, h, r) {
    // Rounded edges without gradients.
    const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
    if (typeof ctx2.roundRect === "function") {
      ctx2.beginPath();
      ctx2.roundRect(x, y, w, h, rr);
      return;
    }

    // Manual rounded rect fallback.
    ctx2.beginPath();
    ctx2.moveTo(x + rr, y);
    ctx2.arcTo(x + w, y, x + w, y + h, rr);
    ctx2.arcTo(x + w, y + h, x, y + h, rr);
    ctx2.arcTo(x, y + h, x, y, rr);
    ctx2.arcTo(x, y, x + w, y, rr);
    ctx2.closePath();
  }

  function circleRectCollision(cx, cy, cr, rx, ry, rw, rh) {
    const closestX = clamp(cx, rx, rx + rw);
    const closestY = clamp(cy, ry, ry + rh);
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy <= cr * cr;
  }

  // -----------------------------
  // Canvas scaling (HiDPI + responsive)
  // -----------------------------
  let view = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    dpr: 1,
  };

  function applyViewTransform() {
    const rect = canvas.getBoundingClientRect();
    const cssW = rect.width;
    const cssH = rect.height;
    const dpr = window.devicePixelRatio || 1;

    const scale = Math.min(cssW / WORLD.w, cssH / WORLD.h);
    const viewW = WORLD.w * scale;
    const viewH = WORLD.h * scale;
    const offsetX = (cssW - viewW) / 2;
    const offsetY = (cssH - viewH) / 2;

    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    // Draw in WORLD units with consistent scale.
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
    view = { scale, offsetX, offsetY, dpr };
  }

  // -----------------------------
  // Sound (WebAudio)
  // -----------------------------
  const Sound = (() => {
    let enabled = true;
    let audioCtx = null;

    function ensureCtx() {
      if (!enabled) return null;
      if (audioCtx) return audioCtx;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      return audioCtx;
    }

    function setEnabled(v) {
      enabled = v;
      soundToggleBtn.setAttribute("aria-pressed", String(enabled));
      soundToggleBtn.textContent = enabled ? "Sound: On" : "Sound: Off";
    }

    function blip(type, freqA, freqB, duration, gainValue) {
      const c = ensureCtx();
      if (!c) return;

      const t0 = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freqA, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqB), t0 + duration);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(gainValue, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    }

    return {
      setEnabled,
      jump() {
        blip("triangle", 360, 620, 0.09, 0.08);
      },
      score() {
        // Two quick notes.
        blip("sine", 520, 760, 0.07, 0.07);
        setTimeout(() => blip("sine", 660, 920, 0.07, 0.06), 70);
      },
      gameOver() {
        // Gentle "sad" chord-ish sweep.
        blip("sawtooth", 320, 140, 0.22, 0.055);
      },
    };
  })();

  // -----------------------------
  // Particle system
  // -----------------------------
  const ParticleSystem = (() => {
    const particles = [];
    const sparkles = [];

    const SPRITE_COLORS = ["#ffd1e8", "#d8b4ff", "#93ddff", "#fff0f7", "#ffb3d5"];

    function spawnScoreBurst(x, y) {
      // Tiny hearts + sparkles.
      const count = 10;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
        const speed = 90 + Math.random() * 150;
        particles.push({
          kind: Math.random() < 0.55 ? "heart" : "sparkle",
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 110,
          size: 4 + Math.random() * 4,
          rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 6,
          life: 0.75 + Math.random() * 0.45,
          maxLife: 1.2,
          color: SPRITE_COLORS[(Math.random() * SPRITE_COLORS.length) | 0],
        });
      }
    }

    function spawnGameOverBurst(x, y) {
      const count = 26;
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 120 + Math.random() * 240;
        particles.push({
          kind: Math.random() < 0.4 ? "heart" : "sparkle",
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 120,
          size: 3 + Math.random() * 6,
          rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 10,
          life: 0.9 + Math.random() * 0.75,
          maxLife: 1.5,
          color: Math.random() < 0.5 ? "#ff86b5" : "#b79cff",
        });
      }
    }

    function initBackgroundSparkles() {
      sparkles.length = 0;
      const n = 22;
      for (let i = 0; i < n; i++) {
        sparkles.push({
          x: Math.random() * WORLD.w,
          y: 30 + Math.random() * (WORLD.h - CONFIG.groundH - 40),
          vx: 10 + Math.random() * 18,
          vy: -10 + Math.random() * 20,
          size: 1.2 + Math.random() * 2.2,
          phase: Math.random() * Math.PI * 2,
          alpha: 0.2 + Math.random() * 0.55,
          hueColor: i % 2 === 0 ? "#d8b4ff" : "#93ddff",
        });
      }
    }

    function update(dt) {
      // Background sparkles always animate gently.
      for (const s of sparkles) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        // Wrap around.
        if (s.x > WORLD.w + 10) s.x = -10;
        if (s.y < -10) s.y = WORLD.h - CONFIG.groundH + 10;
        if (s.y > WORLD.h - CONFIG.groundH + 10) s.y = -10;
        s.phase += dt * 1.2;
      }

      // Gameplay particles.
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 320 * dt; // light gravity for particles
        p.rot += p.vr * dt;
        if (p.life <= 0) particles.splice(i, 1);
      }
    }

    function drawHeart(ctx2, x, y, size, rot, color, alpha) {
      ctx2.save();
      ctx2.translate(x, y);
      ctx2.rotate(rot);
      ctx2.globalAlpha = alpha;
      ctx2.fillStyle = color;

      const s = size;
      ctx2.beginPath();
      // Cute heart path using bezier curves.
      ctx2.moveTo(0, s * 0.35);
      ctx2.bezierCurveTo(0, -s * 0.2, -s * 0.6, -s * 0.2, -s * 0.6, s * 0.25);
      ctx2.bezierCurveTo(-s * 0.6, s * 0.85, 0, s * 1.15, 0, s * 1.35);
      ctx2.bezierCurveTo(0, s * 1.15, s * 0.6, s * 0.85, s * 0.6, s * 0.25);
      ctx2.bezierCurveTo(s * 0.6, -s * 0.2, 0, -s * 0.2, 0, s * 0.35);
      ctx2.closePath();
      ctx2.fill();
      ctx2.restore();
    }

    function drawSparkle(ctx2, x, y, size, rot, color, alpha) {
      ctx2.save();
      ctx2.translate(x, y);
      ctx2.rotate(rot);
      ctx2.globalAlpha = alpha;
      ctx2.fillStyle = color;
      const s = size;
      // Simple plus/star shape.
      ctx2.beginPath();
      ctx2.moveTo(0, -s);
      ctx2.lineTo(s * 0.35, -s * 0.35);
      ctx2.lineTo(s, 0);
      ctx2.lineTo(s * 0.35, s * 0.35);
      ctx2.lineTo(0, s);
      ctx2.lineTo(-s * 0.35, s * 0.35);
      ctx2.lineTo(-s, 0);
      ctx2.lineTo(-s * 0.35, -s * 0.35);
      ctx2.closePath();
      ctx2.fill();
      ctx2.restore();
    }

    function render(ctx2, t) {
      // Background sparkle layer.
      for (const s of sparkles) {
        const tw = 0.7 + 0.3 * Math.sin(s.phase + t * 2);
        ctx2.save();
        ctx2.globalAlpha = s.alpha * tw;
        ctx2.fillStyle = s.hueColor;
        ctx2.beginPath();
        ctx2.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx2.fill();
        ctx2.restore();
      }

      for (const p of particles) {
        const alpha = clamp(p.life / p.maxLife, 0, 1);
        if (p.kind === "heart") {
          drawHeart(ctx2, p.x, p.y, p.size, p.rot, p.color, alpha);
        } else {
          drawSparkle(ctx2, p.x, p.y, p.size, p.rot, p.color, alpha);
        }
      }
    }

    return {
      initBackgroundSparkles,
      spawnScoreBurst,
      spawnGameOverBurst,
      update,
      render,
    };
  })();

  // -----------------------------
  // Player physics & drawing
  // -----------------------------
  const Player = (() => {
    const skins = [
      { body: "#ffb3d5", outline: "#e780b9", wing: "#ffd1e8", cheek: "#ff86b5", bow: "#b79cff" },
      { body: "#cfe8ff", outline: "#93a8c9", wing: "#d8b4ff", cheek: "#ff86b5", bow: "#93ddff" },
      { body: "#ffd1e8", outline: "#e780b9", wing: "#ffb3d5", cheek: "#b79cff", bow: "#93ddff" },
    ];

    let skinIndex = 0;

    const p = {
      x: WORLD.w * 0.32,
      y: WORLD.h * 0.48,
      vy: 0,
      r: CONFIG.birdRadius,
      jumpBump: 0,
      alive: true,
      idlePhase: Math.random() * Math.PI * 2,
      // For mild "bounce" after jump:
      lastJumpT: 0,
    };

    function reset() {
      p.x = WORLD.w * 0.32;
      p.y = WORLD.h * 0.48;
      p.vy = 0;
      p.jumpBump = 0;
      p.alive = true;
      p.idlePhase = Math.random() * Math.PI * 2;
      p.lastJumpT = 0;
    }

    function jump() {
      p.vy = CONFIG.jumpVelocity;
      p.jumpBump = 0.18;
      p.lastJumpT = nowSeconds();
      Sound.jump();
    }

    function update(dt) {
      p.vy += CONFIG.gravity * dt;
      p.y += p.vy * dt;
      p.jumpBump = Math.max(0, p.jumpBump - dt);
    }

    function setSkin(idx) {
      skinIndex = idx % skins.length;
    }

    function draw(ctx2, t, phase) {
      const skin = skins[skinIndex];

      // Gentle idle float (reduced during play).
      const bobAmp = phase === "playing" ? 0.9 : 2.1;
      const bob = Math.sin(t * 2.6 + p.idlePhase) * bobAmp;

      // Jump squash/stretch.
      const bump = p.jumpBump;
      const bumpT = 1 - bump / 0.18; // 0..1
      const squash = Math.sin(bumpT * Math.PI) * 0.13;
      const sx = 1 - squash * 0.35;
      const sy = 1 + squash;

      // Tilt based on vertical velocity.
      const tilt = clamp(p.vy / 780, -0.7, 0.8);

      ctx2.save();
      ctx2.translate(p.x, p.y + bob);
      ctx2.rotate(tilt);
      ctx2.scale(sx, sy);

      // Body outline (solid fill).
      ctx2.fillStyle = skin.outline;
      ctx2.beginPath();
      ctx2.arc(0, 0, p.r + 1.6, 0, Math.PI * 2);
      ctx2.fill();

      // Body main.
      ctx2.fillStyle = skin.body;
      ctx2.beginPath();
      ctx2.arc(0, 0, p.r, 0, Math.PI * 2);
      ctx2.fill();

      // Bow on top (two loops + center knot).
      ctx2.fillStyle = skin.bow;
      // Left loop
      ctx2.beginPath();
      ctx2.moveTo(-11, -p.r - 5);
      ctx2.bezierCurveTo(-16, -p.r - 10, -14, -p.r - 18, -6, -p.r - 15);
      ctx2.bezierCurveTo(-1, -p.r - 12, -3, -p.r - 5, -11, -p.r - 5);
      ctx2.closePath();
      ctx2.fill();
      // Right loop
      ctx2.beginPath();
      ctx2.moveTo(11, -p.r - 5);
      ctx2.bezierCurveTo(16, -p.r - 10, 14, -p.r - 18, 6, -p.r - 15);
      ctx2.bezierCurveTo(1, -p.r - 12, 3, -p.r - 5, 11, -p.r - 5);
      ctx2.closePath();
      ctx2.fill();
      // Knot
      ctx2.fillStyle = skin.outline;
      ctx2.beginPath();
      ctx2.arc(0, -p.r - 8, 4.2, 0, Math.PI * 2);
      ctx2.fill();
      ctx2.fillStyle = skin.bow;
      ctx2.beginPath();
      ctx2.arc(0, -p.r - 8, 3.3, 0, Math.PI * 2);
      ctx2.fill();

      // Wings (heart-like blobs).
      const flap = phase === "playing" ? 1 : 0.6;
      const flapT = Math.sin(t * 8.5 + p.idlePhase) * 1.0 * flap;
      const wingSpread = 14;
      const wingY = 2 + flapT * 2.2;

      // Left wing
      drawHeartLike(ctx2, -wingSpread, wingY, p.r * 0.62, -0.25 + flapT * 0.05, skin.wing, 1);
      // Right wing
      drawHeartLike(ctx2, wingSpread, wingY, p.r * 0.62, 0.25 - flapT * 0.05, skin.wing, 1);

      // Cheeks
      ctx2.fillStyle = skin.cheek;
      ctx2.beginPath();
      ctx2.arc(-7, 2, 3.2, 0, Math.PI * 2);
      ctx2.fill();
      ctx2.beginPath();
      ctx2.arc(7, 2, 3.2, 0, Math.PI * 2);
      ctx2.fill();

      // Tiny eye
      ctx2.fillStyle = "#5a2b45";
      ctx2.beginPath();
      ctx2.arc(5, -2, 2.1, 0, Math.PI * 2);
      ctx2.fill();

      ctx2.restore();
    }

    // Heart-like wing draw (solid)
    function drawHeartLike(ctx2, x, y, size, rot, color, alpha) {
      ctx2.save();
      ctx2.translate(x, y);
      ctx2.rotate(rot);
      ctx2.globalAlpha = alpha;
      ctx2.fillStyle = color;
      ctx2.beginPath();
      ctx2.moveTo(0, size * 0.25);
      ctx2.bezierCurveTo(0, -size * 0.2, -size * 0.6, -size * 0.2, -size * 0.6, size * 0.25);
      ctx2.bezierCurveTo(-size * 0.6, size * 0.85, 0, size * 1.05, 0, size * 1.25);
      ctx2.bezierCurveTo(0, size * 1.05, size * 0.6, size * 0.85, size * 0.6, size * 0.25);
      ctx2.bezierCurveTo(size * 0.6, -size * 0.2, 0, -size * 0.2, 0, size * 0.25);
      ctx2.closePath();
      ctx2.fill();
      ctx2.restore();
    }

    return {
      reset,
      jump,
      update,
      draw,
      get x() {
        return p.x;
      },
      get y() {
        return p.y;
      },
      get vy() {
        return p.vy;
      },
      get r() {
        return p.r;
      },
      setSkin,
    };
  })();

  // -----------------------------
  // Obstacles generation & update
  // -----------------------------
  const Obstacles = (() => {
    const pipes = [];
    let spawnTimer = 0;

    function reset() {
      pipes.length = 0;
      spawnTimer = 0.6;
    }

    function difficultyAt(elapsed) {
      // Smooth-ish scaling: after ~60s it reaches ~1.
      const d = elapsed / 60;
      return clamp(d, 0, 1);
    }

    function spawnPipe(elapsed) {
      const d = difficultyAt(elapsed);
      const speed = CONFIG.baseSpeed + d * CONFIG.speedIncreasePerSecond;

      const gap = clamp(CONFIG.baseGap - d * CONFIG.gapReductionPerSecond, CONFIG.minGap, CONFIG.baseGap);
      const groundY = WORLD.h - CONFIG.groundH;

      const minCenter = CONFIG.topMargin + gap * 0.5;
      const maxCenter = groundY - CONFIG.bottomMargin - gap * 0.5;
      const gapCenter = minCenter + Math.random() * Math.max(1, maxCenter - minCenter);

      const palette = [
        { body: "#cfe8ff", stroke: "#b98bd3" }, // baby blue pill
        { body: "#d8b4ff", stroke: "#9d6acb" }, // lavender pill
        { body: "#ffccd9", stroke: "#d8a2bb" }, // blush pill
      ];
      const col = palette[(Math.random() * palette.length) | 0];

      pipes.push({
        x: WORLD.w + 70,
        w: CONFIG.pipeW,
        gap,
        gapCenter,
        speed, // stored for collision feel consistency
        scored: false,
        body: col.body,
        stroke: col.stroke,
      });
    }

    function getSpeed(elapsed) {
      const d = difficultyAt(elapsed);
      return CONFIG.baseSpeed + d * CONFIG.speedIncreasePerSecond;
    }

    function update(dt, elapsed) {
      const speed = getSpeed(elapsed);
      const d = difficultyAt(elapsed);
      const spawnEvery = lerp(CONFIG.spawnEvery, CONFIG.minSpawnEvery, d);

      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnPipe(elapsed);
        spawnTimer += spawnEvery;
      }

      for (let i = pipes.length - 1; i >= 0; i--) {
        const pipe = pipes[i];
        pipe.x -= speed * dt;
        if (pipe.x + pipe.w < -30) pipes.splice(i, 1);
      }
    }

    function forEach(fn) {
      for (const p of pipes) fn(p);
    }

    function render(ctx2) {
      const groundY = WORLD.h - CONFIG.groundH;

      for (const pipe of pipes) {
        const topH = pipe.gapCenter - pipe.gap * 0.5;
        const bottomY = pipe.gapCenter + pipe.gap * 0.5;
        const bottomH = groundY - bottomY;

        // Top pillar
        drawPillar(ctx2, pipe.x, 0, pipe.w, topH, pipe.body, pipe.stroke);

        // Bottom pillar
        drawPillar(ctx2, pipe.x, bottomY, pipe.w, bottomH, pipe.body, pipe.stroke, true);
      }
    }

    function drawPillar(ctx2, x, y, w, h, bodyColor, strokeColor, isBottom) {
      if (h <= 0) return;
      const r = 18; // soft edges like candy bars

      // Shadow-ish outline (solid, no gradients).
      ctx2.save();
      // Outline
      ctx2.fillStyle = strokeColor;
      roundRectPath(ctx2, x - 2, y - 2, w + 4, h + 4, r);
      ctx2.fill();

      // Body
      ctx2.fillStyle = bodyColor;
      roundRectPath(ctx2, x, y, w, h, r);
      ctx2.fill();

      // Tiny highlight stripe (solid)
      ctx2.fillStyle = "rgba(255,255,255,0.35)";
      const stripeH = Math.max(8, Math.min(18, h * 0.16));
      roundRectPath(ctx2, x + 10, y + (isBottom ? h - stripeH - 8 : 10), w - 20, stripeH, 12);
      ctx2.fill();
      ctx2.restore();
    }

    function checkScoring(playerX, playerR, onScore) {
      for (const pipe of pipes) {
        if (pipe.scored) continue;
        // Pass the pipe when its right edge is behind the bird.
        if (pipe.x + pipe.w < playerX - playerR) {
          pipe.scored = true;
          onScore(pipe);
        }
      }
    }

    function getPipes() {
      return pipes;
    }

    return {
      reset,
      update,
      render,
      forEach,
      getPipes,
      checkScoring,
    };
  })();

  // -----------------------------
  // Game UI / state handling
  // -----------------------------
  const UI = (() => {
    const state = {
      phase: "start", // start | playing | paused | gameover
    };

    function setPhase(phase) {
      state.phase = phase;
      startScreen.classList.toggle("hidden", phase !== "start");
      gameOverScreen.classList.toggle("hidden", phase !== "gameover");
      pauseScreen.classList.toggle("hidden", phase !== "paused");

      if (phase === "paused") {
        pauseBtn.textContent = "Resume";
      } else {
        pauseBtn.textContent = "Pause";
      }

      // Prevent accidental double actions:
      pauseBtn.disabled = false;

      // Manage ARIA for overlays
      if (phase === "start") startScreen.setAttribute("aria-hidden", "false");
      else startScreen.setAttribute("aria-hidden", "true");

      if (phase === "gameover") gameOverScreen.setAttribute("aria-hidden", "false");
      else gameOverScreen.setAttribute("aria-hidden", "true");

      if (phase === "paused") pauseScreen.setAttribute("aria-hidden", "false");
      else pauseScreen.setAttribute("aria-hidden", "true");
    }

    function updateScore(score) {
      scoreLabel.textContent = String(score);
    }

    function updateHighScore(score) {
      highScoreEl.textContent = String(score);
    }

    function loadHighScore() {
      const raw = localStorage.getItem(STORAGE_KEY);
      const n = raw ? Number(raw) : 0;
      return Number.isFinite(n) ? n : 0;
    }

    function saveHighScore(score) {
      localStorage.setItem(STORAGE_KEY, String(score));
    }

    return {
      get phase() {
        return state.phase;
      },
      setPhase,
      updateScore,
      loadHighScore,
      saveHighScore,
      updateHighScore,
    };
  })();

  // -----------------------------
  // Main Game
  // -----------------------------
  const Game = (() => {
    const groundY = () => WORLD.h - CONFIG.groundH;

    const state = {
      score: 0,
      highScore: 0,
      elapsed: 0,
      shakeT: 0,
      runningT: 0,
      // For deciding difficulty
      startTime: 0,
      pausedAt: 0,
    };

    function resetRun() {
      state.score = 0;
      state.elapsed = 0;
      state.runningT = 0;
      state.startTime = nowSeconds();
      state.pausedAt = 0;
      state.shakeT = 0;

      Player.reset();
      Obstacles.reset();
      ParticleSystem.initBackgroundSparkles();
    }

    function startGame() {
      resetRun();
      UI.setPhase("playing");
      UI.updateScore(0);
    }

    function pauseToggle() {
      if (UI.phase === "playing") {
        UI.setPhase("paused");
        state.pausedAt = nowSeconds();
      } else if (UI.phase === "paused") {
        UI.setPhase("playing");
        // Keep elapsed based on actual running time.
        const pausedDuration = nowSeconds() - state.pausedAt;
        state.startTime += pausedDuration;
      }
    }

    function endGame() {
      UI.setPhase("gameover");
      finalScoreEl.textContent = String(state.score);

      if (state.score > state.highScore) {
        state.highScore = state.score;
        UI.saveHighScore(state.highScore);
      }
      UI.updateHighScore(state.highScore);

      ParticleSystem.spawnGameOverBurst(Player.x, Player.y);
      Sound.gameOver();
      state.shakeT = CONFIG.shakeDuration;
    }

    function triggerShake() {
      state.shakeT = CONFIG.shakeDuration;
    }

    function handleJumpFromInput() {
      if (UI.phase === "start") {
        startGame();
        // Allow immediate jump.
        Player.jump();
      } else if (UI.phase === "gameover") {
        startGame();
        Player.jump();
      } else if (UI.phase === "playing") {
        Player.jump();
      } else if (UI.phase === "paused") {
        // No jumping while paused.
      }
    }

    function update(dt) {
      state.elapsed = nowSeconds() - state.startTime;
      state.runningT += dt;

      Player.update(dt);
      Obstacles.update(dt, state.elapsed);
      ParticleSystem.update(dt);

      // Score check
      Obstacles.checkScoring(Player.x, Player.r, (pipe) => {
        state.score += 1;
        UI.updateScore(state.score);
        const burstX = pipe.x + pipe.w * 0.5;
        const burstY = pipe.gapCenter;
        ParticleSystem.spawnScoreBurst(burstX, burstY);
        Sound.score();
      });

      // Collision check
      const r = Player.r;
      const cx = Player.x;
      const cy = Player.y;

      const yGround = groundY();
      const groundHit = cy + r >= yGround;

      let hit = false;
      if (groundHit) {
        hit = true;
      } else {
        for (const pipe of Obstacles.getPipes()) {
          const topH = pipe.gapCenter - pipe.gap * 0.5;
          const bottomY = pipe.gapCenter + pipe.gap * 0.5;
          const bottomH = yGround - bottomY;

          // Circle vs top rect
          if (circleRectCollision(cx, cy, r, pipe.x, 0, pipe.w, topH)) {
            hit = true;
            break;
          }
          // Circle vs bottom rect
          if (circleRectCollision(cx, cy, r, pipe.x, bottomY, pipe.w, bottomH)) {
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        triggerShake();
        endGame();
      }
    }

    function drawGround(ctx2, t) {
      // Ground is a soft rounded block with an outline.
      const yGround = groundY();
      const h = CONFIG.groundH;

      // Outline
      ctx2.fillStyle = "#d8a2bb";
      roundRectPath(ctx2, -6, yGround - 4, WORLD.w + 12, h + 8, 30);
      ctx2.fill();

      // Body
      ctx2.fillStyle = "#ffccd9";
      roundRectPath(ctx2, 0, yGround, WORLD.w, h, 30);
      ctx2.fill();

      // Tiny ground speckles
      ctx2.fillStyle = "rgba(183, 156, 255, 0.30)";
      const n = 18;
      for (let i = 0; i < n; i++) {
        const x = (WORLD.w * (i + 1)) / (n + 1) + Math.sin(t * 0.6 + i) * 2;
        const y = yGround + 18 + ((i * 13) % 40);
        ctx2.beginPath();
        ctx2.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx2.fill();
      }
    }

    function render() {
      const t = state.runningT;

      // Clear background (solid, no gradients).
      ctx.clearRect(0, 0, WORLD.w, WORLD.h);
      ctx.fillStyle = CONFIG.bgColor;
      ctx.fillRect(0, 0, WORLD.w, WORLD.h);

      // Subtle "sky dots" layer (solid dots).
      ctx.fillStyle = CONFIG.skyDotColor;
      const dotN = 14;
      for (let i = 0; i < dotN; i++) {
        const x = ((i * 37) % 360) + Math.sin(t * 0.5 + i) * 9;
        const y = 40 + ((i * 59) % 250) + Math.cos(t * 0.4 + i) * 7;
        ctx.beginPath();
        ctx.arc(x, y, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }

      // Optional screen shake on collision.
      if (state.shakeT > 0) {
        const p = state.shakeT / CONFIG.shakeDuration;
        const mag = CONFIG.shakeMagnitude * (p * p);
        const sx = (Math.random() - 0.5) * mag;
        const sy = (Math.random() - 0.5) * (mag * 0.6);
        ctx.save();
        ctx.translate(sx, sy);
        // Pipes first
        Obstacles.render(ctx);
        // Ground
        drawGround(ctx, t);
        // Bird
        Player.draw(ctx, t, UI.phase);
        // Particles (sparkles + bursts)
        ParticleSystem.render(ctx, t);
        ctx.restore();
      } else {
        Obstacles.render(ctx);
        drawGround(ctx, t);
        Player.draw(ctx, t, UI.phase);
        ParticleSystem.render(ctx, t);
      }

      // Helpful hint text (only visible in start/paused)
      if (UI.phase === "start" || UI.phase === "paused") {
        ctx.save();
        ctx.globalAlpha = 0.32;
        ctx.fillStyle = "#5a2b45";
        ctx.font = "700 14px system-ui, -apple-system, Segoe UI, Roboto, Arial";
        ctx.textAlign = "center";
        ctx.fillText("Press Space / Tap to jump", WORLD.w / 2, WORLD.h - CONFIG.groundH - 22);
        ctx.restore();
      }
    }

    function loop() {
      let last = performance.now();
      function frame(ts) {
        const dtRaw = (ts - last) / 1000;
        const dt = Math.min(0.033, Math.max(0.001, dtRaw));
        last = ts;

        // Even when paused/gameover, we still animate sparkles + particles a bit.
        if (UI.phase === "playing") {
          state.shakeT = Math.max(0, state.shakeT - dt);
          update(dt);
        } else {
          state.runningT += dt;
          ParticleSystem.update(dt * 0.9);
          if (state.shakeT > 0) state.shakeT = Math.max(0, state.shakeT - dt);
        }

        render();
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }

    function init() {
      state.highScore = UI.loadHighScore();
      highScoreEl.textContent = String(state.highScore);
      UI.setPhase("start");
      UI.updateScore(0);
      resetRun();
    }

    return {
      init,
      loop,
      startGame,
      pauseToggle,
      jumpFromInput: handleJumpFromInput,
      setSkin(idx) {
        Player.setSkin(idx);
      },
    };
  })();

  // -----------------------------
  // Input wiring
  // -----------------------------
  function installInput() {
    // Start/resume/retry buttons
    startBtn.addEventListener("click", () => Game.startGame());
    retryBtn.addEventListener("click", () => Game.startGame());
    resumeBtn.addEventListener("click", () => Game.pauseToggle());

    // Pause button
    pauseBtn.addEventListener("click", () => {
      if (UI.phase === "playing" || UI.phase === "paused") Game.pauseToggle();
    });

    // Sound toggle
    soundToggleBtn.addEventListener("click", () => {
      const aria = soundToggleBtn.getAttribute("aria-pressed");
      const current = aria === "true";
      Sound.setEnabled(!current);
    });

    // Keyboard
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space") {
        e.preventDefault();
        if (e.repeat) return;
        if (UI.phase === "paused") {
          Game.pauseToggle();
          return;
        }
        Game.jumpFromInput();
      }
      if (e.code === "KeyP") {
        e.preventDefault();
        if (e.repeat) return;
        if (UI.phase === "playing" || UI.phase === "paused") Game.pauseToggle();
      }
      if (e.code === "KeyK") {
        // Optional: quick character skin cycle.
        if (UI.phase === "start" || UI.phase === "gameover") {
          const next = ((Math.random() * 1000) | 0) % 3;
          Game.setSkin(next);
        }
      }
    });

    // Touch/click input
    const onJumpPointer = (e) => {
      // Prevent double-tap scroll.
      e.preventDefault();
      Game.jumpFromInput();
    };

    canvas.addEventListener("pointerdown", onJumpPointer, { passive: false });
  }

  // -----------------------------
  // Boot
  // -----------------------------
  function boot() {
    applyViewTransform();
    window.addEventListener("resize", () => applyViewTransform());

    Sound.setEnabled(true);
    installInput();
    Game.init();
    Game.loop();
  }

  boot();
})();

