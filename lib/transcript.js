// Transcripción legible a partir de los subtítulos automáticos de Teams.
import { fmtClock } from './util.js';

export const TRANSCRIPT_NOTICE =
  'Transcripción generada a partir de los subtítulos automáticos de Teams (reconocimiento de voz en directo). ' +
  'Contiene errores, sobre todo en tecnicismos, siglas, comandos, nombres de productos y sistemas internos, ' +
  'nombres propios y palabras en inglés dentro de frases en español. Al procesarla, trata las palabras que no ' +
  'encajen con el contexto como posibles errores de reconocimiento: infiere el término correcto por su parecido ' +
  'fonético y por el contexto (vocabulario habitual, capturas de pantalla, tema de la reunión y lo que sepas del ' +
  'proyecto), y señala las correcciones dudosas en lugar de darlas por seguras.';

export function parseGlossary(text) {
  return String(text || '')
    .split(/[\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Une frases consecutivas del mismo hablante (hueco < gapMs). */
export function mergeCaptions(captions, gapMs = 3000) {
  const out = [];
  for (const c of [...captions].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1);
    if (last && last.speaker === c.speaker && c.startMs - last.endMs <= gapMs) {
      last.text = `${last.text} ${c.text}`;
      last.endMs = Math.max(last.endMs, c.endMs);
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

/**
 * @param meta     { title, startedAt (ISO), durationMs, url }
 * @param captions [{ speaker, text, startMs, endMs }]
 * @param shots    [{ file, tMs }]
 * @param glossary [string]
 */
export function buildCaptionsTranscript(meta, captions, shots, glossary) {
  const lines = [
    `# ${meta.title}`,
    '',
    `- Fecha: ${meta.startedAt}`,
    `- Duración: ${fmtClock(meta.durationMs)}`,
    '- Fuente: subtítulos automáticos de Teams',
  ];
  if (meta.url) lines.push(`- Origen: ${meta.url}`);
  lines.push('', `> [!warning] Transcripción automática`, `> ${TRANSCRIPT_NOTICE}`, '');
  if (glossary.length) {
    lines.push('## Vocabulario habitual', '', 'Términos que suelen salir y que los subtítulos pueden haber escrito mal:', '');
    for (const g of glossary) lines.push(`- ${g}`);
    lines.push('');
  }
  const speakers = [...new Set(captions.map((c) => c.speaker).filter(Boolean))];
  if (speakers.length) lines.push('## Participantes que hablan', '', ...speakers.map((s) => `- ${s}`), '');
  lines.push('## Transcripción', '');

  const sortedShots = [...shots].sort((a, b) => a.tMs - b.tMs);
  let si = 0;
  for (const c of mergeCaptions(captions)) {
    while (si < sortedShots.length && sortedShots[si].tMs <= c.startMs) {
      lines.push(`> Captura ${fmtClock(sortedShots[si].tMs)}: \`${sortedShots[si].file}\``, '');
      si++;
    }
    lines.push(`**[${fmtClock(c.startMs)}] ${c.speaker || '¿?'}:** ${c.text}`, '');
  }
  for (; si < sortedShots.length; si++) lines.push(`> Captura ${fmtClock(sortedShots[si].tMs)}: \`${sortedShots[si].file}\``, '');
  return lines.join('\n');
}
