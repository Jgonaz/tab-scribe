# TabScribe

Extensión de Chrome que graba una pestaña (el audio, tu micrófono, capturas de pantalla y, en Teams Web, los subtítulos con el nombre de quien habla) y lo guarda todo en una carpeta de tu PC, en formatos abiertos, para que lo proceses con la herramienta que quieras: transcribir, resumir, archivar…

Funciona con cualquier pestaña que reproduzca audio: reuniones en Teams, Meet o Zoom web, webinars, vídeos…

## Paso a paso

### 1. Instalar la extensión

En `chrome://extensions`, activa **Modo de desarrollador** (arriba a la derecha), pulsa **Cargar descomprimida** y elige la carpeta del repositorio. Fija el icono de TabScribe en la barra de Chrome. Requiere Chrome 116 o superior.

![Página de extensiones de Chrome con TabScribe cargada](docs/img/01-extensiones.png)

### 2. Configurarla (una sola vez)

Abre **Opciones** desde el popup:

- **Micrófono → Conceder permiso de micrófono** y acepta el aviso de Chrome.
- **Exportación → Elegir carpeta…**: la extensión escribirá ahí directamente, sin pasar por las descargas de Chrome. La primera vez que exporte, Chrome pedirá confirmar el acceso: elige *Permitir en cada visita*.
- **Teams → Vocabulario habitual**: siglas, nombres de productos y de sistemas, nombres de compañeros… Se incluye en la transcripción para poder corregir lo que los subtítulos escriban mal.
- Pulsa **Guardar**.

![Opciones de TabScribe](docs/img/02-opciones.png)

### 3. Comprobar el micrófono

Si el micrófono no tiene permiso, el popup muestra un aviso en rojo: si grabas así, tu voz no quedará en la grabación. Pulsa **Conceder permiso de micrófono**; si Chrome lo tiene bloqueado, se abre una página que explica cómo desbloquearlo. Si una grabación arranca sin micro, el popup lo indica con **Grabando SIN tu micrófono**.

![Popup con el aviso de micrófono sin permiso](docs/img/03-popup-sin-micro.png)

### 4. Grabar

1. Abre la pestaña que quieres grabar. En Teams Web, entra en la reunión y activa los subtítulos en directo (**Más → Idioma y voz → Activar subtítulos en directo**); solo los ves tú.
2. Icono de TabScribe → **Grabar esta pestaña**.
3. Comprueba que se mueven las barras de **Pestaña** y **Mi micro**, y que suben los contadores de capturas y subtítulos. Si al minuto no llega ningún subtítulo de Teams, el popup te avisa.
4. Puedes cerrar el popup; la grabación sigue (`REC` en el icono).

![Popup durante una grabación](docs/img/04-popup-grabando.png)

### 5. Detener y revisar

Icono → **Detener y guardar**. Se abre la página de la grabación, que se exporta sola a la carpeta de destino. Desde ahí puedes escucharla, ver las capturas y los subtítulos, volver a exportarla o borrarla. Todas las grabaciones quedan en **Grabaciones** (enlace del popup).

Si cierras la pestaña grabada, la grabación se guarda y se exporta igualmente.

![Página de una grabación exportada](docs/img/05-grabacion.png)

## Qué se exporta

```
<carpeta de destino>\2026-12-14 15.00 Reunión semanal\
  audio.webm             pestaña + micro mezclados
  audio-pestana.webm     solo la pestaña
  audio-micro.webm       solo tu micrófono
  capturas\00-03-15.jpg  una captura por cambio de pantalla; el nombre es el minuto
  subtitulos-teams.json  subtítulos de Teams con autor (si los había)
  transcripcion-teams.md transcripción legible generada con los subtítulos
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
    "captions": "subtitulos-teams.json",
    "transcript": "transcripcion-teams.md"
  },
  "transcriptSource": "teams-live-captions",
  "transcriptNotice": "Transcripción generada a partir de los subtítulos automáticos de Teams…",
  "glossary": ["Kubernetes", "SSO"],
  "screenshots": [{ "file": "capturas/00-00-01.jpg", "tMs": 1500 }]
}
```

`mic`, `captions` y `transcript` valen `null` si no hay micro o no se recibieron subtítulos. `glossary` es el *Vocabulario habitual* de Opciones. Como `reunion.json` se escribe el último, su presencia indica que la carpeta está completa.

### `subtitulos-teams.json`

```json
[{ "speaker": "Ana López", "text": "Buenos días, empezamos.", "startMs": 6500, "endMs": 10000 }]
```

Los tiempos (`tMs`, `startMs`, `endMs`) son milisegundos desde el inicio de la grabación, igual que en los audios. `startMs` es cuando apareció el subtítulo y `endMs` la última vez que Teams lo corrigió.

### `transcripcion-teams.md`

Transcripción en Markdown a partir de los subtítulos: frases seguidas del mismo hablante unidas, con su minuto y las capturas intercaladas donde ocurren. Empieza con un aviso y con el vocabulario habitual.

Los subtítulos automáticos de Teams fallan sobre todo en tecnicismos, siglas, comandos, nombres de productos y de sistemas internos, nombres propios y palabras en inglés dentro de frases en español. El aviso de la cabecera (también en `reunion.json` → `transcriptNotice`) pide a quien procese la transcripción, sea una persona o un LLM, que trate lo que no encaje como posible error de reconocimiento. El término correcto se infiere por su parecido fonético y por el contexto (vocabulario, capturas, tema de la reunión), y las correcciones dudosas se señalan. Ejemplo: "cubernetes" → *Kubernetes*.

## Opciones

- **Micrófono:** activar o desactivar, conceder el permiso, elegir dispositivo y la etiqueta con la que se te identifica (`myName`).
- **Capturas:** intervalo (5 s por defecto), cuánto tiene que cambiar la imagen para guardarla (2 % de píxeles por defecto; con 0 % se guardan todas), ancho máximo (por defecto la resolución real de la pestaña, hasta 3840 px) y calidad JPEG (90 %).
- **Teams:** leer o no los subtítulos, y el *Vocabulario habitual* que se adjunta a la transcripción. En *Avanzado* están los selectores CSS por si Microsoft cambia el HTML.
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
