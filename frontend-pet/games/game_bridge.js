(function () {
  class GameEventBridge {
    constructor(opts = {}) {
      this.cooldownMs = Number(opts.cooldownMs || 12000);
      this.lastEmitAt = 0;
      this.isSpeaking = false;
      this.getSora = opts.getSora || (() => null);
      this.getVoiceMode = opts.getVoiceMode || (() => "auto");
      this.onReaction = opts.onReaction || (() => {});
      this.onScoresUpdated = opts.onScoresUpdated || (() => {});
      this.onVisualState = opts.onVisualState || (() => {});
      this.playAudio = opts.playAudio || (() => Promise.resolve());
    }

    async emit(gameId, eventName, detail = "") {
      const sora = this.getSora();
      if (!sora?.id) return null;
      const now = Date.now();
      if (this.isSpeaking || now - this.lastEmitAt < this.cooldownMs) {
        return null;
      }
      this.lastEmitAt = now;

      const res = await window.controlAPI?.sorasApi?.({
        method: "POST",
        path: `/soras/${encodeURIComponent(sora.id)}/game-react`,
        body: {
          game_id: gameId,
          event: eventName,
          detail,
          voice_mode: this.getVoiceMode(),
        },
      });
      if (!res?.ok || !res.data?.text) return null;

      this.onReaction(res.data);
      if (res.data.visual_state) {
        this.onVisualState(res.data.visual_state, res.data.emotion_tag || "");
      }
      if (res.data.audio_base64) {
        this.isSpeaking = true;
        try {
          await this.playAudio(res.data.audio_base64);
        } finally {
          this.isSpeaking = false;
        }
      }
      return res.data;
    }

    async recordScore(gameId, { winner = "", score = 0 } = {}) {
      const sora = this.getSora();
      if (!sora?.id) return null;
      const res = await window.controlAPI?.sorasApi?.({
        method: "POST",
        path: `/games/${encodeURIComponent(gameId)}/score`,
        body: { sora_id: sora.id, winner, score },
      });
      if (res?.ok && res.data?.scores) {
        this.onScoresUpdated(res.data.scores);
      }
      return res?.data || null;
    }

    async fetchScores() {
      const sora = this.getSora();
      if (!sora?.id) return {};
      const res = await window.controlAPI?.sorasApi?.({
        method: "GET",
        path: `/games/scores?sora_id=${encodeURIComponent(sora.id)}`,
      });
      const scores = res?.data?.scores || {};
      this.onScoresUpdated(scores);
      return scores;
    }
  }

  window.SoraGameBridge = GameEventBridge;
})();
