'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { readJSON, hashValue, fileHash, atomic } = require('./files.cjs');
async function download(requestFile, destination) {
  const req = readJSON(requestFile),
    url = new URL(req.url);
  if (url.protocol !== 'https:' || url.username || url.password || !req.assetId)
    throw Error('Нужны HTTPS-ссылка на файл и подтверждённый assetId');
  if (!req.sha256 && !(Number(req.bytes) > 0))
    throw Error(
      'Для прямой ссылки укажите размер в байтах или SHA-256 оригинала',
    );
  destination = path.resolve(destination);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  function verify(p) {
    return (
      (!req.bytes || fs.statSync(p).size === Number(req.bytes)) &&
      (!req.sha256 || fileHash(p) === req.sha256.toLowerCase())
    );
  }
  const id = hashValue(String(req.assetId)).slice(0, 16),
    partial = destination + '.' + id + '.part',
    meta = partial + '.json',
    receipt = destination + '.sf-inbox-download.json';
  const db = new DatabaseSync(destination + '.sf-inbox-transfer.sqlite');
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    if (fs.existsSync(destination)) {
      const old = fs.existsSync(receipt) ? readJSON(receipt) : {};
      if (
        !verify(destination) ||
        !(
          req.sha256 ||
          (old.asset === id && old.sha256 === fileHash(destination))
        )
      )
        throw Error('Существующий файл не подтверждён как тот же оригинал');
      return { file: destination, reused: true };
    }
    const prev = fs.existsSync(meta) ? readJSON(meta) : {},
      have = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
    if (!(have && (prev.asset === id || req.sha256) && verify(partial))) {
      const strong = prev.etag && !prev.etag.startsWith('W/'),
        resume = have > 0 && strong && prev.asset === id;
      const headers = { 'Accept-Encoding': 'identity' };
      if (resume) {
        headers.Range = 'bytes=' + have + '-';
        headers['If-Range'] = prev.etag;
      }
      let current = url,
        response;
      for (let n = 0; n < 7; n++) {
        response = await fetch(current, {
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(4 * 60 * 60 * 1000),
        });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const next = new URL(response.headers.get('location'), current);
        await response.body?.cancel();
        if (next.protocol !== 'https:' || next.username || next.password)
          throw Error('Неподдерживаемая переадресация');
        current = next;
      }
      if (![200, 206].includes(response.status)) {
        await response.body?.cancel();
        throw Error(
          'Загрузка вернула HTTP ' +
            response.status +
            '. Для ссылки с авторизацией используйте штатное скачивание в выбранном браузере.',
        );
      }
      if (/text\/html/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        throw Error('Получена HTML-страница вместо файла');
      }
      const append = response.status === 206;
      if (
        append &&
        (!resume ||
          response.headers.get('etag') !== prev.etag ||
          !new RegExp('^bytes ' + have + '-').test(
            response.headers.get('content-range') || '',
          ))
      ) {
        await response.body?.cancel();
        throw Error('Сервер не подтвердил продолжение того же оригинала');
      }
      atomic(
        meta,
        JSON.stringify({ asset: id, etag: response.headers.get('etag') || '' }),
      );
      await pipeline(
        Readable.fromWeb(response.body),
        fs.createWriteStream(partial, { flags: append ? 'a' : 'w' }),
      );
    }
    if (!verify(partial))
      throw Error('Размер или контрольная сумма скачанного файла расходятся');
    const digest = fileHash(partial);
    atomic(
      receipt,
      JSON.stringify({
        asset: id,
        sha256: digest,
        bytes: fs.statSync(partial).size,
      }),
    );
    fs.copyFileSync(partial, destination, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(partial);
    if (fs.existsSync(meta)) fs.unlinkSync(meta);
    return {
      file: destination,
      bytes: fs.statSync(destination).size,
      sha256: digest,
    };
  } finally {
    db.close();
  }
}
module.exports = { download };
