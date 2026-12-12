(function () {
"use strict";
// ======== 基本設定 ========
var W = 960, H = 720, CELL = 24, COLS = W / CELL, ROWS = H / CELL;
var TOTAL = COLS * ROWS;
var MATCH_TIME = 60;

var canvas = document.getElementById("game");
var ctx = canvas.getContext("2d");
// 高解像度ディスプレイでもくっきり描く（論理座標は W×H のまま）
var DPR = Math.min(2, window.devicePixelRatio || 1);
canvas.width = W * DPR; canvas.height = H * DPR;
ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

// 塗り状態を描くオフスクリーン
var turfCanvas = document.createElement("canvas");
turfCanvas.width = W; turfCanvas.height = H;
var tctx = turfCanvas.getContext("2d");

var COLORS = {
  floor: ["#262842", "#2b2d4a"],
  you: "#19b8ff", youDark: "#0b7fd4",
  rival: "#ff7a1a", rivalDark: "#d14e00"
};

var grid, counts, player, rivals, particles, splatTexts;
var PAINTABLE = TOTAL;
var state = "ready"; // ready | count | play | over
var timeLeft = MATCH_TIME, lastTs = 0, hudTimer = 0;

// ======== 音（WebAudioの小さなシンセ） ========
var AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
  if (AC && AC.state === "suspended") AC.resume();
  return AC;
}
function blip(freq, dur, type, vol, slideTo) {
  var ac = audio(); if (!ac) return;
  var o = ac.createOscillator(), g = ac.createGain();
  o.type = type || "square"; o.frequency.value = freq;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ac.currentTime + dur);
  g.gain.setValueAtTime(vol || 0.05, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
  o.connect(g); g.connect(ac.destination);
  o.start(); o.stop(ac.currentTime + dur);
}
function noiseBurst(dur, vol) {
  var ac = audio(); if (!ac) return;
  var len = Math.floor(ac.sampleRate * dur);
  var buf = ac.createBuffer(1, len, ac.sampleRate);
  var d = buf.getChannelData(0);
  for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  var src = ac.createBufferSource(); src.buffer = buf;
  var f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 900;
  var g = ac.createGain(); g.gain.value = vol || 0.06;
  src.connect(f); f.connect(g); g.connect(ac.destination);
  src.start();
}

// ======== 塗り ========
function cellAt(x, y) {
  var cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return -2;
  return grid[cy * COLS + cx];
}
function drawSplat(cx, cy, team) {
  var x = cx * CELL + CELL / 2, y = cy * CELL + CELL / 2;
  tctx.fillStyle = team === 0 ? COLORS.you : COLORS.rival;
  // セルを少しはみ出させて有機的な形に
  tctx.beginPath();
  tctx.arc(x, y, CELL * 0.72, 0, Math.PI * 2);
  tctx.fill();
  tctx.beginPath();
  tctx.arc(x + (Math.random() * 10 - 5), y + (Math.random() * 10 - 5), CELL * 0.4, 0, Math.PI * 2);
  tctx.fill();
}
function paint(x, y, r, team) {
  var minCx = Math.max(0, Math.floor((x - r) / CELL)), maxCx = Math.min(COLS - 1, Math.floor((x + r) / CELL));
  var minCy = Math.max(0, Math.floor((y - r) / CELL)), maxCy = Math.min(ROWS - 1, Math.floor((y + r) / CELL));
  for (var cy = minCy; cy <= maxCy; cy++) {
    for (var cx = minCx; cx <= maxCx; cx++) {
      var px = cx * CELL + CELL / 2, py = cy * CELL + CELL / 2;
      var d = Math.hypot(px - x, py - y);
      if (d < r * (0.75 + Math.random() * 0.35)) {
        var idx = cy * COLS + cx;
        if (grid[idx] === -3) continue;
        if (grid[idx] !== team) {
          if (grid[idx] === 0) counts[0]--; else if (grid[idx] === 1) counts[1]--;
          grid[idx] = team; counts[team]++;
          drawSplat(cx, cy, team);
        }
      }
    }
  }
}
function burstParticles(x, y, team, n, power) {
  var col = team === 0 ? COLORS.you : COLORS.rival;
  for (var i = 0; i < n; i++) {
    var a = Math.random() * Math.PI * 2, sp = (0.4 + Math.random() * 0.6) * (power || 160);
    particles.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, life: 0.45 + Math.random() * 0.3, t: 0, r: 3 + Math.random() * 5, col: col });
  }
}

