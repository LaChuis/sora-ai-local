(function () {
  const ARCADE_CATALOG = [
    { id: "minesweeper", title: "Buscaminas", icon: "💣", kind: "Arcade · Espectadora", ready: true },
    { id: "snake", title: "Serpiente (Snake)", icon: "🐍", kind: "Arcade · Espectadora", ready: true },
    { id: "chess", title: "Ajedrez", icon: "♟️", kind: "Duelo 1v1 · Sora rival", ready: true },
    { id: "poker", title: "Póker Heads-Up", icon: "🃏", kind: "Duelo 1v1 · Sora rival", ready: true },
    { id: "blackjack", title: "Blackjack", icon: "🂡", kind: "Duelo 1v1 · Sora crupier", ready: true },
    { id: "connect4", title: "Conecta 4", icon: "🔴", kind: "Duelo 1v1 · Sora rival", ready: true },
    { id: "tetris", title: "Tetris", icon: "🧱", kind: "Arcade · Espectadora", ready: true },
  ];

  let lastScores = {};

  function renderArcadeLobby({ resolveFlag, mode, scores = lastScores, onLaunchGame }) {
    lastScores = scores || {};
    const lobby = document.getElementById("arcadeGamesLobby");
    if (!lobby) return;
    lobby.innerHTML = "";

    ARCADE_CATALOG.forEach((g) => {
      const flagPath = `games.${g.id}`;
      const enabled = resolveFlag(flagPath) && g.ready;
      if (!enabled && mode !== "lock") return;

      const curScore = lastScores?.[g.id] || { player_wins: 0, sora_wins: 0, best_score: 0 };
      const card = document.createElement("div");
      card.setAttribute("data-flag", flagPath);
      card.className = `sora-card${!enabled ? " feature-locked" : ""}`;
      card.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:24px;">${g.icon}</span>
            <strong></strong>
          </div>
          <span class="badge">${enabled ? "Disponible" : "Bloqueado"}</span>
        </div>
        <div class="arcade-card-kind" style="font-size:12px; color:var(--text-muted);"></div>
        <div class="arcade-card-score" style="font-size:11.5px; color:var(--text-muted);"></div>
        <button type="button" class="btn btn-primary btn-sm" style="margin-top:auto;">${enabled ? "▶ Iniciar Actividad" : "🔒 Próximamente"}</button>
      `;
      card.querySelector("strong").textContent = g.title;
      card.querySelector(".arcade-card-kind").textContent = g.kind;
      card.querySelector(".arcade-card-score").textContent = `Tú ${curScore.player_wins} · Sora ${curScore.sora_wins} · Récord: ${curScore.best_score}`;

      const btn = card.querySelector("button");
      btn.disabled = !enabled;
      if (enabled && typeof onLaunchGame === "function") {
        btn.addEventListener("click", () => onLaunchGame(g.id));
      }
      lobby.appendChild(card);
    });
  }

  window.SoraArcadeController = {
    catalog: ARCADE_CATALOG,
    renderLobby: renderArcadeLobby,
  };
})();
