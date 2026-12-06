'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
function isoSeconds(file, decodedSeconds = 0) {
  const fd = fs.openSync(file, 'r'),
    size = fs.fstatSync(fd).size;
  let seconds = 0,
    media = false,
    fragmented = false;
  function bytes(i, n) {
    const b = Buffer.alloc(n);
    if (fs.readSync(fd, b, 0, n, i) !== n)
      throw Error('Оборван видеоконтейнер');
    return b;
  }
  function scan(start, end, nested) {
    for (let pos = start; pos < end;) {
      if (pos + 8 > end) throw Error('Оборван заголовок видео');
      const h = bytes(pos, 8),
        tag = h.toString('ascii', 4, 8);
      let n = h.readUInt32BE(),
        head = 8;
      if (n === 1) {
        n = Number(bytes(pos + 8, 8).readBigUInt64BE());
        head = 16;
      } else if (!n) n = end - pos;
      if (!Number.isSafeInteger(n) || n < head || pos + n > end)
        throw Error('Повреждён блок ' + tag);
      if (!nested && tag === 'mdat' && n > head) media = true;
      if (!nested && tag === 'moof') fragmented = true;
      if (!nested && tag === 'moov') scan(pos + head, pos + n, true);
      if (nested && tag === 'mvhd') {
        const v = bytes(pos + head, 1)[0];
        if (v > 1 || n - head < (v ? 32 : 20))
          throw Error('Некорректная длительность');
        const b = bytes(pos + head, v ? 32 : 20),
          scale = b.readUInt32BE(v ? 20 : 12);
        if (scale)
          seconds =
            (v ? Number(b.readBigUInt64BE(24)) : b.readUInt32BE(16)) / scale;
      }
      pos += n;
    }
  }
  try {
    scan(0, size, false);
  } finally {
    fs.closeSync(fd);
  }
  if (fragmented && seconds === 0 && decodedSeconds > 0)
    seconds = decodedSeconds;
  if (!media || !(seconds > 0 && Number.isFinite(seconds)))
    throw Error('Не подтверждены видеоданные и длительность');
  return seconds;
}
function decoderPath() {
  if (process.env.SF_INBOX_FFMPEG) return process.env.SF_INBOX_FFMPEG;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const local = path.join(process.env.LOCALAPPDATA, 'SF inbox', 'bin', 'ffmpeg.exe');
    if (fs.existsSync(local)) return local;
  }
  return 'ffmpeg';
}
function inspectVideo(file, decoder = decoderPath()) {
  const r = spawnSync(
    decoder,
    [
      '-nostdin',
      '-hide_banner',
      '-v',
      'info',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 45000 },
  );
  if (r.error?.code === 'ENOENT') {
    if (!/\.(mp4|mov|m4v|qt)$/i.test(file))
      throw Error('Для проверки формата нужен FFmpeg');
    return { seconds: isoSeconds(file), decoded: false };
  }
  const m = (r.stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (r.status !== 0 || !m || !/frame=\s*1\b/.test(r.stderr))
    throw Error('FFmpeg не подтвердил воспроизведение видео');
  const decodedSeconds = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return {
    seconds: /\.(mp4|mov|m4v|qt)$/i.test(file)
      ? isoSeconds(file, decodedSeconds)
      : decodedSeconds,
    decoded: true,
  };
}
function milliseconds(s) {
  const m = s.match(/^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/);
  return m
    ? ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 +
        Number(m[4])
    : NaN;
}
function checkVtt(bytes, seconds) {
  const data = bytes
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trimEnd(),
    blocks = data.split(/\n[ \t]*\n+/),
    errors = [],
    review = [],
    cues = [],
    ids = new Set();
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(blocks[0] || ''))
    errors.push('Нет заголовка WEBVTT');
  let furthest = 0,
    prior;
  const max = Number(seconds) * 1000;
  for (const block of blocks.slice(1)) {
    if (/^(NOTE(?:\s|$)|STYLE(?:\n|$)|REGION(?:\n|$))/.test(block)) continue;
    const lines = block.split('\n');
    let id = '';
    if (!lines[0].includes('-->')) id = lines.shift();
    const m = (lines.shift() || '').match(/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/);
    if (!m) {
      errors.push('Некорректная строка времени ' + (id || block.slice(0, 40)));
      continue;
    }
    const start = milliseconds(m[1]),
      end = milliseconds(m[2]),
      text = lines
        .join(' ')
        .replace(/<[^>]*>/g, '')
        .trim(),
      at = m[1] + '–' + m[2];
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      errors.push(at + ' · неверный интервал');
    if (max > 0 && end > Math.round(max))
      errors.push(at + ' · за концом видео');
    if (start < furthest) errors.push(at + ' · наложение или нарушен порядок');
    if (!text) errors.push(at + ' · пустая реплика');
    if (id && ids.has(id)) errors.push(at + ' · повтор идентификатора ' + id);
    if (id) ids.add(id);
    if (prior && prior.text === text)
      review.push(at + ' · сверить повтор по звуку');
    if (start - furthest > 15000)
      review.push(
        at +
          ' · сверить предшествующую паузу ' +
          ((start - furthest) / 1000).toFixed(1) +
          ' с',
      );
    if (/продолжение следует/iu.test(text))
      review.push(at + ' · сверить фразу по звуку');
    if (Number.isFinite(end)) furthest = Math.max(furthest, end);
    prior = { start, end, text };
    cues.push(prior);
  }
  if (!cues.length) errors.push('Нет реплик');
  else if (!cues.some((x) => /[а-яё]/iu.test(x.text)))
    review.push('Русский текст не подтверждён');
  if (max > 0 && max - furthest > 15000)
    review.push('Сверить конец после ' + (furthest / 1000).toFixed(3) + ' с');
  return { cues: cues.length, errors, review, durationChecked: max > 0 };
}
module.exports = { isoSeconds, inspectVideo, checkVtt, decoderPath };
