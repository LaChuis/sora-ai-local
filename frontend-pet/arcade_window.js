(function () {
  const params = new URLSearchParams(window.location.search);
  let state = {
    gameId: (params.get("gameId") || "minesweeper").toLowerCase(),
    soraId: params.get("soraId") || "",
    soraName: params.get("soraName") || "Sora",
    theme: params.get("theme") === "light" ? "light" : "dark",
    voiceMuted: false,
    voiceMode: "auto",
  };

  const GAME_META = {
    minesweeper: { title: "Buscaminas", icon: "💣" },
    snake: { title: "Serpiente (Snake)", icon: "🐍" },
    chess: { title: "Ajedrez", icon: "♟️" },
    poker: { title: "Póker Heads-Up", icon: "🃏" },
    blackjack: { title: "Blackjack", icon: "🂡" },
    connect4: { title: "Conecta 4", icon: "🔴" },
    tetris: { title: "Tetris", icon: "🧱" },
  };

  let flags = { mode: "hide", sections: { minijuegos: true }, games: {} };
  let activeSoraFull = null;
  let activeUnmount = null;

  document.documentElement.setAttribute("data-theme", state.theme);
  document.getElementById("winSoraPill").textContent = state.soraName;
  document.getElementById("footerSoraName").textContent = `${state.soraName} observando`;

  function playBase64Wav(b64) {
    if (!b64 || state.voiceMuted) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        const audio = new Audio(`data:audio/wav;base64,${b64}`);
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        audio.play().catch(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  const bridge = new window.SoraGameBridge({
    cooldownMs: 12000,
    getSora: () => activeSoraFull || (state.soraId ? { id: state.soraId, name: state.soraName } : null),
    getVoiceMode: () => state.voiceMode,
    onReaction: (data) => {
      const el = document.getElementById("arcadeWinReaction");
      if (el) el.textContent = `${data.emotion_tag || "[smug]"} ${data.text}`;
      const vb = document.getElementById("arcadeVoiceBadge");
      if (vb) {
        if (data.active_provider === "fish_audio" && !data.used_fallback) {
          vb.textContent = "🌐 Fish Audio API";
        } else if (data.rvc_active) {
          vb.textContent = `🎌 Anime Offline (${data.active_provider || "local"})`;
        } else {
          vb.textContent = `🔊 Offline (${data.active_provider || "piper"})`;
        }
      }
    },
    onScoresUpdated: (scores) => {
      const cur = scores?.[state.gameId] || { player_wins: 0, sora_wins: 0, best_score: 0 };
      document.getElementById("arcadeWinScoreBadge").textContent = `Tú ${cur.player_wins} · ${state.soraName} ${cur.sora_wins}`;
      document.getElementById("footerBestScore").textContent = `Récord: ${cur.best_score}`;
    },
    onVisualState: (visualState) => {
      window.controlAPI?.arcadeVisualState?.(visualState);
    },
    playAudio: playBase64Wav,
  });

  function renderPills() {
    const host = document.getElementById("arcadePillsHost");
    if (!host) return;
    host.innerHTML = "";
    Object.entries(GAME_META).forEach(([gid, meta]) => {
      const enabled = Boolean(flags?.games?.[gid]) && Boolean(window.SoraArcadeGames?.[gid]);
      if (!enabled) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `btn btn-sm${state.gameId === gid ? " active" : ""}`;
      btn.textContent = `${meta.icon} ${meta.title}`;
      btn.addEventListener("click", () => launchActivity(gid));
      host.appendChild(btn);
    });
  }

  async function launchActivity(gameId) {
    state.gameId = gameId;
    const meta = GAME_META[gameId] || { title: gameId, icon: "🎮" };
    const splash = document.getElementById("activitySplash");
    const emblem = document.getElementById("splashEmblem");
    const titleEl = document.getElementById("splashGameTitle");
    const statusEl = document.getElementById("splashStatusText");
    const fill = document.getElementById("splashBarFill");

    document.getElementById("winTitleText").textContent = `Sora Arcade · ${meta.title}`;
    if (emblem) emblem.textContent = meta.icon;
    if (titleEl) titleEl.textContent = meta.title;
    if (statusEl) statusEl.textContent = "Verificando permisos de actividad...";
    if (fill) fill.style.width = "25%";
    splash?.classList.remove("hidden");

    try {
      const res = await window.controlAPI?.sorasApi?.({ method: "GET", path: "/system/flags" });
      if (res?.ok && res.data?.sections) flags = res.data;
    } catch {}

    if (!flags?.sections?.minijuegos || !flags?.games?.[gameId] || !window.SoraArcadeGames?.[gameId]) {
      if (statusEl) statusEl.textContent = `Actividad '${meta.title}' desactivada por feature flag.`;
      if (fill) fill.style.width = "100%";
      return;
    }

    renderPills();
    if (statusEl) statusEl.textContent = `Sincronizando con ${state.soraName}...`;
    if (fill) fill.style.width = "70%";
    if (state.soraId) {
      try {
        const sRes = await window.controlAPI?.sorasApi?.({
          method: "GET",
          path: `/soras/${encodeURIComponent(state.soraId)}`,
        });
        if (sRes?.ok && sRes.data?.sora) activeSoraFull = sRes.data.sora;
      } catch {}
    }
    await bridge.fetchScores();

    if (activeUnmount) activeUnmount();
    const host = document.getElementById("arcadeWindowGameHost");
    activeUnmount = window.SoraArcadeGames[gameId].mount(host, bridge, { compact: false });

    if (statusEl) statusEl.textContent = "¡Lista para jugar!";
    if (fill) fill.style.width = "100%";
    setTimeout(() => {
      splash?.classList.add("hidden");
    }, 360);
  }

  document.getElementById("btnPinArcade")?.addEventListener("click", async (e) => {
    const res = await window.controlAPI?.arcadeWindowAction?.("toggle-pin");
    e.currentTarget.classList.toggle("active", Boolean(res?.pinned));
  });
  document.getElementById("btnMinArcade")?.addEventListener("click", () => {
    window.controlAPI?.arcadeWindowAction?.("minimize");
  });
  document.getElementById("btnCloseArcade")?.addEventListener("click", () => {
    if (activeUnmount) activeUnmount();
    window.controlAPI?.arcadeWindowAction?.("close");
  });
  document.getElementById("btnMuteArcadeVoice")?.addEventListener("click", (e) => {
    state.voiceMuted = !state.voiceMuted;
    e.currentTarget.textContent = state.voiceMuted ? "🔇 Mudo" : "🔊 Voz";
  });
  document.getElementById("btnArcadeVoiceMode")?.addEventListener("click", (e) => {
    state.voiceMode = state.voiceMode === "auto" ? "local" : "auto";
    e.currentTarget.textContent = state.voiceMode === "auto" ? "🌐 API → Anime" : "🔊 Solo Offline";
  });

  window.controlAPI?.onArcadeLaunch?.((payload) => {
    if (!payload) return;
    if (payload.soraId) state.soraId = payload.soraId;
    if (payload.soraName) {
      state.soraName = payload.soraName;
      document.getElementById("winSoraPill").textContent = state.soraName;
      document.getElementById("footerSoraName").textContent = `${state.soraName} observando`;
    }
    if (payload.theme) {
      state.theme = payload.theme;
      document.documentElement.setAttribute("data-theme", state.theme);
    }
    launchActivity(payload.gameId || state.gameId);
  });

  launchActivity(state.gameId);
})();
