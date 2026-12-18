"""Página web mínima de control remoto para Sora (se sirve solo con token local)."""

from __future__ import annotations

import json

_PAGE = """<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sora Remoto</title>
<style>
  :root { color-scheme: dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 20px; background: #0e1118; color: #eef1f7; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .hint { font-size: 13px; color: #9aa4b5; margin: 0 0 16px; }
  form { display: flex; gap: 8px; margin-bottom: 12px; }
  input[type=text] { flex: 1; padding: 10px; border-radius: 8px; border: 1px solid #2a3244; background: #151a25; color: inherit; font-size: 15px; }
  button { padding: 10px 12px; border-radius: 8px; border: 1px solid #2a3244; background: #232c40; color: inherit; font-size: 14px; cursor: pointer; }
  button.primary { background: #3b82f6; border-color: #3b82f6; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  #reply { white-space: pre-wrap; font-size: 14px; line-height: 1.5; background: #151a25; border: 1px solid #2a3244; border-radius: 10px; padding: 12px; min-height: 48px; }
</style>
</head>
<body>
<h1>Sora Remoto</h1>
<p class="hint">Envía un mensaje a Sora desde este dispositivo.</p>
<form id="f">
  <input id="q" type="text" placeholder="Escribe tu petición..." autocomplete="off" />
  <button class="primary" type="submit">Enviar</button>
</form>
<div class="row">
  <button type="button" data-say="pausa la música">Pausa música</button>
  <button type="button" data-say="reanuda la música">Reanuda música</button>
  <button type="button" data-say="qué está sonando">Qué está sonando</button>
  <button type="button" data-say="apaga las luces">Apagar luces</button>
  <button type="button" data-say="enciende las luces">Encender luces</button>
  <button type="button" data-say="qué hora es">Qué hora es</button>
</div>
<div id="reply">Listo para recibir órdenes.</div>
<script>
const TOKEN = __TOKEN__;
async function send(text) {
  if (!text) return;
  const out = document.getElementById("reply");
  out.textContent = "Enviando...";
  try {
    const res = await fetch("/integrations/commands", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sora-Token": TOKEN },
      body: JSON.stringify({ texto: text, origen: "remoto", hablar: true }),
    });
    const data = await res.json().catch(() => ({}));
    out.textContent = data.respuesta || data.error || ("HTTP " + res.status);
  } catch (err) {
    out.textContent = "Error: " + err.message;
  }
}
document.getElementById("f").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("q");
  send(input.value.trim());
  input.value = "";
});
document.querySelectorAll("[data-say]").forEach((btn) => {
  btn.addEventListener("click", () => send(btn.getAttribute("data-say")));
});
</script>
</body>
</html>
"""


def render_remote_page(token: str) -> str:
    return _PAGE.replace("__TOKEN__", json.dumps(token))
