'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { xml, zip, fileHash, hashValue } = require('./files.cjs');
function text(s) {
  return String(s ?? '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(
      /<\/?(?:p|div|span|b|i|em|strong|ul|ol|li|a|sup|sub)(?:\s[^>]*)?>/gi,
      '',
    )
    .replace(/&nbsp;|\u00a0/g, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .trim();
}
function shape(test) {
  const qs = test.questions || test.bank || [];
  const rawRules = test.rules || test.conditions?.lines || [],
    rules = Array.isArray(rawRules) ? [...rawRules] : [text(rawRules)];
  for (const [rule, on] of Object.entries(test.conditions?.flags || {}).sort(
    (a, b) => a[0].localeCompare(b[0], 'ru'),
  ))
    rules.push(rule + ' — ' + (on ? 'да' : 'нет'));
  const options = (q) =>
    (q.options || []).map((o) =>
      typeof o === 'string'
        ? { text: o }
        : {
            text: text(o.text ?? o.value),
            correct: o.correct ?? o.right,
            note: text(o.note),
            images: o.images || [],
          },
    );
  return {
    rules: Array.isArray(rules) ? rules.map(text) : [text(rules)],
    questions: qs.map((q) => ({
      text: text(q.text),
      detail: text(q.detail ?? q.desc),
      points: text(q.points),
      options: options(q),
      images: q.images || [],
      explanation: text(q.explanation),
    })),
    lines: (test.lines || []).map(text).filter(Boolean),
  };
}
function imageBytes(image, base) {
  const filename = typeof image === 'string' ? image : image.path;
  if (!filename)
    throw Error('Для изображения теста отсутствует локальный файл');
  const b = fs.readFileSync(path.resolve(base, filename));
  if (b.length > 16 && b.readUInt32BE(0) === 0x89504e47)
    return {
      b,
      ext: 'png',
      mime: 'image/png',
      width: b.readUInt32BE(16),
      height: b.readUInt32BE(20),
    };
  if (b.subarray(0, 3).toString() === 'GIF')
    return {
      b,
      ext: 'gif',
      mime: 'image/gif',
      width: b.readUInt16LE(6),
      height: b.readUInt16LE(8),
    };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i++] !== 255) continue;
      const marker = b[i++];
      if (marker === 0xda || marker === 0xd9) break;
      if (
        marker === 0xd8 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      )
        continue;
      const n = b.readUInt16BE(i);
      if (n < 2) break;
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      )
        return {
          b,
          ext: 'jpeg',
          mime: 'image/jpeg',
          height: b.readUInt16BE(i + 3),
          width: b.readUInt16BE(i + 5),
        };
      i += n;
    }
  }
  throw Error('Не удалось проверить изображение ' + path.basename(filename));
}
function signature(test, base) {
  function picture(i) {
    const row = typeof i === 'string' ? { path: i } : i;
    const id =
      row.path && fs.existsSync(path.resolve(base, row.path))
        ? fileHash(path.resolve(base, row.path))
        : row.id || row.url || row.fullUrl || row.path || '';
    return { id, choiceIndex: row.choiceIndex ?? -1, alt: row.alt || '' };
  }
  const s = shape(test);
  const semantic = {
    rules: s.rules,
    questions: s.questions.map((q) => ({
      ...q,
      images: q.images.map(picture),
      options: q.options.map((o) => ({
        ...o,
        images: (o.images || []).map(picture),
      })),
    })),
  };
  if (!semantic.questions.length) {
    semantic.lines = s.lines;
    semantic.images = (test.images || []).map(picture);
  }
  return hashValue(JSON.stringify(semantic));
}
function makeDocx(title, test, base) {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    off = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const s = shape(test),
    body = [],
    media = [],
    rel = [],
    types = new Map();
  function para(value, bold = false) {
    for (const line of String(value).split('\n'))
      body.push(
        '<w:p><w:r>' +
          (bold ? '<w:rPr><w:b/></w:rPr>' : '') +
          '<w:t xml:space="preserve">' +
          xml(line) +
          '</w:t></w:r></w:p>',
      );
  }
  function addPic(pic) {
    const { b, ext, mime, width, height } = imageBytes(pic, base),
      i = media.length + 1;
    if (!width || !height) throw Error('Неверный размер изображения теста');
    const scale = Math.min(1, 575 / width, 650 / height),
      cx = Math.round(width * scale * 9525),
      cy = Math.round(height * scale * 9525);
    const name = 'image' + i + '.' + ext,
      id = 'pic' + i;
    media.push(['word/media/' + name, b]);
    types.set(ext, mime);
    rel.push(
      '<Relationship Id="' +
        id +
        '" Type="' +
        off +
        '/image" Target="media/' +
        name +
        '"/>',
    );
    body.push(
      '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="' +
        cx +
        '" cy="' +
        cy +
        '"/><wp:docPr id="' +
        i +
        '" name="' +
        name +
        '" descr="' +
        xml(pic.alt || '') +
        '"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="' +
        name +
        '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="' +
        id +
        '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' +
        cx +
        '" cy="' +
        cy +
        '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
    );
  }
  para(title, true);
  for (const rule of s.rules) para(rule);
  for (const [n, q] of s.questions.entries()) {
    para(n + 1 + '. ' + q.text, true);
    if (q.detail) para(q.detail);
    for (const image of q.images.filter((i) => (i.choiceIndex ?? -1) < 0))
      addPic(image);
    for (const [j, o] of q.options.entries()) {
      para('• ' + o.text + (o.correct === true ? ' — верно' : ''));
      if (o.note) para(o.note);
      for (const img of [
        ...(o.images || []),
        ...q.images.filter((i) => i.choiceIndex === j),
      ])
        addPic(img);
    }
    if (q.explanation) para(q.explanation);
    if (q.points) para('Баллы — ' + q.points);
  }
  if (!s.questions.length) {
    if (!s.lines.length) throw Error('Авторские вопросы не получены');
    for (const line of s.lines) para(line);
    for (const i of test.images || []) addPic(i);
  }
  const count =
    s.questions.length ||
    s.lines.filter((l) => /^(?:Вопрос\s*\d+|\d+[.)]\s)/iu.test(l)).length;
  if (!count) throw Error('Фактическое число вопросов требует сверки');
  const wrap = (content) =>
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content;
  const doc = wrap(
    '<w:document xmlns:w="' +
      w +
      '" xmlns:r="' +
      off +
      '" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
      body.join('') +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1191" w:right="1191" w:top="1134" w:bottom="1134"/></w:sectPr></w:body></w:document>',
  );
  const xmlType =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  const content =
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    [...types]
      .map(
        ([ext, mime]) =>
          '<Default Extension="' + ext + '" ContentType="' + mime + '"/>',
      )
      .join('') +
    '<Override PartName="/word/document.xml" ContentType="' +
    xmlType +
    '"/></Types>';
  const relationships = (a) =>
    '<Relationships xmlns="' + pkg + '">' + a.join('') + '</Relationships>';
  return {
    count,
    bytes: zip([
      ['[Content_Types].xml', content],
      [
        '_rels/.rels',
        relationships([
          '<Relationship Id="doc" Type="' +
            off +
            '/officeDocument" Target="word/document.xml"/>',
        ]),
      ],
      ['word/document.xml', doc],
      ['word/_rels/document.xml.rels', relationships(rel)],
      ...media,
    ]),
  };
}
module.exports = { shape, signature, makeDocx };
