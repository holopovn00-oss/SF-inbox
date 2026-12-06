'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  zlib = require('node:zlib');
function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function xml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
function label(value) {
  const raw = String(value ?? '')
      .normalize('NFC')
      .trim(),
    name = raw
      .replace(/\s*:\s*/g, ' — ')
      .replace(/[<>"/\\|?*\u0000-\u001f]/g, '—')
      .replace(/[ .]+$/g, '');
  if (!name || /^\.+$/.test(name)) throw Error('Пустое или недопустимое имя');
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    ? '_' + name
    : name;
}
function shortTitle(title) {
  return (
    String(title)
      .replace(/^(?:урок\s*№?\s*)?\d+(?:\.\d+)*[.)]\s+/iu, '')
      .trim() || title
  );
}
function titleKey(title) {
  const name = String(title || '')
    .normalize('NFC')
    .toLocaleLowerCase('ru')
    .replaceAll('ё', 'е')
    .replace(/\.(mp4|mov|m4v|webm|mkv|avi|wmv|mpg|mpeg)$/i, '')
    .replace(/^урок\s*(?:№\s*)?(?=\d|\s)/u, '')
    .replace(/\s*[-—–(]*\s*часть\s*\d+\)?\s*$/u, '');
  return (name.match(/[\p{L}\p{N}]+/gu) || []).join(' ');
}
function safeURL(value) {
  if (!value) return '';
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password)
      return '';
    if (
      [...u.searchParams.keys()].some((k) =>
        /token|signature|credential|policy|secret|expires|^x-amz|^key-pair/i.test(
          k,
        ),
      )
    )
      return '';
    for (const k of [...u.searchParams.keys()])
      if (!['id', 'part', 'h', 'lessonId', 'streamId'].includes(k))
        u.searchParams.delete(k);
    u.hash = '';
    return u.href;
  } catch {
    return '';
  }
}
function inside(root, rel) {
  if (
    !rel ||
    path.isAbsolute(rel) ||
    path.win32.isAbsolute(rel) ||
    rel.split(/[\\/]/).some((k) => k === '.' || k === '..')
  )
    throw Error('Недопустимый путь ' + rel);
  const file = path.resolve(root, rel);
  let parent = file;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const diff = path.relative(fs.realpathSync(root), fs.realpathSync(parent));
  if (
    diff === '..' ||
    diff.startsWith('..' + path.sep) ||
    path.isAbsolute(diff)
  )
    throw Error('Путь выходит за каталог курса');
  return file;
}
function fileHash(file) {
  const h = crypto.createHash('sha256'),
    fd = fs.openSync(file, 'r'),
    b = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, b, 0, b.length, null)) > 0)
      h.update(b.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}
