# TabScribe

Extensión de Chrome que graba una pestaña (el audio, tu micrófono, capturas de pantalla y, en Teams Web, los subtítulos con el nombre de quien habla) y lo guarda todo en una carpeta de tu PC, en formatos abiertos, para que lo proceses con la herramienta que quieras: transcribir, resumir, archivar…

Funciona con cualquier pestaña que reproduzca audio: reuniones en Teams, Meet o Zoom web, webinars, vídeos…

## Instalación

1. `chrome://extensions` → activa el **Modo de desarrollador**.
2. **Cargar descomprimida** → elige esta carpeta.
3. Fija el icono en la barra.
4. En **Opciones**:
   - Pulsa **Conceder permiso de micrófono** (solo una vez).
   - En *Exportación*, pulsa **Elegir carpeta…**. La extensión escribirá ahí directamente, sin pasar por las descargas de Chrome. Cuando Chrome pida confirmar el acceso, elige *Permitir en cada visita*.

Requiere Chrome 116 o superior.

## Uso

1. Abre la pestaña que quieres grabar. En Teams Web, activa los subtítulos en directo (Más → Idioma y voz → Activar subtítulos en directo) si quieres que se guarde quién dice qué.
2. Icono → **Grabar esta pestaña**. El popup muestra el tiempo, los niveles de la pestaña y del micro, las capturas guardadas y los subtítulos recibidos.
3. Puedes cerrar el popup; la grabación continúa (`REC` en el icono).
4. Icono → **Detener y guardar**. Se abre la página de la grabación y se exporta sola a la carpeta de destino.

Si cierras la pestaña grabada, la grabación se guarda y se exporta igualmente.

## Qué se exporta

```
<carpeta de destino>\2026-12-14 15.00 Reunión semanal\
  audio.webm             pestaña + micro mezclados
  audio-pestana.webm     solo la pestaña
  audio-micro.webm       solo tu micrófono
  capturas\00-03-15.jpg  una captura por cambio de pantalla; el nombre es el minuto
  subtitulos-teams.json  subtítulos de Teams con autor (si los había)
  reunion.json           metadatos; se escribe el último
```

Tener las pistas por separado facilita transcribir: todo lo que hay en `audio-micro.webm` lo has dicho tú, y `audio-pestana.webm` contiene solo al resto.

### `reunion.json`

```json
{
  "app": "TabScribe",
  "version": 2,
  "title": "Reunión semanal | Microsoft Teams",
  "url": "https://teams.microsoft.com/...",
  "isTeams": true,
  "startedAt": "2026-12-14T15:00:03+01:00",
  "durationMs": 1843000,
  "myName": "Yo",
  "files": {
    "mix": "audio.webm",
    "tab": "audio-pestana.webm",
    "mic": "audio-micro.webm",
    "captions": "subtitulos-teams.json"
  },
  "screenshots": [{ "file": "capturas/00-00-01.jpg", "tMs": 1500 }]
}
```

`mic` y `captions` valen `null` si no hay micro o no se recibieron subtítulos. Como `reunion.json` se escribe el último, su presencia indica que la carpeta está completa.

### `subtitulos-teams.json`

```json
[{ "speaker": "Ana López", "text": "Buenos días, empezamos.", "startMs": 6500, "endMs": 10000 }]
```

Los tiempos (`tMs`, `startMs`, `endMs`) son milisegundos desde el inicio de la grabación, igual que en los audios. `startMs` es cuando apareció el subtítulo y `endMs` la última vez que Teams lo corrigió.

## Opciones

- **Micrófono:** activar o desactivar, elegir dispositivo y la etiqueta con la que se te identifica (`myName`).
- **Capturas:** intervalo (5 s por defecto), cuánto tiene que cambiar la imagen para guardarla (2 % de píxeles por defecto; con 0 % se guardan todas), ancho máximo (por defecto la resolución real de la pestaña, hasta 3840 px) y calidad JPEG (90 %).
- **Teams:** leer o no los subtítulos. En *Avanzado* están los selectores CSS por si Microsoft cambia el HTML.
- **Exportación:** carpeta de destino (File System Access API). Si no se elige ninguna, se usan las descargas de Chrome hacia `Descargas\<subcarpeta>\`. En ese caso conviene desactivar *Preguntar dónde guardar cada archivo* en `chrome://settings/downloads`.

## Cómo funciona

- **Captura.** `chrome.tabCapture` da el audio y el vídeo de la pestaña. La grabación ocurre en un documento offscreen (MV3). Mientras Chrome captura la pestaña, la silencia; la extensión vuelve a enviar ese audio a los altavoces para que sigas oyéndola.
- **Audio.** `MediaRecorder` graba en Opus/WebM tres pistas: la mezcla, la pestaña sola y el micro solo (con cancelación de eco).
- **Capturas.** El vídeo de la pestaña se pide a su resolución real (tamaño en px CSS × `devicePixelRatio`). Cada N segundos se toma un fotograma y se compara, en miniatura (64×36, escala de grises), con la última captura guardada. Solo se guarda si cambia lo suficiente: así se queda con los cambios de diapositiva o de pantalla compartida y no con cientos de imágenes casi iguales.
- **Subtítulos de Teams.** Al empezar a grabar una pestaña de Teams, se inyecta `content/teams-captions.js` con `chrome.scripting`, usando el permiso temporal `activeTab`, así que no hace falta ningún permiso permanente sobre Teams. El script solo **lee** el panel de subtítulos con un `MutationObserver` (no modifica la página) y envía cada frase con su autor y sus tiempos.
- **Almacenamiento.** Cada grabación se guarda también en IndexedDB de la extensión: desde **Grabaciones** se puede volver a exportar o borrar.

## Herramienta opcional: `processor/`

`processor/tabscribe_process.py` es un ejemplo de cómo consumir la carpeta exportada. Está pensado para Linux/WSL y usa [WhisperX](https://github.com/m-bain/whisperX):

1. Transcribe y diariza `audio-pestana.webm`.
2. Transcribe `audio-micro.webm` como `myName`.
3. Si hay `subtitulos-teams.json`, da nombre real a cada hablante diarizado. Para ello busca el autor cuyos subtítulos coinciden con sus frases en tiempo y palabras.
4. Escribe `transcripcion.json` y `transcripcion.md` en la misma carpeta.

```bash
sudo apt install -y ffmpeg python3-venv
cd processor && ./install.sh          # venv con WhisperX + comando tabscribe-process
tabscribe-process --help
```

La diarización necesita un token de Hugging Face, con las condiciones del modelo de pyannote que use WhisperX aceptadas. El token va en `~/.config/tabscribe/config.json`. La extensión no depende de esta herramienta: cualquier otro flujo que lea la carpeta sirve.

## Limitaciones

- Solo graba pestañas de Chrome: no sirve para aplicaciones de escritorio.
- **Usa auriculares**: con altavoces, el micro recoge también lo que suena en la pestaña.
- El micrófono se graba aunque estés silenciado en la web: la extensión tiene su propia captura.
- La lectura de subtítulos depende del HTML de Teams y puede dejar de funcionar si cambia.
- Las capturas incluyen todo lo que se vea en la pestaña.

## Privacidad

Nada sale de tu equipo: no hay servidores ni telemetría. Avisa a los participantes antes de grabar y respeta las normas que te apliquen.
