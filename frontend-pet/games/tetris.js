(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.tetris = {
    id: "tetris",
    title: "Tetris",
    category: "arcade",
    description: "Clásico de bloques en Canvas a 60 FPS. Sora comenta tus líneas múltiples.",

    mount(container, bridge) {
      const COLS = 10;
      const ROWS = 20;
      const BLOCK = 20;
      const SHAPES = [
        { shape: [[1, 1, 1, 1]], color: "#38bdf8" }, // I
        { shape: [[1, 1], [1, 1]], color: "#facc15" }, // O
        { shape: [[0, 1, 0], [1, 1, 1]], color: "#a855f7" }, // T
        { shape: [[0, 1, 1], [1, 1, 0]], color: "#34d399" }, // S
        { shape: [[1, 1, 0], [0, 1, 1]], color: "#f87171" }, // Z
        { shape: [[1, 0, 0], [1, 1, 1]], color: "#60a5fa" }, // J
        { shape: [[0, 0, 1], [1, 1, 1]], color: "#fb923c" }, // L
      ];

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; align-items:center; gap:8px; width:100%;";

      const top = document.createElement("div");
      top.style.cssText = "display:flex; justify-content:space-between; align-items:center; width:100%; font-size:12px;";
      const infoEl = document.createElement("strong");
      const btnRestart = document.createElement("button");
      btnRestart.type = "button";
      btnRestart.className = "btn btn-sm btn-primary";
      btnRestart.textContent = "Reiniciar";
      top.append(infoEl, btnRestart);

      const stageRow = document.createElement("div");
      stageRow.style.cssText = "display:flex; gap:12px; align-items:flex-start; justify-content:center;";

      const canvas = document.createElement("canvas");
      canvas.width = COLS * BLOCK;
      canvas.height = ROWS * BLOCK;
      canvas.tabIndex = 0;
      canvas.style.cssText = "border-radius:10px; border:1px solid var(--border-strong); background:#0f172a; outline:none;";

      const side = document.createElement("div");
      side.style.cssText = "display:flex; flex-direction:column; gap:8px; align-items:center; font-size:11.5px; color:var(--text-muted);";
      const nextCanvas = document.createElement("canvas");
      nextCanvas.width = 80;
      nextCanvas.height = 80;
      nextCanvas.style.cssText = "border-radius:10px; border:1px solid var(--border-subtle); background:#0f172a;";
      const pad = document.createElement("div");
      pad.style.cssText = "display:grid; grid-template-columns:repeat(3, 32px); gap:4px;";
      [
        ["↻", () => rotatePiece()],
        ["↑", () => hardDrop()],
        ["↓", () => dropStep()],
        ["←", () => movePiece(-1)],
        ["·", () => {}],
        ["→", () => movePiece(1)],
      ].forEach(([lbl, fn]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-sm";
        b.textContent = lbl;
        b.style.padding = "4px 0";
        b.addEventListener("click", fn);
        pad.appendChild(b);
      });
      side.append(document.createTextNode("Siguiente"), nextCanvas, pad);

      stageRow.append(canvas, side);
      wrap.append(top, stageRow);
      container.appendChild(wrap);

      const ctx = canvas.getContext("2d");
      const nCtx = nextCanvas.getContext("2d");

      let grid = [];
      let current = null;
      let nextItem = null;
      let score = 0;
      let lines = 0;
      let gameOver = false;
      let started = false;
      let lastTick = 0;
      let rafId = 0;

      function randPiece() {
        const base = SHAPES[Math.floor(Math.random() * SHAPES.length)];
        return {
          shape: base.shape.map((r) => r.slice()),
          color: base.color,
          x: Math.floor((COLS - base.shape[0].length) / 2),
          y: 0,
        };
      }

      function collides(px, py, mat) {
        for (let r = 0; r < mat.length; r++) {
          for (let c = 0; c < mat[r].length; c++) {
            if (!mat[r][c]) continue;
            const nx = px + c;
            const ny = py + r;
            if (nx < 0 || nx >= COLS || ny >= ROWS) return true;
            if (ny >= 0 && grid[ny][nx]) return true;
          }
        }
        return false;
      }

      function spawnNext() {
        current = nextItem || randPiece();
        current.x = Math.floor((COLS - current.shape[0].length) / 2);
        current.y = 0;
        nextItem = randPiece();
        drawNext();
        if (collides(current.x, current.y, current.shape)) {
          gameOver = true;
          updateInfo();
          bridge?.recordScore?.("tetris", { winner: lines >= 12 ? "player" : "sora", score });
          bridge?.emit?.("tetris", "blunder", `Torre llena en Tetris con ${score} puntos y ${lines} líneas.`);
        }
      }

      function drawNext() {
        nCtx.fillStyle = "#0f172a";
        nCtx.fillRect(0, 0, 80, 80);
        if (!nextItem) return;
        const m = nextItem.shape;
        const sz = 16;
        const ox = Math.floor((80 - m[0].length * sz) / 2);
        const oy = Math.floor((80 - m.length * sz) / 2);
        nCtx.fillStyle = nextItem.color;
        for (let r = 0; r < m.length; r++) {
          for (let c = 0; c < m[r].length; c++) {
            if (m[r][c]) nCtx.fillRect(ox + c * sz + 1, oy + r * sz + 1, sz - 2, sz - 2);
          }
        }
      }

      function updateInfo() {
        infoEl.textContent = gameOver
          ? `Fin · ${score} pts (${lines} líneas)`
          : `Puntos: ${score} · Líneas: ${lines}`;
      }

      function resetGame() {
        grid = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
        score = 0;
        lines = 0;
        gameOver = false;
        started = false;
        nextItem = randPiece();
        spawnNext();
        updateInfo();
        canvas.focus();
      }

      function ensureStarted() {
        if (!started) {
          started = true;
          bridge?.emit?.("tetris", "game_start", "Acaban de empezar una partida de Tetris.");
        }
      }

      function movePiece(dx) {
        if (gameOver || !current) return;
        ensureStarted();
        if (!collides(current.x + dx, current.y, current.shape)) current.x += dx;
      }

      function rotatePiece() {
        if (gameOver || !current) return;
        ensureStarted();
        const rot = current.shape[0].map((_, idx) => current.shape.map((row) => row[idx]).reverse());
        for (const kick of [0, -1, 1, -2, 2]) {
          if (!collides(current.x + kick, current.y, rot)) {
            current.shape = rot;
            current.x += kick;
            return;
          }
        }
      }

      function lockPiece() {
        const m = current.shape;
        for (let r = 0; r < m.length; r++) {
          for (let c = 0; c < m[r].length; c++) {
            if (m[r][c] && current.y + r >= 0) {
              grid[current.y + r][current.x + c] = current.color;
            }
          }
        }
        let cleared = 0;
        for (let r = ROWS - 1; r >= 0; r--) {
          if (grid[r].every(Boolean)) {
            grid.splice(r, 1);
            grid.unshift(Array(COLS).fill(null));
            cleared++;
            r++;
          }
        }
        if (cleared > 0) {
          const prevLines = lines;
          lines += cleared;
          score += [0, 100, 300, 500, 800][cleared] || cleared * 200;
          if (prevLines < 15 && lines >= 15) {
            bridge?.recordScore?.("tetris", { winner: "player", score });
            bridge?.emit?.("tetris", "player_wins", `Superó ${lines} líneas en Tetris con ${score} puntos.`);
          } else if (cleared >= 2) {
            bridge?.emit?.("tetris", "big_combo", `Hizo un combo de ${cleared} líneas de golpe en Tetris.`);
          }
        }
        updateInfo();
        spawnNext();
      }

      function dropStep() {
        if (gameOver || !current) return;
        ensureStarted();
        if (!collides(current.x, current.y + 1, current.shape)) {
          current.y++;
        } else {
          lockPiece();
        }
      }

      function hardDrop() {
        if (gameOver || !current) return;
        ensureStarted();
        while (!collides(current.x, current.y + 1, current.shape)) current.y++;
        score += 4;
        lockPiece();
      }

      function draw(ts) {
        const interval = Math.max(150, 520 - Math.floor(lines / 3) * 35);
        if (ts - lastTick >= interval) {
          lastTick = ts;
          if (!gameOver && started) dropStep();
        }

        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        for (let r = 0; r < ROWS; r++) {
          for (let c = 0; c < COLS; c++) {
            if (grid[r][c]) {
              ctx.fillStyle = grid[r][c];
              ctx.fillRect(c * BLOCK + 1, r * BLOCK + 1, BLOCK - 2, BLOCK - 2);
            }
          }
        }

        if (current && !gameOver) {
          let gy = current.y;
          while (!collides(current.x, gy + 1, current.shape)) gy++;
          ctx.fillStyle = "rgba(255,255,255,0.14)";
          for (let r = 0; r < current.shape.length; r++) {
            for (let c = 0; c < current.shape[r].length; c++) {
              if (current.shape[r][c]) {
                ctx.fillRect((current.x + c) * BLOCK + 1, (gy + r) * BLOCK + 1, BLOCK - 2, BLOCK - 2);
              }
            }
          }
          ctx.fillStyle = current.color;
          for (let r = 0; r < current.shape.length; r++) {
            for (let c = 0; c < current.shape[r].length; c++) {
              if (current.shape[r][c]) {
                ctx.fillRect((current.x + c) * BLOCK + 1, (current.y + r) * BLOCK + 1, BLOCK - 2, BLOCK - 2);
              }
            }
          }
        }

        if (gameOver) {
          ctx.fillStyle = "rgba(15, 23, 42, 0.75)";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "#f8fafc";
          ctx.font = "bold 16px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`Fin · ${score} pts`, canvas.width / 2, canvas.height / 2);
        }
        rafId = requestAnimationFrame(draw);
      }

      function onKey(e) {
        const k = e.key.toLowerCase();
        if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
        if (k === "arrowleft" || k === "a") movePiece(-1);
        else if (k === "arrowright" || k === "d") movePiece(1);
        else if (k === "arrowdown" || k === "s") dropStep();
        else if (k === "arrowup" || k === "w") rotatePiece();
        else if (k === " ") hardDrop();
      }

      window.addEventListener("keydown", onKey);
      btnRestart.addEventListener("click", resetGame);
      resetGame();
      rafId = requestAnimationFrame(draw);

      return () => {
        cancelAnimationFrame(rafId);
        window.removeEventListener("keydown", onKey);
        container.innerHTML = "";
      };
    },
  };
})();