function hashValue(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function atomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
function storeFile(root, rel, source, expected) {
  const dest = inside(root, rel),
    buffer = Buffer.isBuffer(source);
  if (!source || (!buffer && !fs.existsSync(source)))
    throw Error('Исходный файл ещё не получен');
  if (!buffer && !fs.statSync(source).isFile())
    throw Error('Источник не является файлом');
  const size = buffer ? source.length : fs.statSync(source).size,
    sha = buffer ? hashValue(source) : fileHash(source);
  if (!size) throw Error('Файл пуст');
  if (expected && expected.toLowerCase() !== sha)
    throw Error('Контрольная сумма источника расходится');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const copy = (f) =>
    buffer
      ? fs.writeFileSync(f, source, { flag: 'wx' })
      : fs.copyFileSync(source, f, fs.constants.COPYFILE_EXCL);
  if (fs.existsSync(dest)) {
    if (
      fs.statSync(dest).isFile() &&
      fs.statSync(dest).size === size &&
      fileHash(dest) === sha
    )
      return { rel, sha, bytes: size };
    const other = '.sf-inbox/conflicts/' + sha + '/' + path.basename(dest),
      alt = inside(root, other);
    fs.mkdirSync(path.dirname(alt), { recursive: true });
    if (!fs.existsSync(alt)) copy(alt);
    throw Error(
      'На сверку · разные файлы под одним именем. Входящая версия в ' + other,
    );
  }
  const tmp = dest + '.' + crypto.randomUUID() + '.tmp';
  try {
    copy(tmp);
    if (fileHash(tmp) !== sha)
      throw Error('Контрольная сумма копии расходится');
    try {
      fs.linkSync(tmp, dest);
    } catch (e) {
      if (!['ENOTSUP', 'ENOSYS', 'EPERM', 'EXDEV', 'EACCES'].includes(e.code))
        throw e;
      fs.copyFileSync(tmp, dest, fs.constants.COPYFILE_EXCL);
    }
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return { rel, sha, bytes: size };
}
function zip(entries) {
  const parts = [],
    directory = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const filename = Buffer.from(name),
      raw = Buffer.isBuffer(data) ? data : Buffer.from(data),
      packed = zlib.deflateRawSync(raw),
      head = Buffer.alloc(30),
      c = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(33, 12);
    head.writeUInt32LE(zlib.crc32(raw), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(filename.length, 26);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(20, 4);
    head.copy(c, 6, 4, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(head, filename, packed);
    directory.push(c, filename);
    offset += 30 + filename.length + packed.length;
  }
  const cd = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
function checkAttachment(file, name) {
  const ext = path.extname(name).toLowerCase(),
    fd = fs.openSync(file, 'r'),
    size = fs.fstatSync(fd).size;
  const read = (pos, n) => {
    const b = Buffer.alloc(n);
    if (fs.readSync(fd, b, 0, n, pos) !== n)
      throw Error('Оборвано вложение ' + name);
    return b;
  };
  try {
    if (!size) throw Error('Пустое вложение ' + name);
    const head = read(0, Math.min(1024, size));
    if (ext === '.pdf') {
      if (
        !head.includes(Buffer.from('%PDF-')) ||
        !read(Math.max(0, size - 4096), Math.min(size, 4096)).includes(
          Buffer.from('%%EOF'),
        )
      )
        throw Error('Вложение не прошло проверку PDF · ' + name);
    } else if (
      ['.docx', '.xlsx', '.pptx', '.zip', '.odt', '.ods', '.odp'].includes(ext)
    ) {
      const tail = read(Math.max(0, size - 65557), Math.min(size, 65557)),
        end = tail.lastIndexOf(Buffer.from([80, 75, 5, 6]));
      if (end < 0 || end + 22 > tail.length)
        throw Error('Оборван ZIP-контейнер · ' + name);
      const offset = tail.readUInt32LE(end + 16),
        entries = tail.readUInt16LE(end + 10),
        wanted = {
          '.docx': 'word/document.xml',
          '.xlsx': 'xl/workbook.xml',
          '.pptx': 'ppt/presentation.xml',
          '.odt': 'content.xml',
          '.ods': 'content.xml',
          '.odp': 'content.xml',
        }[ext];
      if (offset === 0xffffffff || entries === 65535) {
        if (wanted)
          throw Error(
            'Для этого ZIP64-документа нужна отдельная проверка · ' + name,
          );
        return;
      }
      let pos = offset,
        found = !wanted;
      for (let i = 0; i < entries; i++) {
        if (pos + 46 > size) throw Error('Обрыв каталога архива · ' + name);
        const hdr = read(pos, 46);
        if (hdr.readUInt32LE() !== 0x02014b50)
          throw Error('Неверный каталог архива · ' + name);
        const n = hdr.readUInt16LE(28);
        if (read(pos + 46, n).toString('utf8') === wanted) found = true;
        pos += 46 + n + hdr.readUInt16LE(30) + hdr.readUInt16LE(32);
      }
      if (!found)
        throw Error('В документе нет основного содержимого · ' + name);
    } else if (
      ['.doc', '.xls', '.ppt'].includes(ext) &&
      !head.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))
    ) {
      throw Error('Требуется сверка формата документа · ' + name);
    } else if (
      !['.html', '.htm'].includes(ext) &&
      /^\s*(?:<!doctype html|<html\b)/i.test(head.toString('utf8'))
    ) {
      throw Error('Получена HTML-страница вместо вложения · ' + name);
    }
  } finally {
    fs.closeSync(fd);
  }
}
module.exports = {
  readJSON,
  xml,
  label,
  shortTitle,
  titleKey,
  safeURL,
  inside,
  fileHash,
  hashValue,
  atomic,
  storeFile,
  zip,
  checkAttachment,
};
