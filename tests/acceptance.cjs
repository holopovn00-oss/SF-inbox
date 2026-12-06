'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict'),
  cp = require('node:child_process'),
  zlib = require('node:zlib'),
  crypto = require('node:crypto');
const pkg = path.resolve(
    process.argv[2] || path.join(__dirname, '../release/plugins/sf-inbox'),
  ),
  api = require(path.join(pkg, 'scripts/inbox.cjs')).run,
  F = require(path.join(pkg, 'scripts/files.cjs'));
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-inbox-accept-')),
  marker = crypto.randomUUID(),
  inDir = path.join(testRoot, 'in'),
  out = path.join(testRoot, 'курс'),
  ffmpeg = require(path.join(pkg, 'scripts/media.cjs')).decoderPath();
fs.writeFileSync(path.join(testRoot, '.owner'), marker);
fs.mkdirSync(inDir);
const input = path.join(inDir, 'plan.json'),
  write = (name, data) => {
    const f = path.join(inDir, name);
    fs.writeFileSync(f, data);
    return f;
  },
  json = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
function documentXml(f) {
  const b = fs.readFileSync(f);
  let i = 0;
  while (b.readUInt32LE(i) === 0x04034b50) {
    const size = b.readUInt32LE(i + 18),
      n = b.readUInt16LE(i + 26),
      extra = b.readUInt16LE(i + 28),
      p = i + 30 + n + extra;
    if (b.toString('utf8', i + 30, i + 30 + n) === 'word/document.xml')
      return zlib.inflateRawSync(b.subarray(p, p + size)).toString('utf8');
    i = p + size;
  }
  throw Error('Нет содержимого Word');
}
async function main() {
  const demo = cp.spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=48x32:d=1.2',
      '-c:v',
      'mpeg4',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { windowsHide: true },
  );
  assert.equal(demo.status, 0, demo.stderr?.toString());
  write('original.mp4', demo.stdout);
  const vtt =
    'WEBVTT\n\n00:00:00.050 --> 00:00:00.600\nСбор.\n\n00:00:00.650 --> 00:00:01.100\nТребования.\n';
  write('ru.vtt', vtt);
  write('auto.vtt', vtt.replace('Сбор.', 'Авто.'));
  write('slide.pdf', '%PDF-1.4\nКонтрольный файл\n%%EOF');
  const a = {
    id: 'f1',
    name: 'Урок 2. Презентация.pdf',
    category: 'presentation',
    path: 'slide.pdf',
  };
  const v = {
    id: 'example-recording',
    provider: 'kinescope',
    originalName: 'Урок 2. Сбор требований.mp4',
    card: 'https://app.kinescope.io/video/detail/example',
    path: 'original.mp4',
    captions: [
      { lang: 'ru', kind: 'automatic', path: 'auto.vtt' },
      { lang: 'ru', kind: 'author', path: 'ru.vtt' },
    ],
  };
  const q = {
    name: 'Тест',
    declaredCount: 2,
    rules: ['Время — 5 минут'],
    questions: [
      {
        text: 'Вопрос о требованиях?',
        options: [{ text: 'Ответ из банка', correct: true }],
      },
    ],
  };
  const l = {
    id: 'lesson-1',
    moduleId: 'mod-1',
    module: 'Модуль',
    title: '2. Сбор требований',
    url: 'https://school.example/lesson/1',
    inspected: true,
    videos: [v, v],
    attachments: [a, a, { ...a, id: 'f2', name: 'Другое имя.pdf' }],
    tests: [q, q],
  };
  const model = { course: 'Проверка', lessons: [l] };
  json(input, model);
  api(['template', out, model.course]);
  const first = api(['collect', input, out]);
  assert.equal(first.counts.blocks, 2);
  assert.equal(first.counts.files, 4);
  assert.equal(first.counts.video, 1);
  assert.equal(first.counts.test, 1);
  assert.equal(first.counts.vtt, 1);
  assert.equal(first.counts.presentation, 1);
  const lesson = path.join(out, l.module, l.title),
    rel = 'Модуль/2. Сбор требований/транскрипт/Сбор требований — часть 1.vtt',
    target = path.join(out, rel);
  assert.equal(fs.readFileSync(target, 'utf8'), vtt);
  assert.match(
    documentXml(path.join(lesson, 'Тест для «Сбор требований».docx')),
    /Ответ из банка — верно/,
  );
  const again = api(['collect', input, out]);
  assert.deepEqual(again.counts, first.counts);
  const good = api(['vtt', target, path.join(inDir, 'original.mp4')]);
  assert.equal(good.cues, 2);
  assert.equal(good.errors.length, 0);
  const bad = write(
    'wrong.vtt',
    vtt
      .replace('00:00:00.650', '00:00:00.550')
      .replace('00:00:01.100', '00:00:05.100'),
  );
  assert.ok(api(['vtt', bad, '1.2']).errors.length >= 2);
  process.exitCode = 0;
  const sha = F.fileHash(target);
  assert.throws(
    () => api(['replace-vtt', out, rel, bad, sha, 'Проверено по звуку']),
    /VTT/,
  );
  const fixed = write('fixed.vtt', vtt.replace('Сбор.', 'Сбор требований.'));
  api([
    'replace-vtt',
    out,
    rel,
    fixed,
    sha,
    '00:00.050–00:00.600 · контрольная реплика',
  ]);
  api(['collect', input, out]);
  assert.equal(F.fileHash(fixed), F.fileHash(target));
  const j = path.join(inDir, 'job.json');
  const task = {
    scope: 'контрольный проект',
    assetId: 'test',
    operation: 'captions',
    approval: 'Локальная имитация, 0 ₽',
  };
  json(j, task);
  assert.equal(api(['job', out, 'reserve', j]).perform, true);
  assert.equal(api(['job', out, 'reserve', j]).perform, false);
  json(j, { ...task, state: 'complete', jobId: 'receipt-1' });
  api(['job', out, 'update', j]);
  assert.equal(api(['job', out, 'status', j]).state, 'complete');
  const spec = path.join(inDir, 'spec.json');
  const selections = {
    title: 'Курс',
    selected: [{ id: 'gc-7', title: 'Модуль' }],
    modules: [{ id: 'sf-9', sourceId: 'gc-7', title: 'Модуль' }],
    specializations: [],
  };
  json(spec, selections);
  assert.equal(api(['specialization', spec]).add[0].id, 'sf-9');
  selections.specializations = [
    { id: 'spec-1', title: 'Курс', moduleIds: ['sf-9'] },
  ];
  json(spec, selections);
  assert.equal(api(['specialization', spec]).verified, true);
  api(['note', out, l.id, 'Пометка редактора']);
  fs.renameSync(path.join(lesson, a.name), path.join(inDir, 'отложено.pdf'));
  const missing = api(['report', out]);
  assert.equal(missing.counts.files, 3);
  assert.ok(missing.issues.some((x) => x.reason.includes(a.name)));
  const mainHTML = fs.readFileSync(missing.reports[0], 'utf8');
  assert.ok(mainHTML.includes('Пометка редактора'));
  assert.ok(mainHTML.includes('1 вопрос в банке, 2 в описании'));
  const other = {
    ...l,
    id: 'lesson-2',
    title: 'Практикум',
    videos: [],
    attachments: [],
    tests: [q, { ...q, rules: ['Время — 15 минут'] }],
  };
  json(input, { ...model, lessons: [other] });
  const diff = api(['collect', input, out]);
  assert.equal(diff.counts.test, 3);
  assert.ok(fs.existsSync(path.join(out, 'Модуль', 'Практикум')));
  const request = path.join(inDir, 'download.json'),
    down = path.join(inDir, 'file.bin');
  json(request, {
    url: 'https://school.example/download/test',
    assetId: 'test-source',
    bytes: 4,
    sha256: F.hashValue('test'),
  });
  const net = global.fetch;
  let calls = 0;
  try {
    global.fetch = async () => {
      calls++;
      return new Response(Buffer.from('test'), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    };
    await api(['download', request, down]);
    await api(['download', request, down]);
    assert.equal(calls, 1);
  } finally {
    global.fetch = net;
  }
  console.log(
    'OK · два блока → 4 файла, Word и ключ ответа, выбор авторского VTT, проверка таймкодов и исправление, сохранность при повторе, разные условия тестов, сверка ID, оба HTML, контроль недостающего файла, продолжение без дублирования оплаты и загрузок.',
  );
}
main()
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  })
  .finally(() => {
    const real = fs.realpathSync(testRoot),
      base = fs.realpathSync(os.tmpdir());
    if (
      path.dirname(real).toLowerCase() === base.toLowerCase() &&
      path.basename(real).startsWith('sf-inbox-accept-') &&
      fs.readFileSync(path.join(real, '.owner'), 'utf8') === marker
    )
      fs.rmSync(real, { recursive: true });
  });
