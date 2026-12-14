(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.minesweeper = {
    id: "minesweeper",
    title: "Buscaminas",
    category: "arcade",
    description: "Despeja el tablero sin pisar minas. Sora reacciona a tus rachas y tropiezos.",

    mount(container, bridge, opts = {}) {
      const compact = Boolean(opts.compact);
      let rows = compact ? 8 : 9;
      let cols = compact ? 8 : 9;
      let totalMines = compact ? 10 : 12;
      let board = [];
      let revealed = [];
      let flagged = [];
      let started = false;
      let gameOver = false;
      let moves = 0;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; align-items:center; gap:10px; width:100%;";

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex; justify-content:space-between; align-items:center; gap:8px; width:100%; font-size:12px;";
      const infoEl = document.createElement("span");
      const diffSel = document.createElement("select");
      diffSel.innerHTML = `<option value="easy">8x8 (10 minas)</option><option value="med" ${compact ? "" : "selected"}>9x9 (12 minas)</option><option value="hard">10x10 (18 minas)</option>`;
      const btnReset = document.createElement("button");
      btnReset.type = "button";
      btnReset.className = "btn btn-sm btn-primary";
      btnReset.textContent = "Reiniciar";
      bar.append(infoEl, diffSel, btnReset);

      const gridEl = document.createElement("div");
      wrap.append(bar, gridEl);
      container.appendChild(wrap);

      const DIRS = [-1, 0, 1];
      const NUM_COLORS = {
        1: "#60a5fa",
        2: "#34d399",
        3: "#f87171",
        4: "#a78bfa",
        5: "#fbbf24",
        6: "#2dd4bf",
      };

      function updateInfo() {
        const flagsUsed = flagged.flat().filter(Boolean).length;
        infoEl.textContent = `Minas: ${Math.max(0, totalMines - flagsUsed)} · Clics: ${moves}`;
      }

      function initBoard() {
        started = false;
        gameOver = false;
        moves = 0;
        board = Array.from({ length: rows }, () => Array(cols).fill(0));
        revealed = Array.from({ length: rows }, () => Array(cols).fill(false));
        flagged = Array.from({ length: rows }, () => Array(cols).fill(false));
        gridEl.style.cssText = `display:grid; grid-template-columns:repeat(${cols}, ${compact ? 26 : 30}px); gap:3px; user-select:none;`;
        updateInfo();
        renderGrid();
      }

      function placeMines(safeR, safeC) {
        let placed = 0;
        while (placed < totalMines) {
          const r = Math.floor(Math.random() * rows);
          const c = Math.floor(Math.random() * cols);
          if (board[r][c] === -1 || (Math.abs(r - safeR) <= 1 && Math.abs(c - safeC) <= 1)) continue;
          board[r][c] = -1;
          placed++;
        }
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            if (board[r][c] === -1) continue;
            let cnt = 0;
            for (const dr of DIRS) {
              for (const dc of DIRS) {
                const nr = r + dr;
                const nc = c + dc;
                if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && board[nr][nc] === -1) cnt++;
              }
            }
            board[r][c] = cnt;
          }
        }
      }

      function revealCell(startR, startC) {
        if (gameOver || flagged[startR][startC] || revealed[startR][startC]) return;
        moves++;
        if (!started) {
          started = true;
          placeMines(startR, startC);
          bridge?.emit?.("minesweeper", "game_start", "Acaban de iniciar una partida de Buscaminas.");
        }

        if (board[startR][startC] === -1) {
          gameOver = true;
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              if (board[r][c] === -1) revealed[r][c] = true;
            }
          }
          renderGrid();
          updateInfo();
          bridge?.recordScore?.("minesweeper", { winner: "sora", score: moves });
          bridge?.emit?.("minesweeper", "mine_exploded", `El usuario pisó una mina en el movimiento ${moves}.`);
          return;
        }

        const queue = [[startR, startC]];
        let newlyRevealed = 0;
        while (queue.length) {
          const [r, c] = queue.shift();
          if (revealed[r][c] || flagged[r][c]) continue;
          revealed[r][c] = true;
          newlyRevealed++;
          if (board[r][c] === 0) {
            for (const dr of DIRS) {
              for (const dc of DIRS) {
                const nr = r + dr;
                const nc = c + dc;
                if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !revealed[nr][nc]) {
                  queue.push([nr, nc]);
                }
              }
            }
          }
        }

        let safeLeft = 0;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            if (board[r][c] !== -1 && !revealed[r][c]) safeLeft++;
          }
        }

        renderGrid();
        updateInfo();

        if (safeLeft === 0) {
          gameOver = true;
          infoEl.textContent = `¡Victoria en ${moves} clics!`;
          bridge?.recordScore?.("minesweeper", { winner: "player", score: Math.max(10, 200 - moves * 2) });
          bridge?.emit?.("minesweeper", "player_wins", `Despejó todo el Buscaminas en ${moves} clics.`);
        } else if (newlyRevealed >= 14) {
          bridge?.emit?.("minesweeper", "big_combo", `Despejó ${newlyRevealed} casillas de un solo clic.`);
        }
      }

      function renderGrid() {
        gridEl.innerHTML = "";
        const cellPx = compact ? 26 : 30;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const btn = document.createElement("button");
            btn.type = "button";
            const isRev = revealed[r][c];
            const isFlag = flagged[r][c];
            const val = board[r][c];
            btn.style.cssText = `width:${cellPx}px;height:${cellPx}px;border-radius:6px;border:1px solid var(--border-subtle);font-weight:800;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;`;
            if (isRev) {
              btn.style.background = val === -1 ? "rgba(239,68,68,0.28)" : "var(--bg-card)";
              btn.textContent = val === -1 ? "💣" : val > 0 ? String(val) : "";
              if (val > 0 && NUM_COLORS[val]) btn.style.color = NUM_COLORS[val];
            } else {
              btn.style.background = "var(--bg-input)";
              btn.textContent = isFlag ? "🚩" : "";
            }
            btn.addEventListener("click", () => revealCell(r, c));
            btn.addEventListener("contextmenu", (e) => {
              e.preventDefault();
              if (gameOver || revealed[r][c]) return;
              flagged[r][c] = !flagged[r][c];
              renderGrid();
              updateInfo();
            });
            gridEl.appendChild(btn);
          }
        }
      }

      diffSel.addEventListener("change", () => {
        const v = diffSel.value;
        if (v === "easy") { rows = 8; cols = 8; totalMines = 10; }
        else if (v === "hard") { rows = 10; cols = 10; totalMines = 18; }
        else { rows = 9; cols = 9; totalMines = 12; }
        initBoard();
      });
      btnReset.addEventListener("click", initBoard);
      initBoard();

      return () => {
        container.innerHTML = "";
      };
    },
  };
})();
