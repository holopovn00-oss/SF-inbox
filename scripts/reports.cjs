'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { xml, safeURL, inside, atomic } = require('./files.cjs');
const MAIN = 'Реестр материалов уроков.html',
  NATIVE = 'Видео, скачанные с GetCourse.html';
const mainFields = [
  'Модуль',
  'Урок GetCourse',
  'Видео в GetCourse, шт.',
  'Исходные имена видео',
  'Ссылки на источники',
  'Тесты',
  'Транскрипты',
  'Презентации и прочие файлы',
  'Полный комплект урока',
];
const nativeFields = [
  'Модуль',
  'Название урока',
  'Ссылка на урок',
  'Kinescope',
  'Скачано с GetCourse',
  'Есть ли тест',
];
const marker = '<meta name="generator" content="SF inbox">';
const css =
  '*{box-sizing:border-box}body{font:15px/1.46 Inter,"Segoe UI",sans-serif;color:#233342;background:#f6f8fa;margin:0}main{margin:auto;max-width:1780px;padding:32px clamp(16px,3vw,50px)}h1{font-size:clamp(25px,3vw,38px);line-height:1.1;margin:8px 0}p{margin:6px 0 14px}a{color:#075e65;text-underline-offset:3px}label{display:grid;gap:3px;font-size:13px}form{display:flex;gap:16px;flex-wrap:wrap;margin:18px 0 12px}input,select{font:inherit;background:white;border:1px solid #a6b4bf;color:#233342;padding:8px;border-radius:4px}article{overflow:auto;border:1px solid #a6b4bf;background:white}table{border-collapse:collapse;min-width:100%;width:max-content;max-width:1600px;font-size:14px}th,td{border:1px solid #bbc7cf;vertical-align:top;text-align:left;padding:9px;max-width:240px;overflow-wrap:anywhere}th{background:#e9eef2;color:#233342}tbody tr:nth-child(even){background:#f7f9fb}tbody td:first-child{font-weight:600}ul{margin:3px 0;padding-left:17px}li+li{margin-top:3px}small{display:block;color:#52616c}details{margin:3px 0}summary{cursor:pointer;color:#14535a}tfoot td{font-weight:600;background:#edf3f4}.warn{color:#81430a}footer{margin-top:20px} @media print{form,nav{display:none}main{padding:0}article{overflow:visible}table{width:100%;max-width:none;font-size:7pt}td,th{padding:2pt}tr{break-inside:avoid}}';
const filterJS =
  "const s=document.querySelector('#search'),m=document.querySelector('#module'),t=document.querySelector('#status');function filter(){const q=s.value.trim().toLocaleLowerCase('ru');for(const r of document.querySelectorAll('tbody tr[data-module]'))r.hidden=Boolean((m.value&&r.dataset.module!==m.value)||(t.value&&r.dataset.status!==t.value)||(q&&!r.textContent.toLocaleLowerCase('ru').includes(q)));}for(const e of [s,m,t])e.addEventListener('input',filter);";
const local = (rel) => rel.split('/').map(encodeURIComponent).join('/');
const link = (href, title) =>
  href ? '<a href="' + xml(href) + '">' + xml(title) + '</a>' : xml(title);
const web = (url, title) => link(safeURL(url), title);
const list = (items) =>
  items.length
    ? '<ul>' + items.map((x) => '<li>' + x + '</li>').join('') + '</ul>'
    : '';
