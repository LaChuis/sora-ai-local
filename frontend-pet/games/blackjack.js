(function () {
  window.SoraArcadeGames = window.SoraArcadeGames || {};

  window.SoraArcadeGames.blackjack = {
    id: "blackjack",
    title: "Blackjack",
    category: "duel",
    description: "21 clásico contra Sora como crupier. Administra tus fichas y vence su mano.",

    mount(container, bridge) {
      const SUITS = ["♠", "♥", "♦", "♣"];
      const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

      let chips = 500;
      let bet = 25;
      let deck = [];
      let playerHand = [];
      let soraHand = [];
      let inRound = false;
      let hideDealerHole = true;

      container.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex; flex-direction:column; gap:12px; width:100%; align-items:center;";

      const topBar = document.createElement("div");
      topBar.style.cssText = "display:flex; justify-content:space-between; align-items:center; width:100%; font-size:12.5px;";
      const chipsEl = document.createElement("strong");
      const betSel = document.createElement("select");
      betSel.innerHTML = `<option value="10">Apuesta: 10</option><option value="25" selected>Apuesta: 25</option><option value="50">Apuesta: 50</option><option value="100">Apuesta: 100</option>`;
      topBar.append(chipsEl, betSel);

      const soraBox = document.createElement("div");
      soraBox.style.cssText = "width:100%; padding:10px; border-radius:12px; background:var(--bg-input); border:1px solid var(--border-subtle); text-align:center;";
      const soraLabel = document.createElement("div");
      soraLabel.style.cssText = "font-size:12px; color:var(--text-muted); margin-bottom:6px;";
      const soraCards = document.createElement("div");
      soraCards.style.cssText = "display:flex; gap:6px; justify-content:center; flex-wrap:wrap; min-height:54px;";
      soraBox.append(soraLabel, soraCards);

      const playerBox = document.createElement("div");
      playerBox.style.cssText = "width:100%; padding:10px; border-radius:12px; background:var(--bg-input); border:1px solid var(--border-subtle); text-align:center;";
      const playerLabel = document.createElement("div");
      playerLabel.style.cssText = "font-size:12px; color:var(--text-muted); margin-bottom:6px;";
      const playerCards = document.createElement("div");
      playerCards.style.cssText = "display:flex; gap:6px; justify-content:center; flex-wrap:wrap; min-height:54px;";
      playerBox.append(playerLabel, playerCards);

      const statusEl = document.createElement("div");
      statusEl.style.cssText = "font-size:13px; font-weight:700; min-height:20px;";

      const actions = document.createElement("div");
      actions.style.cssText = "display:flex; gap:8px; flex-wrap:wrap; justify-content:center;";
      const btnDeal = document.createElement("button");
      btnDeal.type = "button";
      btnDeal.className = "btn btn-primary btn-sm";
      btnDeal.textContent = "Repartir";
      const btnHit = document.createElement("button");
      btnHit.type = "button";
      btnHit.className = "btn btn-sm";
      btnHit.textContent = "Pedir";
      const btnStand = document.createElement("button");
      btnStand.type = "button";
      btnStand.className = "btn btn-sm";
      btnStand.textContent = "Plantarse";
      const btnDouble = document.createElement("button");
      btnDouble.type = "button";
      btnDouble.className = "btn btn-sm";
      btnDouble.textContent = "Doblar";
      actions.append(btnDeal, btnHit, btnStand, btnDouble);

      wrap.append(topBar, soraBox, playerBox, statusEl, actions);
      container.appendChild(wrap);

      function buildDeck() {
        const d = [];
        for (const s of SUITS) {
          for (const r of RANKS) d.push({ s, r });
        }
        for (let i = d.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [d[i], d[j]] = [d[j], d[i]];
        }
        return d;
      }

      function handValue(hand) {
        let total = 0;
        let aces = 0;
        for (const c of hand) {
          if (c.r === "A") { total += 11; aces++; }
          else if (["K", "Q", "J"].includes(c.r)) total += 10;
          else total += Number(c.r);
        }
        while (total > 21 && aces > 0) {
          total -= 10;
          aces--;
        }
        return total;
      }

      function renderCard(card, hidden = false) {
        const el = document.createElement("div");
        const isRed = card.s === "♥" || card.s === "♦";
        el.style.cssText = "width:46px;height:62px;border-radius:7px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:800;font-size:15px;box-shadow:0 3px 8px rgba(0,0,0,0.35);user-select:none;";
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

      function renderUI() {
        chipsEl.textContent = `Fichas: ${chips}`;
        soraCards.innerHTML = "";
        playerCards.innerHTML = "";
        soraHand.forEach((c, idx) => soraCards.appendChild(renderCard(c, hideDealerHole && idx === 1)));
        playerHand.forEach((c) => playerCards.appendChild(renderCard(c, false)));

        const pVal = playerHand.length ? handValue(playerHand) : 0;
        const sVal = soraHand.length ? (hideDealerHole ? handValue([soraHand[0]]) : handValue(soraHand)) : 0;
        soraLabel.textContent = `Mano de Sora (${hideDealerHole && soraHand.length > 1 ? `${sVal} + ?` : sVal})`;
        playerLabel.textContent = `Tu mano (${pVal})`;

        btnDeal.disabled = inRound;
        betSel.disabled = inRound;
        btnHit.disabled = !inRound;
        btnStand.disabled = !inRound;
        btnDouble.disabled = !inRound || playerHand.length !== 2 || chips < bet;
      }

      function finishRound(outcome, msg) {
        inRound = false;
        hideDealerHole = false;
        if (outcome === "player") {
          chips += bet * 2;
          bridge?.recordScore?.("blackjack", { winner: "player", score: chips });
        } else if (outcome === "blackjack") {
          chips += Math.floor(bet * 2.5);
          bridge?.recordScore?.("blackjack", { winner: "player", score: chips });
        } else if (outcome === "push") {
          chips += bet;
        } else {
          bridge?.recordScore?.("blackjack", { winner: "sora", score: chips });
        }
        if (chips < 10) chips = 500;
        statusEl.textContent = msg;
        renderUI();
      }

      function dealRound() {
        bet = Math.min(chips, Number(betSel.value) || 25);
        chips -= bet;
        deck = buildDeck();
        playerHand = [deck.pop(), deck.pop()];
        soraHand = [deck.pop(), deck.pop()];
        inRound = true;
        hideDealerHole = true;
        statusEl.textContent = "Tu turno: ¿Pides o te plantas?";
        bridge?.emit?.("blackjack", "game_start", "Repartiendo mano nueva de Blackjack.");

        const pVal = handValue(playerHand);
        if (pVal === 21) {
          finishRound("blackjack", "¡Blackjack natural! Ganaste x1.5.");
          bridge?.emit?.("blackjack", "big_combo", "¡El usuario sacó Blackjack natural (21)!");
          return;
        }
        renderUI();
      }

      function hit() {
        if (!inRound) return;
        playerHand.push(deck.pop());
        const pVal = handValue(playerHand);
        if (pVal > 21) {
          finishRound("sora", `Te pasaste (${pVal}). Gana Sora.`);
          bridge?.emit?.("blackjack", "blunder", `El usuario se pasó de 21 con ${pVal} en Blackjack.`);
          return;
        }
        if (pVal === 21) stand();
        else renderUI();
      }

      function stand() {
        if (!inRound) return;
        hideDealerHole = false;
        while (handValue(soraHand) < 17) {
          soraHand.push(deck.pop());
        }
        const pVal = handValue(playerHand);
        const sVal = handValue(soraHand);
        if (sVal > 21 || pVal > sVal) {
          finishRound("player", `¡Ganaste! ${pVal} vs ${sVal}.`);
          bridge?.emit?.("blackjack", "player_wins", `El usuario ganó la mano ${pVal} contra ${sVal}.`);
        } else if (pVal === sVal) {
          finishRound("push", `Empate (${pVal}). Recuperas apuesta.`);
        } else {
          finishRound("sora", `Gana Sora (${sVal} vs ${pVal}).`);
          bridge?.emit?.("blackjack", "sora_wins", `Sora ganó la mano ${sVal} contra ${pVal}.`);
        }
      }

      function doubleDown() {
        if (!inRound || playerHand.length !== 2 || chips < bet) return;
        chips -= bet;
        bet *= 2;
        playerHand.push(deck.pop());
        const pVal = handValue(playerHand);
        if (pVal > 21) {
          finishRound("sora", `Doblaste y te pasaste (${pVal}).`);
          bridge?.emit?.("blackjack", "blunder", "El usuario dobló en Blackjack y se pasó de 21.");
        } else {
          stand();
        }
      }

      btnDeal.addEventListener("click", dealRound);
      btnHit.addEventListener("click", hit);
      btnStand.addEventListener("click", stand);
      btnDouble.addEventListener("click", doubleDown);
      renderUI();

      return () => {
        container.innerHTML = "";
      };
    },
  };
})();
