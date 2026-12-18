(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.chess = {
    id: "chess",
    title: "Ajedrez",
    category: "duel",
    description: "Duelo 1v1 contra Sora. Tú juegas Blancas; Sora responde con búsqueda local sin gastar LLM.",

    mount(container, bridge) {
      const WHITE = "w";
      const BLACK = "b";
      const GLYPHS = {
        wK: "♔", wQ: "♕", wR: "♖", wB: "♗", wN: "♘", wP: "♙",
        bK: "♚", bQ: "♛", bR: "♜", bB: "♝", bN: "♞", bP: "♟",
      };
      const VALS = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000 };

      let board = [];
      let turn = WHITE;
      let selected = null;
      let legalTargets = [];
      let gameOver = false;
      let started = false;
      let aiTimer = null;
      let destroyed = false;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; align-items:center; gap:8px; width:100%;";

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex; justify-content:space-between; align-items:center; width:100%; font-size:12px;";
      const statusEl = document.createElement("strong");
      const btnReset = document.createElement("button");
      btnReset.type = "button";
      btnReset.className = "btn btn-sm btn-primary";
      btnReset.textContent = "Nueva partida";
      bar.append(statusEl, btnReset);

      const gridEl = document.createElement("div");
      gridEl.style.cssText = "display:grid; grid-template-columns:repeat(8, 42px); border:2px solid var(--border-strong); border-radius:8px; overflow:hidden; user-select:none;";

      wrap.append(bar, gridEl);
      container.appendChild(wrap);

      function initBoard() {
        const back = ["R", "N", "B", "Q", "K", "B", "N", "R"];
        board = Array.from({ length: 8 }, () => Array(8).fill(null));
        for (let c = 0; c < 8; c++) {
          board[0][c] = BLACK + back[c];
          board[1][c] = BLACK + "P";
          board[6][c] = WHITE + "P";
          board[7][c] = WHITE + back[c];
        }
      }

      function cloneB(b) {
        return b.map((r) => r.slice());
      }

      function inBounds(r, c) {
        return r >= 0 && r < 8 && c >= 0 && c < 8;
      }

      function pseudoMovesFor(b, r, c) {
        const p = b[r][c];
        if (!p) return [];
        const color = p[0];
        const kind = p[1];
        const opp = color === WHITE ? BLACK : WHITE;
        const moves = [];

        if (kind === "P") {
          const dir = color === WHITE ? -1 : 1;
          const startRow = color === WHITE ? 6 : 1;
          if (inBounds(r + dir, c) && !b[r + dir][c]) {
            moves.push([r + dir, c]);
            if (r === startRow && !b[r + 2 * dir][c]) moves.push([r + 2 * dir, c]);
          }
          for (const dc of [-1, 1]) {
            if (inBounds(r + dir, c + dc) && b[r + dir][c + dc]?.[0] === opp) {
              moves.push([r + dir, c + dc]);
            }
          }
        } else if (kind === "N") {
          for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
            const nr = r + dr, nc = c + dc;
            if (inBounds(nr, nc) && b[nr][nc]?.[0] !== color) moves.push([nr, nc]);
          }
        } else if (kind === "K") {
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (!dr && !dc) continue;
              const nr = r + dr, nc = c + dc;
              if (inBounds(nr, nc) && b[nr][nc]?.[0] !== color) moves.push([nr, nc]);
            }
          }
        } else {
          const dirs = [];
          if (kind === "R" || kind === "Q") dirs.push([1,0],[-1,0],[0,1],[0,-1]);
          if (kind === "B" || kind === "Q") dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
          for (const [dr, dc] of dirs) {
            let nr = r + dr, nc = c + dc;
            while (inBounds(nr, nc)) {
              if (!b[nr][nc]) {
                moves.push([nr, nc]);
              } else {
                if (b[nr][nc][0] === opp) moves.push([nr, nc]);
                break;
              }
              nr += dr; nc += dc;
            }
          }
        }
        return moves;
      }

      function applyMove(b, sr, sc, tr, tc) {
        const nb = cloneB(b);
        let piece = nb[sr][sc];
        if (piece[1] === "P" && (tr === 0 || tr === 7)) {
          piece = piece[0] + "Q";
        }
        nb[tr][tc] = piece;
        nb[sr][sc] = null;
        return nb;
      }

      function isInCheck(b, color) {
        let kr = -1, kc = -1;
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            if (b[r][c] === color + "K") { kr = r; kc = c; }
          }
        }
        if (kr === -1) return true;
        const opp = color === WHITE ? BLACK : WHITE;
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            if (b[r][c]?.[0] === opp) {
              for (const [mr, mc] of pseudoMovesFor(b, r, c)) {
                if (mr === kr && mc === kc) return true;
              }
            }
          }
        }
        return false;
      }

      function legalMovesFor(b, r, c) {
        const p = b[r][c];
        if (!p) return [];
        const color = p[0];
        return pseudoMovesFor(b, r, c).filter(([tr, tc]) => !isInCheck(applyMove(b, r, c, tr, tc), color));
      }

      function allLegalMoves(b, color) {
        const out = [];
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            if (b[r][c]?.[0] === color) {
              for (const [tr, tc] of legalMovesFor(b, r, c)) {
                out.push([r, c, tr, tc]);
              }
            }
          }
        }
        return out;
      }

      function evaluate(b) {
        let score = 0;
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            const p = b[r][c];
            if (!p) continue;
            const centerBonus = (r >= 2 && r <= 5 && c >= 2 && c <= 5) ? 14 : 0;
            const v = (VALS[p[1]] || 0) + centerBonus;
            score += p[0] === BLACK ? v : -v;
          }
        }
        return score;
      }

      function minimax(b, depth, alpha, beta, maximizing) {
        const color = maximizing ? BLACK : WHITE;
        const moves = allLegalMoves(b, color);
        if (!moves.length) {
          if (isInCheck(b, color)) return [null, maximizing ? -90000 - depth : 90000 + depth];
          return [null, 0];
        }
        if (depth === 0) return [null, evaluate(b)];

        let bestMove = moves[0];
        if (maximizing) {
          let bestVal = -Infinity;
          for (const mv of moves) {
            const [, val] = minimax(applyMove(b, mv[0], mv[1], mv[2], mv[3]), depth - 1, alpha, beta, false);
            if (val > bestVal) { bestVal = val; bestMove = mv; }
            alpha = Math.max(alpha, bestVal);
            if (alpha >= beta) break;
          }
          return [bestMove, bestVal];
        } else {
          let bestVal = Infinity;
          for (const mv of moves) {
            const [, val] = minimax(applyMove(b, mv[0], mv[1], mv[2], mv[3]), depth - 1, alpha, beta, true);
            if (val < bestVal) { bestVal = val; bestMove = mv; }
            beta = Math.min(beta, bestVal);
            if (alpha >= beta) break;
          }
          return [bestMove, bestVal];
        }
      }

      function soraMove() {
        if (destroyed || gameOver) return;
        const [mv] = minimax(board, 2, -Infinity, Infinity, true);
        if (!mv) {
          gameOver = true;
          const check = isInCheck(board, BLACK);
          statusEl.textContent = check ? "¡Jaque mate! Ganaste tú." : "Tablas por ahogado.";
          render();
          if (check) {
            bridge?.recordScore?.("chess", { winner: "player", score: 100 });
            bridge?.emit?.("chess", "player_wins", "El usuario dio jaque mate a Sora en Ajedrez.");
          }
          return;
        }
        const captured = board[mv[2]][mv[3]];
        board = applyMove(board, mv[0], mv[1], mv[2], mv[3]);
        const playerMoves = allLegalMoves(board, WHITE);
        const playerCheck = isInCheck(board, WHITE);
        if (!playerMoves.length) {
          gameOver = true;
          statusEl.textContent = playerCheck ? "¡Jaque mate! Gana Sora." : "Tablas por ahogado.";
          render();
          if (playerCheck) {
            bridge?.recordScore?.("chess", { winner: "sora", score: 100 });
            bridge?.emit?.("chess", "checkmate", "Sora dio jaque mate al usuario en Ajedrez.");
          }
          return;
        }
        if (captured && (captured[1] === "Q" || captured[1] === "R")) {
          bridge?.emit?.("chess", "blunder", "Sora acaba de capturar una pieza mayor del usuario.");
        }
        turn = WHITE;
        statusEl.textContent = playerCheck ? "¡Jaque! Tu turno (Blancas)" : "Tu turno (Blancas)";
        render();
      }

      function onCellClick(r, c) {
        if (gameOver || turn !== WHITE) return;
        const hit = legalTargets.find(([tr, tc]) => tr === r && tc === c);
        if (selected && hit) {
          if (!started) {
            started = true;
            bridge?.emit?.("chess", "game_start", "Empezaron una partida de Ajedrez 1v1.");
          }
          const captured = board[r][c];
          board = applyMove(board, selected[0], selected[1], r, c);
          selected = null;
          legalTargets = [];

          const blackMoves = allLegalMoves(board, BLACK);
          const blackCheck = isInCheck(board, BLACK);
          if (!blackMoves.length) {
            gameOver = true;
            statusEl.textContent = blackCheck ? "¡Jaque mate! Ganaste tú." : "Tablas por ahogado.";
            render();
            if (blackCheck) {
              bridge?.recordScore?.("chess", { winner: "player", score: 100 });
              bridge?.emit?.("chess", "player_wins", "El usuario venció a Sora por jaque mate en Ajedrez.");
            }
            return;
          }
          if (blackCheck || (captured && (captured[1] === "Q" || captured[1] === "R"))) {
            bridge?.emit?.("chess", "big_combo", "El usuario hizo un jaque o captura importante.");
          }
          turn = BLACK;
          statusEl.textContent = "Sora calculando...";
          render();
          aiTimer = setTimeout(soraMove, 260);
          return;
        }

        if (board[r][c]?.[0] === WHITE) {
          selected = [r, c];
          legalTargets = legalMovesFor(board, r, c);
        } else {
          selected = null;
          legalTargets = [];
        }
        render();
      }

      function render() {
        gridEl.innerHTML = "";
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            const btn = document.createElement("button");
            btn.type = "button";
            const light = (r + c) % 2 === 0;
            const isSel = selected && selected[0] === r && selected[1] === c;
            const isTarget = legalTargets.some(([tr, tc]) => tr === r && tc === c);
            let bg = light ? "#cbd5e1" : "#475569";
            if (isSel) bg = "#ec4899";
            else if (isTarget) bg = board[r][c] ? "#f87171" : "#38bdf8";

            btn.style.cssText = `width:42px;height:42px;border:none;background:${bg};font-size:26px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;color:#0f172a;`;
            const p = board[r][c];
            btn.textContent = p ? GLYPHS[p] : (isTarget ? "•" : "");
            btn.addEventListener("click", () => onCellClick(r, c));
            gridEl.appendChild(btn);
          }
        }
      }

      function resetGame() {
        if (aiTimer) clearTimeout(aiTimer);
        initBoard();
        turn = WHITE;
        selected = null;
        legalTargets = [];
        gameOver = false;
        started = false;
        statusEl.textContent = "Tu turno (Blancas)";
        render();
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