// ======== キャラ ========
function makeFighter(x, y, team, isPlayer) {
  return {
    x: x, y: y, homeX: x, homeY: y, team: team, isPlayer: !!isPlayer,
    dirX: team === 0 ? 1 : -1, dirY: 0, hp: 100, ink: 100,
    fireCd: 0, sinceShot: 9, outOfInk: false, dead: 0, aiT: 0, tx: x, ty: y, swim: false, moving: false
  };
}
function resetMatch() {
  grid = new Int8Array(TOTAL).fill(-1);
  counts = [0, 0];
  // ブロックの下のセルは塗れない（-3）
  PAINTABLE = TOTAL;
  BLOCKS.forEach(function (b) {
    for (var by = 0; by < ROWS; by++) for (var bx = 0; bx < COLS; bx++) {
      var px = bx * CELL + CELL / 2, py = by * CELL + CELL / 2;
      if (px > b.x && px < b.x + b.w && py > b.y && py < b.y + b.h) {
        var bi = by * COLS + bx;
        if (grid[bi] !== -3) { grid[bi] = -3; PAINTABLE--; }
      }
    }
  });
  particles = []; splatTexts = [];
  // 床を描く
  tctx.fillStyle = COLORS.floor[0]; tctx.fillRect(0, 0, W, H);
  tctx.fillStyle = COLORS.floor[1];
  for (var cy = 0; cy < ROWS; cy++) for (var cx = 0; cx < COLS; cx++)
    if ((cx + cy) % 2 === 0) tctx.fillRect(cx * CELL, cy * CELL, CELL, CELL);
  player = makeFighter(110, H - 110, 0, true);
  rivals = [makeFighter(W - 110, 110, 1), makeFighter(W - 110, H - 110, 1)];
  paint(player.x, player.y, 100, 0);
  rivals.forEach(function (r) { paint(r.x, r.y, 72, 1); });
  timeLeft = MATCH_TIME;
  updateHUD();
}
// 塗れないブロック。セルは resetMatch で -3、移動判定は inBlock
var BLOCKS = [
  { x: 420, y: 90, w: 120, h: 48 }, { x: 420, y: H - 138, w: 120, h: 48 },
  { x: 90, y: 300, w: 48, h: 120 }, { x: W - 138, y: 300, w: 48, h: 120 },
  { x: 440, y: 320, w: 80, h: 80 }
];
function inBlock(x, y) {
  for (var i = 0; i < BLOCKS.length; i++) {
    var b = BLOCKS[i];
    if (x > b.x - 14 && x < b.x + b.w + 14 && y > b.y - 14 && y < b.y + b.h + 14) return true;
  }
  return false;
}
function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

