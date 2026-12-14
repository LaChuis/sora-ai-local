(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.poker = {
    id: "poker",
    title: "Póker Heads-Up",
    category: "duel",
    description: "Texas Hold'em 1v1. Los ejes boldness y teasing de Sora definen si hace farol (bluff).",

    mount(container, bridge) {
      const SUITS = ["♠", "♥", "♦", "♣"];
      const RANKS = [
        { lbl: "2", val: 2 }, { lbl: "3", val: 3 }, { lbl: "4", val: 4 },
        { lbl: "5", val: 5 }, { lbl: "6", val: 6 }, { lbl: "7", val: 7 },
        { lbl: "8", val: 8 }, { lbl: "9", val: 9 }, { lbl: "10", val: 10 },
        { lbl: "J", val: 11 }, { lbl: "Q", val: 12 }, { lbl: "K", val: 13 }, { lbl: "A", val: 14 },
      ];
      const HAND_NAMES = [
        "Carta alta", "Par", "Doble par", "Trío", "Escalera",
        "Color", "Full House", "Póker", "Escalera de color",
      ];

      let playerChips = 500;
      let soraChips = 500;
      let pot = 0;
      let street = 0; // 0: preflop, 1: flop, 2: turn, 3: river, 4: done
      let deck = [];
      let playerHole = [];
      let soraHole = [];
      let community = [];
      let revealSora = false;
      let soraIsBluffing = false;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; gap:10px; width:100%; align-items:center;";

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex; justify-content:space-between; width:100%; font-size:12px;";
      const chipsEl = document.createElement("strong");
      const potEl = document.createElement("span");
      potEl.className = "badge";
      bar.append(chipsEl, potEl);

      const soraBox = document.createElement("div");
      soraBox.style.cssText = "width:100%; padding:8px; border-radius:12px; background:rgba(15, 23, 42, 0.55); border:1px solid rgba(180, 138, 62, 0.35); text-align:center;";
      const soraTitle = document.createElement("div");
      soraTitle.style.cssText = "font-size:11.5px; color:#cbd5e1; margin-bottom:5px;";
      soraTitle.textContent = "Cartas de Sora";
      const soraCards = document.createElement("div");
      soraCards.style.cssText = "display:flex; gap:6px; justify-content:center; min-height:60px;";
      soraBox.append(soraTitle, soraCards);

      const boardBox = document.createElement("div");
      boardBox.style.cssText = "width:100%; padding:12px 10px; border-radius:16px; background:radial-gradient(circle at 50% 45%, #166534, #0b3b24); border:2px solid #926835; box-shadow:inset 0 0 24px rgba(0,0,0,0.45); text-align:center;";
      const boardTitle = document.createElement("div");
      boardTitle.style.cssText = "font-size:11.5px; color:#e2e8f0; font-weight:700; margin-bottom:6px; letter-spacing:0.04em;";
      boardTitle.textContent = "MESA";
      const boardCards = document.createElement("div");
      boardCards.style.cssText = "display:flex; gap:7px; justify-content:center; min-height:60px;";
      boardBox.append(boardTitle, boardCards);

      const playerBox = document.createElement("div");
      playerBox.style.cssText = "width:100%; padding:8px; border-radius:12px; background:rgba(15, 23, 42, 0.55); border:1px solid rgba(180, 138, 62, 0.35); text-align:center;";
      const playerTitle = document.createElement("div");
      playerTitle.style.cssText = "font-size:11.5px; color:#cbd5e1; margin-bottom:5px;";
      playerTitle.textContent = "Tus cartas";
      const playerCards = document.createElement("div");
      playerCards.style.cssText = "display:flex; gap:6px; justify-content:center; min-height:60px;";
      playerBox.append(playerTitle, playerCards);

      const statusEl = document.createElement("div");
      statusEl.style.cssText = "font-size:12.5px; font-weight:700; text-align:center; min-height:18px;";

      const controls = document.createElement("div");
      controls.style.cssText = "display:flex; gap:6px; flex-wrap:wrap; justify-content:center;";
      const btnNew = document.createElement("button");
      btnNew.type = "button";
      btnNew.className = "btn btn-primary btn-sm";
      btnNew.textContent = "Nueva mano";
      const btnCheck = document.createElement("button");
      btnCheck.type = "button";
      btnCheck.className = "btn btn-sm";
      btnCheck.textContent = "Pasar / Igualar";
      const btnRaise = document.createElement("button");
      btnRaise.type = "button";
      btnRaise.className = "btn btn-sm";
      btnRaise.textContent = "Subir +40";
      const btnFold = document.createElement("button");
      btnFold.type = "button";
      btnFold.className = "btn btn-danger btn-sm";
      btnFold.textContent = "Retirarse";
      controls.append(btnNew, btnCheck, btnRaise, btnFold);

      wrap.append(bar, soraBox, boardBox, playerBox, statusEl, controls);
      container.appendChild(wrap);

      function buildDeck() {
        const d = [];
        for (const s of SUITS) {
          for (const r of RANKS) d.push({ s, r: r.lbl, v: r.val });
        }
        for (let i = d.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [d[i], d[j]] = [d[j], d[i]];
        }
        return d;
      }

      function evaluate5(cards) {
        const vals = cards.map((c) => c.v).sort((a, b) => b - a);
        const suits = cards.map((c) => c.s);
        const isFlush = suits.every((s) => s === suits[0]);
        const unique = [...new Set(vals)];
        let isStraight = unique.length === 5 && unique[0] - unique[4] === 4;
        let straightHigh = unique[0];
        if (!isStraight && JSON.stringify(unique) === JSON.stringify([14, 5, 4, 3, 2])) {
          isStraight = true;
          straightHigh = 5;
        }
        const counts = {};
        vals.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
        const groups = Object.entries(counts)
          .map(([v, cnt]) => ({ v: Number(v), cnt }))
          .sort((a, b) => b.cnt - a.cnt || b.v - a.v);

        let cat = 0;
        let tie = vals;
        if (isStraight && isFlush) { cat = 8; tie = [straightHigh]; }
        else if (groups[0].cnt === 4) { cat = 7; tie = [groups[0].v, groups[1].v]; }
        else if (groups[0].cnt === 3 && groups[1].cnt === 2) { cat = 6; tie = [groups[0].v, groups[1].v]; }
        else if (isFlush) { cat = 5; tie = vals; }
        else if (isStraight) { cat = 4; tie = [straightHigh]; }
        else if (groups[0].cnt === 3) { cat = 3; tie = groups.map((g) => g.v); }
        else if (groups[0].cnt === 2 && groups[1].cnt === 2) { cat = 2; tie = groups.map((g) => g.v); }
        else if (groups[0].cnt === 2) { cat = 1; tie = groups.map((g) => g.v); }

        let score = cat * 1e10;
        tie.forEach((v, i) => { score += v * Math.pow(15, 4 - i); });
        return { cat, score, name: HAND_NAMES[cat] };
      }

      function bestHand(cards) {
        if (cards.length < 5) {
          const vals = cards.map((c) => c.v).sort((a, b) => b - a);
          const pair = vals[0] === vals[1];
          return { cat: pair ? 1 : 0, score: (pair ? 1e10 : 0) + vals[0], name: pair ? "Par" : "Carta alta" };
        }
        let best = { cat: -1, score: -1, name: "Carta alta" };
        const n = cards.length;
        for (let a = 0; a < n - 4; a++) {
          for (let b = a + 1; b < n - 3; b++) {
            for (let c = b + 1; c < n - 2; c++) {
              for (let d = c + 1; d < n - 1; d++) {
                for (let e = d + 1; e < n; e++) {
                  const ev = evaluate5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
                  if (ev.score > best.score) best = ev;
                }
              }
            }
          }
        }
        return best;
      }

      function cardEl(card, hidden = false) {
        const el = document.createElement("div");
        const isRed = card.s === "♥" || card.s === "♦";
        el.style.cssText = "width:46px;height:62px;border-radius:7px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:800;font-size:15px;box-shadow:0 3px 8px rgba(0,0,0,0.4);user-select:none;";
        if (hidden) {
          el.style.background = "repeating-linear-gradient(45deg, #991b1b, #991b1b 4px, #7f1d1d 4px, #7f1d1d 8px)";
          el.style.border = "2px solid #fdfbf7";
          el.style.color = "#fef2f2";
          el.textContent = "♠";
        } else {
          el.style.background = "#fdfbf7";
          el.style.border = "1px solid #cbd5e1";
          el.style.color = isRed ? "#b91c1c" : "#111827";
          el.innerHTML = `<span style="font-size:13px;line-height:1;">${card.r}</span><span style="font-size:16px;line-height:1.1;">${card.s}</span>`;
        }
        return el;
      }

      function render() {
        chipsEl.textContent = `Tú: ${playerChips} · Sora: ${soraChips}`;
        potEl.textContent = `Pozo: ${pot}`;
        soraCards.innerHTML = "";
        boardCards.innerHTML = "";
        playerCards.innerHTML = "";
        soraHole.forEach((c) => soraCards.appendChild(cardEl(c, !revealSora)));
        community.forEach((c) => boardCards.appendChild(cardEl(c, false)));
        playerHole.forEach((c) => playerCards.appendChild(cardEl(c, false)));

        const active = street < 4 && playerHole.length === 2;
        btnNew.disabled = active;
        btnCheck.disabled = !active;
        btnRaise.disabled = !active || playerChips < 40 || soraChips < 40;
        btnFold.disabled = !active;
      }

      function startHand() {
        if (playerChips < 20 || soraChips < 20) {
          playerChips = 500;
          soraChips = 500;
        }
        deck = buildDeck();
        playerHole = [deck.pop(), deck.pop()];
        soraHole = [deck.pop(), deck.pop()];
        community = [];
        revealSora = false;
        soraIsBluffing = false;
        street = 0;
        playerChips -= 20;
        soraChips -= 20;
        pot = 40;
        statusEl.textContent = "Pre-flop: ¿Pasas o subes +40?";
        bridge?.emit?.("poker", "game_start", "Nueva mano de Póker Heads-Up.");
        render();
      }

      function soraDecideOnRaise() {
        const sora = bridge?.getSora?.() || {};
        const axes = sora?.evolution?.axes || sora?.core_dna?.axes_initial || {};
        const boldness = Number(axes.boldness ?? 60);
        const teasing = Number(axes.teasing ?? 55);
        const bluffChance = Math.min(0.65, (boldness * 0.5 + teasing * 0.35) / 140);
        const soraStrength = bestHand([...soraHole, ...community]).cat;

        if (soraStrength >= 1 || Math.random() < bluffChance) {
          soraIsBluffing = soraStrength === 0;
          const add = Math.min(soraChips, 40);
          soraChips -= add;
          pot += add;
          // El avatar .vrm delata nervios ([shy]) si hace farol o confianza ([smug]) si tiene mano
          bridge?.onVisualState?.(soraIsBluffing ? "timida" : "smug", soraIsBluffing ? "[shy]" : "[smug]");
          return true;
        }
        // Sora se retira
        revealSora = true;
        street = 4;
        playerChips += pot;
        statusEl.textContent = `Sora se retiró. Ganas pozo de ${pot}.`;
        bridge?.recordScore?.("poker", { winner: "player", score: playerChips });
        bridge?.emit?.("poker", "player_wins", "Sora se retiró en Póker y el usuario ganó el pozo.");
        render();
        return false;
      }

      function advanceStreet(raised) {
        if (raised) {
          const add = Math.min(playerChips, 40);
          playerChips -= add;
          pot += add;
          if (!soraDecideOnRaise()) return;
        } else {
          const soraStrength = bestHand([...soraHole, ...community]).cat;
          bridge?.onVisualState?.(soraStrength === 0 ? "timida" : "smug");
        }

        if (street === 0) {
          community.push(deck.pop(), deck.pop(), deck.pop());
          street = 1;
          statusEl.textContent = "Flop: ¿Pasas o subes +40?";
        } else if (street === 1) {
          community.push(deck.pop());
          street = 2;
          statusEl.textContent = "Turn: ¿Pasas o subes +40?";
        } else if (street === 2) {
          community.push(deck.pop());
          street = 3;
          statusEl.textContent = "River: última ronda antes de Showdown.";
        } else {
          showdown();
          return;
        }
        render();
      }

      function showdown() {
        street = 4;
        revealSora = true;
        const pBest = bestHand([...playerHole, ...community]);
        const sBest = bestHand([...soraHole, ...community]);
        if (pBest.score > sBest.score) {
          playerChips += pot;
          statusEl.textContent = `¡Ganaste con ${pBest.name}! (Sora: ${sBest.name})`;
          bridge?.recordScore?.("poker", { winner: "player", score: playerChips });
          bridge?.emit?.("poker", pot >= 120 ? "big_combo" : "player_wins", `Ganó el pozo de ${pot} con ${pBest.name} contra ${sBest.name}.`);
        } else if (sBest.score > pBest.score) {
          soraChips += pot;
          statusEl.textContent = `Gana Sora con ${sBest.name}. (Tú: ${pBest.name})`;
          bridge?.recordScore?.("poker", { winner: "sora", score: playerChips });
          bridge?.emit?.("poker", "sora_wins", `Sora ganó el pozo de ${pot} con ${sBest.name}${soraIsBluffing ? " tras farolear" : ""}.`);
        } else {
          playerChips += Math.floor(pot / 2);
          soraChips += Math.ceil(pot / 2);
          statusEl.textContent = `Empate con ${pBest.name}. Se divide el pozo.`;
        }
        render();
      }

      function foldHand() {
        if (street >= 4) return;
        street = 4;
        revealSora = true;
        soraChips += pot;
        statusEl.textContent = `Te retiraste. Sora se lleva ${pot}${soraIsBluffing ? " (¡estaba faroleando!)" : ""}.`;
        bridge?.recordScore?.("poker", { winner: "sora", score: playerChips });
        bridge?.emit?.("poker", "blunder", `El usuario se retiró y Sora ganó ${pot}${soraIsBluffing ? " haciéndole un farol puro" : ""}.`);
        render();
      }

      btnNew.addEventListener("click", startHand);
      btnCheck.addEventListener("click", () => advanceStreet(false));
      btnRaise.addEventListener("click", () => advanceStreet(true));
      btnFold.addEventListener("click", foldHand);
      startHand();

      return () => {
        container.innerHTML = "";
      };
    },
  };
})();
