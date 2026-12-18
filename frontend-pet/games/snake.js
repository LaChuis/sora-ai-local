(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.snake = {
    id: "snake",
    title: "Serpiente (Snake)",
    category: "arcade",
    description: "Clásico arcade a 60 FPS en Canvas. Sora comenta tus rachas y choques.",

    mount(container, bridge, opts = {}) {
      const compact = Boolean(opts.compact);
      const gridSize = 16;
      const pxSize = compact ? 240 : 304;
      const cell = pxSize / gridSize;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; align-items:center; gap:8px; width:100%;";

      const top = document.createElement("div");
      top.style.cssText = "display:flex; justify-content:space-between; align-items:center; width:100%; font-size:12px;";
      const scoreEl = document.createElement("strong");
      const btnRestart = document.createElement("button");
      btnRestart.type = "button";
      btnRestart.className = "btn btn-sm btn-primary";
      btnRestart.textContent = "Reiniciar";
      top.append(scoreEl, btnRestart);

      const canvas = document.createElement("canvas");
      canvas.width = pxSize;
      canvas.height = pxSize;
      canvas.tabIndex = 0;
      canvas.style.cssText = "border-radius:12px; border:1px solid var(--border-strong); background:#0f172a; outline:none; max-width:100%;";

      const pad = document.createElement("div");
      pad.style.cssText = "display:flex; gap:6px;";
      [
        ["↑", 0, -1],
        ["↓", 0, 1],
        ["←", -1, 0],
        ["→", 1, 0],
      ].forEach(([lbl, dx, dy]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-sm";
        b.textContent = lbl;
        b.addEventListener("click", () => queueDir(dx, dy));
        pad.appendChild(b);
      });

      wrap.append(top, canvas, pad);
      container.appendChild(wrap);
      const ctx = canvas.getContext("2d");

      let snake = [];
      let dir = { x: 1, y: 0 };
      let nextDir = { x: 1, y: 0 };
      let food = { x: 10, y: 8 };
      let score = 0;
      let alive = true;
      let started = false;
      let lastStep = 0;
      let rafId = 0;

      function spawnFood() {
        while (true) {
          const fx = Math.floor(Math.random() * gridSize);
          const fy = Math.floor(Math.random() * gridSize);
          if (!snake.some((s) => s.x === fx && s.y === fy)) {
            food = { x: fx, y: fy };
            break;
          }
        }
      }

      function resetGame() {
        snake = [{ x: 6, y: 8 }, { x: 5, y: 8 }, { x: 4, y: 8 }];
        dir = { x: 1, y: 0 };
        nextDir = { x: 1, y: 0 };
        score = 0;
        alive = true;
        started = false;
        spawnFood();
        scoreEl.textContent = "Puntos: 0 (usa flechas o WASD)";
        canvas.focus();
      }

      function queueDir(dx, dy) {
        if (!alive) return;
        if (dx === -dir.x && dy === -dir.y) return;
        nextDir = { x: dx, y: dy };
        if (!started) {
          started = true;
          bridge?.emit?.("snake", "game_start", "Acaban de iniciar una partida de Serpiente.");
        }
      }

      function step() {
        if (!alive || !started) return;
        dir = nextDir;
        const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
        if (
          head.x < 0 ||
          head.x >= gridSize ||
          head.y < 0 ||
          head.y >= gridSize ||
          snake.some((s) => s.x === head.x && s.y === head.y)
        ) {
          alive = false;
          scoreEl.textContent = `Choque · Puntos: ${score}`;
          bridge?.recordScore?.("snake", { winner: score >= 150 ? "player" : "sora", score });
          bridge?.emit?.("snake", "blunder", `El usuario chocó en Snake con ${score} puntos.`);
          return;
        }

        snake.unshift(head);
        if (head.x === food.x && head.y === food.y) {
          score += 10;
          scoreEl.textContent = `Puntos: ${score}`;
          spawnFood();
          if (score >= 150 && score === 150) {
            bridge?.recordScore?.("snake", { winner: "player", score });
            bridge?.emit?.("snake", "player_wins", `Alcanzó ${score} puntos en Snake.`);
          } else if (score % 50 === 0) {
            bridge?.emit?.("snake", "big_combo", `Lleva una racha de ${score} puntos en Snake.`);
          }
        } else {
          snake.pop();
        }
      }

      function draw(ts) {
        if (ts - lastStep >= 125) {
          lastStep = ts;
          step();
        }
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, pxSize, pxSize);

        ctx.fillStyle = "#f472b6";
        ctx.beginPath();
        ctx.arc(food.x * cell + cell / 2, food.y * cell + cell / 2, cell * 0.36, 0, Math.PI * 2);
        ctx.fill();

        snake.forEach((seg, idx) => {
          ctx.fillStyle = idx === 0 ? "#38bdf8" : "#818cf8";
          ctx.fillRect(seg.x * cell + 2, seg.y * cell + 2, cell - 4, cell - 4);
        });

        if (!alive) {
          ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
          ctx.fillRect(0, 0, pxSize, pxSize);
          ctx.fillStyle = "#f8fafc";
          ctx.font = "bold 16px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`Fin · ${score} pts`, pxSize / 2, pxSize / 2);
        }
        rafId = requestAnimationFrame(draw);
      }

      function onKey(e) {
        const k = e.key.toLowerCase();
        if (["arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) e.preventDefault();
        if (k === "arrowup" || k === "w") queueDir(0, -1);
        else if (k === "arrowdown" || k === "s") queueDir(0, 1);
        else if (k === "arrowleft" || k === "a") queueDir(-1, 0);
        else if (k === "arrowright" || k === "d") queueDir(1, 0);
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
