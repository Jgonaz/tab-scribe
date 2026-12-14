#!/usr/bin/env bash
# Instala tabscribe-process en esta distro WSL:
#   - venv en ~/.local/share/tabscribe/venv con WhisperX
#   - comando ~/.local/bin/tabscribe-process
#   - config en ~/.config/tabscribe/config.json (si no existe)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV="$HOME/.local/share/tabscribe/venv"
BIN="$HOME/.local/bin"
CONF_DIR="$HOME/.config/tabscribe"

if ! command -v ffmpeg >/dev/null; then
  echo "Falta ffmpeg. Instálalo con: sudo apt update && sudo apt install -y ffmpeg" >&2
  exit 1
fi
if ! python3 -c 'import venv' 2>/dev/null; then
  echo "Falta python3-venv. Instálalo con: sudo apt install -y python3-venv" >&2
  exit 1
fi

mkdir -p "$(dirname "$VENV")" "$BIN" "$CONF_DIR"
[ -d "$VENV" ] || python3 -m venv "$VENV"
"$VENV/bin/pip" install --upgrade pip
"$VENV/bin/pip" install --upgrade whisperx

install -m 0755 "$HERE/tabscribe_process.py" "$HOME/.local/share/tabscribe/tabscribe_process.py"
cat > "$BIN/tabscribe-process" <<EOF
#!/usr/bin/env bash
exec "$VENV/bin/python" "$HOME/.local/share/tabscribe/tabscribe_process.py" "\$@"
EOF
chmod +x "$BIN/tabscribe-process"

if [ ! -f "$CONF_DIR/config.json" ]; then
  WINUSER="$(cmd.exe /c 'echo %USERNAME%' 2>/dev/null | tr -d '\r' || true)"
  ROOT="/mnt/c/Users/${WINUSER:-TU_USUARIO}/Downloads/TabScribe"
  cat > "$CONF_DIR/config.json" <<EOF
{
  "root": "$ROOT",
  "model": "large-v3-turbo",
  "language": "es",
  "hf_token": "",
  "teams_name": null
}
EOF
  chmod 600 "$CONF_DIR/config.json"
  echo "Config creada en $CONF_DIR/config.json: añade tu token de Hugging Face en \"hf_token\"."
fi

"$VENV/bin/python" -c 'import torch; print("GPU (CUDA) disponible:", torch.cuda.is_available())'
case ":$PATH:" in *":$BIN:"*) ;; *) echo "Añade $BIN al PATH (p. ej. en ~/.bashrc)." ;; esac
echo "Listo: tabscribe-process --help"
