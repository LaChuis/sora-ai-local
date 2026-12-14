(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.connect4 = {
    id: "connect4",
    title: "Conecta 4",
    category: "duel",
    description: "Duelo 1v1 contra Sora. Ella calcula su jugada al instante sin gastar LLM.",

    mount(container, bridge) {
      const ROWS = 6;
      const COLS = 7;
      const PLAYER = 1;
      const SORA = 2;

      let board = [];
      let turn = PLAYER;
      let gameOver = false;
      let started = false;
      let aiTimer = null;
      let destroyed = false;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; align-items:center; gap:10px; width:100%;";

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex; justify-content:space-between; align-items:center; width:100%; font-size:12px;";
      const statusEl = document.createElement("strong");
      const btnReset = document.createElement("button");
      btnReset.type = "button";
      btnReset.className = "btn btn-sm btn-primary";
      btnReset.textContent = "Nueva partida";
      bar.append(statusEl, btnReset);

      const gridEl = document.createElement("div");
      gridEl.style.cssText = `display:grid; grid-template-columns:repeat(${COLS}, 42px); gap:6px; padding:10px; border-radius:14px; background:#1e293b; border:1px solid var(--border-strong);`;

      wrap.append(bar, gridEl);
      container.appendChild(wrap);

      function cloneBoard(b) {
        return b.map((r) => r.slice());
      }

      function dropRow(b, col) {
        for (let r = ROWS - 1; r >= 0; r--) {
          if (b[r][col] === 0) return r;
        }
        return -1;
      }

      function checkWin(b, who) {
        for (let r = 0; r < ROWS; r++) {
          for (let c = 0; c < COLS; c++) {
            if (c + 3 < COLS && b[r][c] === who && b[r][c + 1] === who && b[r][c + 2] === who && b[r][c + 3] === who) return true;
            if (r + 3 < ROWS && b[r][c] === who && b[r + 1][c] === who && b[r + 2][c] === who && b[r + 3][c] === who) return true;
            if (r + 3 < ROWS && c + 3 < COLS && b[r][c] === who && b[r + 1][c + 1] === who && b[r + 2][c + 2] === who && b[r + 3][c + 3] === who) return true;
            if (r - 3 >= 0 && c + 3 < COLS && b[r][c] === who && b[r - 1][c + 1] === who && b[r - 2][c + 2] === who && b[r - 3][c + 3] === who) return true;
          }
        }
        return false;
      }

      function validCols(b) {
        const order = [3, 2, 4, 1, 5, 0, 6];
        return order.filter((c) => b[0][c] === 0);
      }

      function scoreWindow(win, who) {
        const opp = who === SORA ? PLAYER : SORA;
        let me = 0;
        let en = 0;
        let empty = 0;
        for (const v of win) {
          if (v === who) me++;
          else if (v === opp) en++;
          else empty++;
        }
        if (me === 4) return 10000;
        if (me === 3 && empty === 1) return 12;
        if (me === 2 && empty === 2) return 3;
        if (en === 3 && empty === 1) return -16;
        return 0;
      }

      function evaluateBoard(b) {
        let sc = 0;
        const centerCol = b.map((r) => r[3]);
        sc += centerCol.filter((v) => v === SORA).length * 4;
        for (let r = 0; r < ROWS; r++) {
          for (let c = 0; c <= COLS - 4; c++) sc += scoreWindow([b[r][c], b[r][c + 1], b[r][c + 2], b[r][c + 3]], SORA);
        }
        for (let c = 0; c < COLS; c++) {
          for (let r = 0; r <= ROWS - 4; r++) sc += scoreWindow([b[r][c], b[r + 1][c], b[r + 2][c], b[r + 3][c]], SORA);
        }
        for (let r = 0; r <= ROWS - 4; r++) {
          for (let c = 0; c <= COLS - 4; c++) {
            sc += scoreWindow([b[r][c], b[r + 1][c + 1], b[r + 2][c + 2], b[r + 3][c + 3]], SORA);
            sc += scoreWindow([b[r + 3][c], b[r + 2][c + 1], b[r + 1][c + 2], b[r][c + 3]], SORA);
          }
        }
        return sc;
      }

      function minimax(b, depth, alpha, beta, maximizing) {
        const cols = validCols(b);
        if (checkWin(b, SORA)) return [null, 100000 + depth];
        if (checkWin(b, PLAYER)) return [null, -100000 - depth];
        if (!cols.length || depth === 0) return [null, evaluateBoard(b)];

        if (maximizing) {
          let bestVal = -Infinity;
          let bestCol = cols[0];
          for (const c of cols) {
            const r = dropRow(b, c);
            const nb = cloneBoard(b);
            nb[r][c] = SORA;
            const [, val] = minimax(nb, depth - 1, alpha, beta, false);
            if (val > bestVal) {
              bestVal = val;
              bestCol = c;
            }
            alpha = Math.max(alpha, bestVal);
            if (alpha >= beta) break;
          }
          return [bestCol, bestVal];
        } else {
          let bestVal = Infinity;
          let bestCol = cols[0];
          for (const c of cols) {
            const r = dropRow(b, c);
            const nb = cloneBoard(b);
            nb[r][c] = PLAYER;
            const [, val] = minimax(nb, depth - 1, alpha, beta, true);
            if (val < bestVal) {
              bestVal = val;
              bestCol = c;
            }
            beta = Math.min(beta, bestVal);
            if (alpha >= beta) break;
          }
          return [bestCol, bestVal];
        }
      }

      function hasImmediateWin(b, who) {
        for (const c of validCols(b)) {
          const r = dropRow(b, c);
          const nb = cloneBoard(b);
          nb[r][c] = who;
          if (checkWin(nb, who)) return true;
        }
        return false;
      }

      function resetGame() {
        if (aiTimer) clearTimeout(aiTimer);
        board = Array.from({ length: ROWS }, () => Array(COLS).fill(0));
        turn = PLAYER;
        gameOver = false;
        started = false;
        statusEl.textContent = "Tu turno (fichas rosas)";
        render();
      }

      function soraMove() {
        if (destroyed || gameOver) return;
        const [col] = minimax(board, 4, -Infinity, Infinity, true);
        if (col === null || col === undefined) {
          gameOver = true;
          statusEl.textContent = "Empate";
          render();
          return;
        }
        const r = dropRow(board, col);
        board[r][col] = SORA;
        if (checkWin(board, SORA)) {
          gameOver = true;
          statusEl.textContent = "¡Gana Sora!";
          render();
          bridge?.recordScore?.("connect4", { winner: "sora", score: 100 });
          bridge?.emit?.("connect4", "sora_wins", "Sora completó 4 en línea y ganó la partida.");
          return;
        }
        if (!validCols(board).length) {
          gameOver = true;
          statusEl.textContent = "Empate";
          render();
          return;
        }
        turn = PLAYER;
        statusEl.textContent = "Tu turno (fichas rosas)";
        render();
      }

      function playerMove(col) {
        if (gameOver || turn !== PLAYER) return;
        const r = dropRow(board, col);
        if (r === -1) return;

        if (!started) {
          started = true;
          bridge?.emit?.("connect4", "game_start", "Empezaron un duelo 1v1 de Conecta 4.");
        }
        board[r][col] = PLAYER;

        if (checkWin(board, PLAYER)) {
          gameOver = true;
          statusEl.textContent = "¡Ganaste tú!";
          render();
          bridge?.recordScore?.("connect4", { winner: "player", score: 100 });
          bridge?.emit?.("connect4", "player_wins", "El usuario conectó 4 en línea y venció a Sora.");
          return;
        }
        if (!validCols(board).length) {
          gameOver = true;
          statusEl.textContent = "Empate";
          render();
          return;
        }
        if (hasImmediateWin(board, SORA)) {
          bridge?.emit?.("connect4", "blunder", "El usuario dejó abierta una victoria directa para Sora en Conecta 4.");
        } else if (hasImmediateWin(board, PLAYER)) {
          bridge?.emit?.("connect4", "big_combo", "El usuario armó una amenaza peligrosa de 3 en línea.");
        }

        turn = SORA;
        statusEl.textContent = "Sora pensando jugada...";
        render();
        aiTimer = setTimeout(soraMove, 320);
      }

      function render() {
        gridEl.innerHTML = "";
        for (let r = 0; r < ROWS; r++) {
          for (let c = 0; c < COLS; c++) {
            const cell = document.createElement("button");
            cell.type = "button";
            const v = board[r][c];
            cell.style.cssText = "width:42px;height:42px;border-radius:50%;border:2px solid rgba(255,255,255,0.08);cursor:pointer;padding:0;transition:transform 0.12s ease;";
            if (v === PLAYER) {
              cell.style.background = "radial-gradient(circle at 35% 35%, #f9a8d4, #ec4899)";
            } else if (v === SORA) {
              cell.style.background = "radial-gradient(circle at 35% 35%, #93c5fd, #6366f1)";
            } else {
              cell.style.background = "#0f172a";
            }
            cell.addEventListener("click", () => playerMove(c));
            gridEl.appendChild(cell);
          }
        }
      }

      btnReset.addEventListener("click", resetGame);
      resetGame();

      return () => {
        destroyed = true;
        if (aiTimer) clearTimeout(aiTimer);
        container.innerHTML = "";
      };
    },
  };
})();