// ======== 入力 ========
var keys = {};
var pointer = { active: false, x: 0, y: 0 };
var swimTouch = false;
window.addEventListener("keydown", function (e) {
  keys[e.key.toLowerCase()] = true;
  if ((e.key === "Enter" || e.key === " ") && !e.repeat && (state === "ready" || state === "over")) {
    e.preventDefault(); startMatch(); return;
  }
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].indexOf(e.key.toLowerCase()) >= 0) e.preventDefault();
});
window.addEventListener("keyup", function (e) { keys[e.key.toLowerCase()] = false; });
// フォーカスが外れたらキー押しっぱなし状態を解除
window.addEventListener("blur", function () { keys = {}; pointer.active = false; swimOff(); });
function canvasPos(e) {
  var r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
canvas.addEventListener("pointerdown", function (e) { var p = canvasPos(e); pointer.active = true; pointer.x = p.x; pointer.y = p.y; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", function (e) { if (!pointer.active) return; var p = canvasPos(e); pointer.x = p.x; pointer.y = p.y; });
canvas.addEventListener("pointerup", function () { pointer.active = false; });
canvas.addEventListener("pointercancel", function () { pointer.active = false; });
var swimBtn = document.getElementById("swimBtn");
function swimOn(e) { e.preventDefault(); swimTouch = true; swimBtn.classList.add("on"); }
function swimOff() { swimTouch = false; swimBtn.classList.remove("on"); }
swimBtn.addEventListener("pointerdown", swimOn);
swimBtn.addEventListener("pointerup", swimOff);
swimBtn.addEventListener("pointerleave", swimOff);
swimBtn.addEventListener("pointercancel", swimOff);

// ======== ゲームロジック ========
function nearestFoe(f) {
  var list = f.team === 0 ? rivals : [player];
  var best = null, bd = 1e9;
  list.forEach(function (o) {
    if (o.dead > 0) return;
    var d = Math.hypot(o.x - f.x, o.y - f.y);
    if (d < bd) { bd = d; best = o; }
  });
  return { foe: best, dist: bd };
}
var INK_COST_PLAYER = 0, INK_COST_RIVAL = 2.0, INK_RESUME = 30;
function shoot(f, dt, wantFire) {
  f.fireCd -= dt;
  f.sinceShot += dt;
  var cost = f.isPlayer ? INK_COST_PLAYER : INK_COST_RIVAL;
  if (f.outOfInk && f.ink >= INK_RESUME) f.outOfInk = false;
  if (!wantFire || f.swim || f.outOfInk || f.fireCd > 0) return;
  if (f.ink < cost) { f.outOfInk = true; return; }
  f.fireCd = f.isPlayer ? 0.085 : 0.22;
  f.ink -= cost;
  f.sinceShot = 0;
  var range = f.isPlayer ? 84 : 74;
  var px = f.x + f.dirX * range, py = f.y + f.dirY * range;
  paint(px, py, f.isPlayer ? 36 : 31, f.team);
  burstParticles(px, py, f.team, 3, 120);
  if (Math.random() < 0.35) noiseBurst(0.05, f.isPlayer ? 0.05 : 0.02);
  // ヒット判定
  var targets = f.team === 0 ? rivals : [player];
  targets.forEach(function (o) {
    if (o.dead > 0) return;
    if (Math.hypot(o.x - px, o.y - py) < (o.isPlayer ? 48 : 82)) { // 相手の当たり判定を大きめに
      o.hp -= f.isPlayer ? 36 : 20;
      burstParticles(o.x, o.y, f.team, 6, 180);
      if (o.hp <= 0) splat(o, f.team);
    }
  });
}
function splat(victim, byTeam) {
  victim.dead = 2.6;
  paint(victim.x, victim.y, 78, byTeam);
  burstParticles(victim.x, victim.y, byTeam, 34, 300);
  splatTexts.push({ x: victim.x, y: victim.y - 30, t: 0, txt: victim.team === 0 ? "やられた！" : "タオした！" });
  blip(victim.team === 0 ? 300 : 700, 0.35, "square", 0.07, victim.team === 0 ? 60 : 1400);
}
function moveFighter(f, mx, my, dt) {
  var len = Math.hypot(mx, my);
  f.moving = len > 0.12;
  if (f.moving) { f.dirX = mx / (len || 1); f.dirY = my / (len || 1); }
  var onOwn = cellAt(f.x, f.y) === f.team;
  f.swim = f.wantSwim && onOwn;
  var speed = f.isPlayer ? 235 : 172;
  if (f.swim) speed *= 1.5;
  if (!onOwn && cellAt(f.x, f.y) === (f.team === 0 ? 1 : 0)) speed *= 0.62; // 相手インクは重い
  var nx = f.x + f.dirX * speed * dt * (f.moving ? 1 : 0);
  var ny = f.y + f.dirY * speed * dt * (f.moving ? 1 : 0);
  if (!inBlock(nx, f.y)) f.x = Math.max(18, Math.min(W - 18, nx));
  if (!inBlock(f.x, ny)) f.y = Math.max(18, Math.min(H - 18, ny));
  // インク回復
  var refill = f.swim ? 70 : (f.sinceShot > 0.3 ? 28 : 0);
  f.ink = Math.min(100, f.ink + refill * dt);
}
function updatePlayer(dt) {
  var mx = 0, my = 0;
  if (keys["w"] || keys["arrowup"]) my -= 1;
  if (keys["s"] || keys["arrowdown"]) my += 1;
  if (keys["a"] || keys["arrowleft"]) mx -= 1;
  if (keys["d"] || keys["arrowright"]) mx += 1;
  if (mx === 0 && my === 0 && pointer.active) {
    var dx = pointer.x - player.x, dy = pointer.y - player.y;
    if (Math.hypot(dx, dy) > 14) { mx = dx; my = dy; }
  }
  player.wantSwim = !!(keys["shift"] || swimTouch);
  moveFighter(player, mx, my, dt);
  // 狙い：動いていない時は一番近い相手の方向
  var fire = player.moving;
  if (!player.moving) {
    var n = nearestFoe(player);
    if (n.foe && n.dist < 300) {
      player.dirX = (n.foe.x - player.x) / n.dist; player.dirY = (n.foe.y - player.y) / n.dist;
      fire = true;
    }
  }
  shoot(player, dt, fire);
}
function updateRival(r, dt) {
  r.aiT -= dt;
  if (r.aiT <= 0) {
    r.aiT = 0.9 + Math.random() * 0.8;
    // 自分色でない場所を探す
    for (var i = 0; i < 6; i++) {
      var tx = 40 + Math.random() * (W - 80), ty = 40 + Math.random() * (H - 80);
      if (inBlock(tx, ty)) continue;
      var own = 0, tot = 0;
      for (var a = -2; a <= 2; a++) for (var b = -2; b <= 2; b++) {
        var c = cellAt(tx + a * CELL, ty + b * CELL);
        if (c >= 0) { tot++; if (c === 1) own++; }
      }
      r.tx = tx; r.ty = ty;
      if (tot === 0 || own / tot < 0.5) break;
    }
    // たまにプレイヤーを狙う
    if (Math.random() < 0.18 && player.dead <= 0) { r.tx = player.x; r.ty = player.y; }
  }
  var dx = r.tx - r.x, dy = r.ty - r.y;
  var d = Math.hypot(dx, dy);
  var mx = 0, my = 0;
  if (d > 26) { mx = dx / d; my = dy / d; }
  r.wantSwim = r.outOfInk && cellAt(r.x, r.y) === 1;
  moveFighter(r, mx, my, dt);
  // 狙い：プレイヤーが近ければそちら
  if (player.dead <= 0) {
    var pd = Math.hypot(player.x - r.x, player.y - r.y);
    if (pd < 200) { r.dirX = (player.x - r.x) / pd; r.dirY = (player.y - r.y) / pd; }
  }
  shoot(r, dt, r.moving || pd < 200);
}
function step(dt) {
  if (player.dead > 0) {
    player.dead -= dt;
    if (player.dead <= 0) { player.x = player.homeX; player.y = player.homeY; player.hp = 100; player.ink = 100; player.outOfInk = false; }
  } else updatePlayer(dt);
  rivals.forEach(function (r) {
    if (r.dead > 0) {
      r.dead -= dt;
      if (r.dead <= 0) { r.x = r.homeX; r.y = r.homeY; r.hp = 100; r.ink = 100; r.outOfInk = false; }
    } else updateRival(r, dt);
  });
  // パーティクル
  for (var i = particles.length - 1; i >= 0; i--) {
    var p = particles[i]; p.t += dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 500 * dt;
    if (p.t > p.life) particles.splice(i, 1);
  }
  for (var j = splatTexts.length - 1; j >= 0; j--) {
    splatTexts[j].t += dt; splatTexts[j].y -= 34 * dt;
    if (splatTexts[j].t > 1.1) splatTexts.splice(j, 1);
  }
  timeLeft -= dt;
  if (timeLeft <= 0) { timeLeft = 0; finish(); }
}

// ======== 描画 ========
function drawFighter(f) {
  if (f.dead > 0) return;
  var col = f.team === 0 ? COLORS.you : COLORS.rival;
  var dark = f.team === 0 ? COLORS.youDark : COLORS.rivalDark;
  ctx.save();
  ctx.translate(f.x, f.y);
  // 影
  ctx.fillStyle = "rgba(0,0,0,.3)";
  ctx.beginPath(); ctx.ellipse(0, 14, 15, 6, 0, 0, Math.PI * 2); ctx.fill();
  if (f.swim) {
    // イカ姿：しずく型
    ctx.rotate(Math.atan2(f.dirY, f.dirX) + Math.PI / 2);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.quadraticCurveTo(13, 2, 9, 14);
    ctx.quadraticCurveTo(0, 19, -9, 14);
    ctx.quadraticCurveTo(-13, 2, 0, -18);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(-4.5, -3, 3.1, 0, Math.PI * 2); ctx.arc(4.5, -3, 3.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#14142a";
    ctx.beginPath(); ctx.arc(-4.5, -3, 1.6, 0, Math.PI * 2); ctx.arc(4.5, -3, 1.6, 0, Math.PI * 2); ctx.fill();
  } else {
    // 銃（シューター）
    ctx.save();
    ctx.rotate(Math.atan2(f.dirY, f.dirX));
    ctx.fillStyle = "#e8eaf6";
    roundRect(ctx, 6, -4, 24, 8, 4); ctx.fill();
    ctx.fillStyle = dark;
    roundRect(ctx, 24, -3, 9, 6, 3); ctx.fill();
    ctx.restore();
    // 体
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.fill();
    // ゲソ（髪）
    ctx.fillStyle = dark;
    ctx.beginPath(); ctx.arc(-6, -11, 5, 0, Math.PI * 2); ctx.arc(0, -14, 5.5, 0, Math.PI * 2); ctx.arc(6, -11, 5, 0, Math.PI * 2); ctx.fill();
    // 目
    var ex = f.dirX * 3, ey = f.dirY * 2;
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(-5 + ex, -1 + ey, 4.4, 0, Math.PI * 2); ctx.arc(5 + ex, -1 + ey, 4.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#14142a";
    ctx.beginPath(); ctx.arc(-5 + ex * 1.5, -1 + ey * 1.5, 2.2, 0, Math.PI * 2); ctx.arc(5 + ex * 1.5, -1 + ey * 1.5, 2.2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  // HPバー（傷ついた時だけ）
  if (f.hp < 100) {
    ctx.fillStyle = "rgba(0,0,0,.45)"; ctx.fillRect(f.x - 16, f.y - 30, 32, 5);
    ctx.fillStyle = f.team === 0 ? COLORS.you : COLORS.rival;
    ctx.fillRect(f.x - 16, f.y - 30, 32 * Math.max(0, f.hp) / 100, 5);
  }
}
function drawRespawn() {
  if (player.dead <= 0) return;
  ctx.fillStyle = "rgba(9,10,26,.45)"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#fff"; ctx.font = "800 44px 'M PLUS Rounded 1c', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("タオされた… " + Math.ceil(player.dead), W / 2, H / 2);
}
function render() {
  ctx.drawImage(turfCanvas, 0, 0, W, H);
  // ブロックは塗りの上に描き直す（インクが乗らない見た目に）
  drawBlocksOn(ctx);
  particles.forEach(function (p) {
    ctx.globalAlpha = 1 - p.t / p.life;
    ctx.fillStyle = p.col;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  });
  ctx.globalAlpha = 1;
  rivals.forEach(drawFighter);
  drawFighter(player);
  splatTexts.forEach(function (s) {
    ctx.globalAlpha = Math.max(0, 1 - s.t / 1.1);
    ctx.font = "800 30px 'M PLUS Rounded 1c', sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 6; ctx.strokeStyle = "rgba(10,10,25,.7)";
    ctx.strokeText(s.txt, s.x, s.y);
    ctx.fillStyle = "#fff"; ctx.fillText(s.txt, s.x, s.y);
    ctx.globalAlpha = 1;
  });
  drawRespawn();
}
function drawBlocksOn(c) {
  BLOCKS.forEach(function (b) {
    c.fillStyle = "#3a3d63";
    roundRect(c, b.x, b.y, b.w, b.h, 10); c.fill();
    c.fillStyle = "#494d7d";
    roundRect(c, b.x + 5, b.y + 5, b.w - 10, b.h - 10, 7); c.fill();
    c.fillStyle = "rgba(255,255,255,.25)";
    c.beginPath(); c.arc(b.x + 16, b.y + 16, 3, 0, Math.PI * 2); c.arc(b.x + b.w - 16, b.y + 16, 3, 0, Math.PI * 2);
    c.arc(b.x + 16, b.y + b.h - 16, 3, 0, Math.PI * 2); c.arc(b.x + b.w - 16, b.y + b.h - 16, 3, 0, Math.PI * 2); c.fill();
  });
}

// ======== HUD ========
var el = function (id) { return document.getElementById(id); };
function updateHUD() {
  var py = counts[0] / PAINTABLE * 100, pr = counts[1] / PAINTABLE * 100;
  el("pctYou").textContent = py.toFixed(1) + "%";
  el("pctRival").textContent = pr.toFixed(1) + "%";
  el("barYou").style.width = py + "%";
  el("barRival").style.width = pr + "%";
  var t = Math.ceil(timeLeft);
  el("timer").textContent = Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
  el("timer").classList.toggle("low", state === "play" && timeLeft <= 10);
  el("inkfill").style.width = player.ink + "%";
  el("inkbar").classList.toggle("empty", player.outOfInk);
  el("inkmsg").textContent = player.outOfInk ? "インク切れ！ 自分のインクでイカダッシュすると早く回復" : "";
}

// ======== 進行 ========
function loop(ts) {
  var dt = Math.min(0.05, (ts - lastTs) / 1000 || 0);
  lastTs = ts;
  if (state === "play") {
    step(dt);
    hudTimer += dt;
    if (hudTimer > 0.12) { hudTimer = 0; updateHUD(); }
  }
  render();
  requestAnimationFrame(loop);
}
function showCount(txt) {
  var c = el("count");
  c.textContent = txt;
  c.classList.remove("pop"); void c.offsetWidth; c.classList.add("pop");
}
function startMatch() {
  audio();
  el("startOverlay").hidden = true;
  el("resultOverlay").hidden = true;
  resetMatch();
  state = "count";
  var c = el("count");
  c.hidden = false;
  var seq = ["3", "2", "1", "GO!"];
  var i = 0;
  blip(440, 0.12, "square", 0.06);
  showCount(seq[0]);
  var iv = setInterval(function () {
    i++;
    if (i < seq.length) {
      showCount(seq[i]);
      blip(seq[i] === "GO!" ? 880 : 440, 0.12, "square", 0.06);
    } else {
      clearInterval(iv);
      c.hidden = true;
      state = "play";
    }
  }, 620);
}
function finish() {
  state = "over";
  updateHUD();
  var py = counts[0] / PAINTABLE * 100, pr = counts[1] / PAINTABLE * 100;
  var win = py > pr, draw = py === pr;
  el("finalYou").textContent = py.toFixed(1) + "%";
  el("finalRival").textContent = pr.toFixed(1) + "%";
  var title = el("resultTitle");
  title.textContent = win ? "WIN!" : (py === pr ? "DRAW" : "LOSE…");
  title.className = "big-result " + (win ? "win" : draw ? "draw" : "lose");
  el("resultMsg").textContent = win
    ? "やったね！キミのインクでステージが染まった！"
    : draw ? "まったくの互角！もう一戦で決着をつけよう。"
    : "あと少し！自分のインクの上でイカダッシュして、すばやく塗り広げよう。";
  el("resultOverlay").hidden = false;
  el("againBtn").focus({ preventScroll: true });
  if (win) { blip(523, .12, "square", .06); setTimeout(function () { blip(659, .12, "square", .06); }, 130); setTimeout(function () { blip(784, .25, "square", .06); }, 260); }
  else blip(320, .4, "square", .06, 110);
}
el("startBtn").addEventListener("click", startMatch);
el("againBtn").addEventListener("click", startMatch);

resetMatch();
requestAnimationFrame(loop);
})();
