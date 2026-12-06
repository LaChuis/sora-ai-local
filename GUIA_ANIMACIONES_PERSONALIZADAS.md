# 🎬 Guía Completa: Creación e Integración de Animaciones 3D Personalizadas para Sora

Esta guía te explica paso a paso cómo crear o descargar animaciones fluidas y con calidad profesional hechas a mano, para reemplazar las animaciones calculadas por código.

---

## 🌟 1. El Formato Estándar: `.VRMA` (VRM Animation)
El formato oficial para animar avatares VRM es **`.vrma`**:
- **Compatibilidad total**: Aplica la animación al esqueleto humanoide del avatar sin importar la altura o proporciones exactas del modelo.
- **Físicas y mirada vivas**: Mientras el archivo `.vrma` mueve los huesos principales (brazos, torso, piernas, cuello), el pelo y la ropa siguen moviéndose de forma reactiva con el viento (`VRMSpringBone`) y los ojos siguen mirando al cursor (`VRMLookAt`).

---

## 🚀 2. Método Rápido y Gratuito: Adobe Mixamo (Calidad AAA)
Mixamo cuenta con miles de animaciones profesionales de captura de movimiento (MoCap) listas para usar.

### Paso a paso:
1. Entra en [https://www.mixamo.com](https://www.mixamo.com) e inicia sesión con una cuenta de Adobe gratuita.
2. Haz clic en **Upload Character** y sube tu avatar (o exporta tu modelo como `.fbx` o usa un maniquí base como el X-Bot).
3. Busca y elige la animación que desees:
   - **Idles vivos**: `Female Idle`, `Casual Idle`, `Breathing Idle`. *(Nota: Marca la casilla **In Place** para que no se desplace de las coordenadas (0,0,0))*.
   - **Conversación**: `Talking`, `Explaining`, `Arguing`, `Acknowledging`.
   - **Expresiones**: `Waving`, `Victory`, `Cheering`, `Thinking`, `Defeat`.
4. Haz clic en **Download**:
   - Formato: **FBX (.fbx)**
   - Skin: **Without Skin** (o With Skin, ambos funcionan).
   - Frames per second: **30 FPS** o **60 FPS**.
5. **¡Listo! No necesitas convertir nada ni pasar por Blender**:
   - Suelta el archivo `.fbx` directamente dentro de `frontend-pet/animations/`.
   - El motor de Sora retargetea automáticamente los huesos (`mixamorig` ➔ `VRM humanoid`) y escala la altura de cadera y extremidades a la perfección para cualquier modelo VRM.
   - En el Panel de Control (`control.html`), ve a la pestaña **Avatar 3D & Gestos** y podrás activar tus bailes y poses con un solo clic.

---

## 🎨 3. Método Totalmente a Mano: Blender con VRM Addon
Si quieres esculpir cada fotograma, respiración, curva de hombros o gesto de dedos a tu gusto:

### Requisitos:
1. Descarga e instala Blender (versión 3.6 o 4.x).
2. Descarga el plugin gratuito: [VRM Addon for Blender](https://github.com/saturday06/VRM-Addon-for-Blender).
3. En Blender, ve a **Edit > Preferences > Add-ons > Install** y selecciona el `.zip` del addon.

### Proceso de animación:
1. **Importar**: Archivo ➔ Importar ➔ **VRM (.vrm)**.
2. **Pose Mode**: Selecciona el esqueleto humanoide y presiona `Ctrl + Tab` para entrar en **Pose Mode**.
3. **Graph Editor y Curvas Bézier**:
   - Abre la ventana **Dope Sheet** o **Graph Editor**.
   - Coloca la aguja en el fotograma 1, ajusta los huesos y presiona `I` (Insert Keyframe ➔ Rotation).
   - Avanza al fotograma 30, mueve el torso y clavículas para simular la respiración o inclinación.
   - En el Graph Editor, suaviza las tangentes para que la aceleración y desaceleración sean completamente orgánicas (evita movimientos rígidos y lineales).
4. **Exportar**:
   - Archivo ➔ Exportar ➔ **VRM Animation (.vrma)**.
   - Guarda el archivo directamente en `frontend-pet/animations/`.

---

## ⚡ 4. Método Inteligente: Cascadeur (Física por IA)
[Cascadeur](https://cascadeur.com) es un software gratuito para animadores donde solo tienes que definir las poses clave y su motor de Inteligencia Artificial calcula:
- Centro de masa y balance real de peso.
- Inercia y trayectorias parabólicas continuas.
- Movimiento compensatorio en caderas y hombros.
Puedes exportar en FBX/GLTF e importarlo directamente a Sora.

---

## 📁 5. Convención de Nombres de Archivo para Sora
Coloca tus animaciones en `frontend-pet/animations/`:

| Nombre de Archivo | Cuándo se reproduce |
| :--- | :--- |
| `idle.vrma` / `idle.glb` | Reposo continuo y respiración natural en el escritorio |
| `hablando.vrma` / `hablando.glb` | Mientras Sora lee o habla una respuesta con voz |
| `pensando.vrma` / `pensando.glb` | Mientras el modelo de IA procesa una orden compleja |
| `celebrando.vrma` / `celebrando.glb` | Al completar una tarea o felicitar al usuario |
| `saludo.vrma` / `saludo.glb` | Al despertar, iniciar la aplicación o con Alt+S |
| `timida.vrma` / `timida.glb` | Respuestas de halagos, timidez o afecto |
| `estirarse.vrma` / `estirarse.glb` | Durante pausas ociosas prolongadas |

Cuando un archivo esté presente en la carpeta, el motor de Three.js lo reproducirá de inmediato con transiciones suaves (`crossFadeTo`).