function has(r, f) {
  return !!f && r.files.some((x) => x.rel === f.rel);
}
function file(r, f, title) {
  const name = title || f?.rel.split('/').pop() || 'Файл не получен';
  return has(r, f)
    ? link(local(f.rel), name)
    : xml(name) + ' <small>Файл не подтверждён на диске</small>';
}
function state(r) {
  if (r.state === 'В разработке') return r.state;
  if (r.problems.some((x) => /ожидает субтитры/iu.test(x)))
    return 'Ожидает субтитры';
  if (r.problems.length) {
    return r.problems.some((x) =>
      /отсутствует|не получен|частично|нет папки/i.test(x),
    )
      ? 'Частично'
      : 'На сверку';
  }
  return 'Готово';
}
function labelPart(p, many) {
  return many ? 'Часть ' + p.number : 'Видео';
}
function values(r) {
  const many = r.parts.length > 1,
    st = state(r);
  const origins = r.parts.map((p) =>
    xml(
      (many ? 'Часть ' + p.number + ' · ' : '') +
        (p.originalName || 'Имя не подтверждено'),
    ),
  );
  const sources = r.parts.map((p) => {
    const pieces = [];
    if (p.card) pieces.push(web(p.card, 'Kinescope'));
    if (p.provider === 'getcourse' || !p.card)
      pieces.push(
        web(p.source, p.provider === 'getcourse' ? 'GetCourse' : 'Источник'),
      );
    return (many ? 'Часть ' + p.number + ' · ' : '') + pieces.join(' · ');
  });
  const tests = r.tests.length
    ? r.tests.filter((t) => has(r, t.file)).length +
      ' из ' +
      r.tests.length +
      list(
        r.tests.map(
          (t) =>
            file(r, t.file, t.name) +
            (t.count
              ? ' <small>В банке ' +
                t.count +
                (t.declared != null ? ' · в описании ' + xml(t.declared) : '') +
                '</small>'
              : '') +
            list(
              [
                t.source && web(t.source, 'Банк'),
                t.settings && web(t.settings, 'Условия'),
              ].filter(Boolean),
            ),
        ),
      )
    : r.inspected && r.seen?.tests
      ? 'Нет в уроке'
      : 'На сверку';
  const tracks = r.parts.length
    ? r.parts.filter((p) => has(r, p.caption)).length +
      ' из ' +
      r.parts.filter((p) => p.captionAvailable).length +
      list(
        r.parts.map((p) =>
          p.caption
            ? file(r, p.caption) +
              '<small>' +
              xml(
                p.caption.corrected
                  ? 'Исправлено по аудио · ' + p.caption.evidence
                  : p.captionType,
              ) +
              '</small>' +
              (p.audioReview?.length
                ? '<details><summary>Интервалы для сверки по звуку (' +
                  p.audioReview.length +
                  ')</summary>' +
                  list(p.audioReview.map(xml)) +
                  '</details>'
                : '')
            : xml(
                'Часть ' +
                  p.number +
                  ' · ' +
                  (p.captionIssues?.[0] || 'не проверена'),
              ),
        ),
      )
    : r.inspected && r.seen?.videos && r.blocks === 0
      ? 'Без видео'
      : 'На сверку';
  function materials(kind, caption) {
    if (!r.seen?.materials)
      return '<strong>' + caption + '</strong> · на сверку';
    const rows = r.materials.filter((m) => m.kind === kind);
    return (
      '<strong>' +
      caption +
      ' (' +
      rows.filter((m) => has(r, m.file)).length +
      ')</strong>' +
      list(rows.map((m) => file(r, m.file, m.name)))
    );
  }
  const problems = [...new Set([...r.notes, ...r.problems])];
  return [
    xml(r.module),
    web(r.url, r.title) +
      '<small>' +
      xml(st) +
      '</small>' +
      (problems.length
        ? '<details><summary>Замечания (' +
          problems.length +
          ')</summary>' +
          list(problems.map(xml)) +
          '</details>'
        : ''),
    r.blocks ?? 'На сверку',
    list(origins),
    list(sources),
    tests,
    tracks,
    materials('presentation', 'Презентации') +
      '<br>' +
      materials('other', 'Прочие файлы'),
    link(local(r.folder) + '/', 'Папка урока') +
      list(
        r.files.map((f) =>
          link(local(f.rel), f.rel.slice(r.folder.length + 1)),
        ),
      ),
  ];
}
function nativeValues(r) {
  const parts = r.parts.filter((p) => p.provider === 'getcourse'),
    many = parts.length > 1;
  return [
    xml(r.module),
    xml(r.title),
    web(r.url, 'Открыть урок'),
    list(
      parts.map((p) =>
        p.card
          ? web(p.card, labelPart(p, many))
          : xml(
              (many ? 'Часть ' + p.number + ' · ' : '') +
                (p.lookup === 'missing' ? 'Ссылка не найдена' : 'На сверку'),
            ),
      ),
    ),
    list(
      parts.map((p) =>
        has(r, p.file)
          ? file(r, p.file)
          : xml('Часть ' + p.number + ' · не скачано'),
      ),
    ),
    r.tests.length ? 'Да' : r.inspected && r.seen?.tests ? 'Нет' : 'На сверку',
  ];
}
function page(
  title,
  other,
  fields,
  rows,
  rowValues,
  footer,
  course,
  extra = [],
) {
  const options = (a) =>
    [...new Set(a)]
      .sort()
      .map((v) => '<option>' + xml(v) + '</option>')
      .join('');
  const thead =
    '<thead><tr>' +
    fields.map((v) => '<th scope="col">' + xml(v) + '</th>').join('') +
    '</tr></thead>';
  const tbody = rows
    .map(
      (r) =>
        '<tr data-module="' +
        xml(r.module) +
        '" data-status="' +
        xml(state(r)) +
        '">' +
        rowValues(r)
          .map((v) => '<td>' + v + '</td>')
          .join('') +
        '</tr>',
    )
    .join('');
  return (
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    marker +
    '<title>' +
    xml(title) +
    '</title><style>' +
    css +
    '</style></head><body><main><nav>' +
    link(local(other), other.slice(0, -5)) +
    '</nav><h1>' +
    xml(title) +
    '</h1><p>' +
    xml(course) +
    '</p><form onsubmit="return false"><label>Поиск<input type="search" id="search"></label><label>Модуль<select id="module"><option value="">Все модули</option>' +
    options(rows.map((r) => r.module)) +
    '</select></label><label>Статус<select id="status"><option value="">Все статусы</option>' +
    options(rows.map(state)) +
    '</select></label></form><article><table>' +
    thead +
    '<tbody>' +
    tbody +
    '</tbody><tfoot><tr><td colspan="' +
    fields.length +
    '">' +
    xml(footer) +
    '</td></tr></tfoot></table></article>' +
    (extra.length
      ? '<footer><h2>Дополнительные расхождения</h2>' +
        list(
          extra.map((x) => xml([x.module, x.lesson, x.reason].join(' · '))),
        ) +
        '</footer>'
      : '') +
    '</main><script>' +
    filterJS +
    '</script></body></html>'
  );
}
function publish(root, data) {
  const c = data.counts,
    native = data.rows.filter((r) =>
      r.parts.some((p) => p.provider === 'getcourse'),
    ),
    nativeCount = native.reduce(
      (n, r) => n + r.parts.filter((p) => p.provider === 'getcourse').length,
      0,
    );
  const counts =
    'Итого · уроков ' +
    c.lessons +
    ' · видеоблоков ' +
    c.blocks +
    ' · видеофайлов ' +
    c.video +
    ' · тестов ' +
    c.test +
    ' · VTT ' +
    c.vtt +
    ' · презентаций ' +
    c.presentation +
    ' · прочих ' +
    c.other +
    ' · всего файлов ' +
    c.files;
  const files = [
    [
      MAIN,
      page(
        MAIN.slice(0, -5),
        NATIVE,
        mainFields,
        data.rows,
        values,
        counts,
        data.course,
        data.issues.filter(
          (x) =>
            x.reason === 'Папка урока вне реестра' ||
            x.reason.startsWith('Файл вне папки урока'),
        ),
      ),
    ],
    [
      NATIVE,
      page(
        NATIVE.slice(0, -5),
        MAIN,
        nativeFields,
        native,
        nativeValues,
        'Уроков ' +
          native.length +
          ' · уникальных видео в этих уроках ' +
          nativeCount,
        data.course,
      ),
    ],
  ];
  for (const [name] of files) {
    const target = inside(root, name);
    if (
      fs.existsSync(target) &&
      !fs.readFileSync(target, 'utf8').includes(marker)
    )
      throw Error(
        'В папке уже есть другой реестр · ' +
          name +
          '. Выберите отдельную папку для сборки.',
      );
  }
  for (const [name, html] of files) atomic(inside(root, name), html);
  return files.map(([name]) => path.join(root, name));
}
module.exports = { publish, MAIN, NATIVE };
