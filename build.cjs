'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { zip, atomic, fileHash, hashValue } = require('./scripts/files.cjs');
const root = __dirname,
  out = path.join(root, 'release'),
  pkg = path.join(out, 'plugins', 'sf-inbox');
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'),
);
const links = {
  'manage-specialization':
    'Для чтения сохранённого состава используй команду catalog. Действия на сайте и проверка назначения описаны в разделе «Источники и доступ».',
  'collect-lessons':
    'Начни с plan. Для одного урока или нескольких модулей используй collect, затем audit. При запросе пустого реестра используй template.',
  'download-videos':
    'Для прямой ссылки, возвращённой сервисом, доступна команда download. Для штатной загрузки браузера передай путь к оригиналу. Запиши части командой collect в режиме videos.',
  'export-tests':
    'Передай авторский банк и подтверждённые изображения в collect в режиме tests. Открой сохранённый DOCX и сверь состав с банком.',
  'prepare-subtitles':
    'Для проверки используй vtt. Для подтверждённого исправления по звуку используй replace-vtt. Перед внешней загрузкой и платным заказом используй журнал job.',
  'audit-registers':
    'Для сверки без записи используй audit. Для обновления HTML используй report, для пустого шаблона — template.',
};
const ui = {
  'manage-specialization': 'Состав программы и назначения модулей в базе',
  'collect-lessons': 'Полный комплект папок выбранных уроков',
  'download-videos': 'Поиск оригиналов и проверка частей видео',
  'export-tests': 'Авторские вопросы и варианты ответов в DOCX',
  'prepare-subtitles': 'Русские дорожки VTT и проверка таймкодов',
  'audit-registers': 'Проверка комплектности и два HTML-реестра',
};
const files = [
  'plugin.json',
  '.codex-plugin/plugin.json',
  'assets/icon.svg',
  'references/operations.md',
  ...[
    'inbox',
    'source',
    'files',
    'media',
    'quiz',
    'course',
    'reports',
    'browser',
    'download',
  ].map((n) => 'scripts/' + n + '.cjs'),
  ...Object.keys(links).map((n) => 'skills/' + n + '/SKILL.md'),
];
const entries = [];
for (const key of files) {
  const src = path.join(root, key);
  if (!fs.lstatSync(src).isFile())
    throw Error('В сборке нужен обычный файл ' + key);
  let b = fs.readFileSync(src);
  if (key.endsWith('/SKILL.md')) {
    const slug = key.split('/')[1],
      body = b.toString('utf8').replace(/\r\n/g, '\n');
    if (!body.startsWith('---\nname: ' + slug + '\n'))
      throw Error('Имя навыка расходится с каталогом ' + slug);
    const yName = 'skills/' + slug + '/agents/openai.yaml';
    const heading = body.match(/^# (.+)$/m)[1],
      y = Buffer.from(
        'interface:\n  display_name: ' +
          JSON.stringify(heading) +
          '\n  short_description: ' +
          JSON.stringify(ui[slug]) +
          '\n',
      );
    atomic(path.join(pkg, yName), y);
    entries.push(['sf-inbox/' + yName, y]);
    b = Buffer.from(
      body.trimEnd() +
        '\n\n## Выполнение в установленном плагине\n\n' +
        links[slug] +
        ' Открой [команды и форматы SF inbox](../../references/operations.md). Запускай scripts/inbox.cjs из корня этого плагина с абсолютными путями к данным редактора.\n',
    );
  }
  const dest = path.join(pkg, key);
  if (!fs.existsSync(dest) || fileHash(dest) !== hashValue(b)) atomic(dest, b);
  entries.push(['sf-inbox/' + key, b]);
}
function enumerate(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((x) =>
      x.isDirectory()
        ? enumerate(path.join(dir, x.name))
        : [
            path
              .relative(pkg, path.join(dir, x.name))
              .split(path.sep)
              .join('/'),
          ],
    );
}
const extra = enumerate(pkg).filter(
  (k) => !entries.some(([n]) => n === 'sf-inbox/' + k),
);
if (extra.length)
  throw Error('Посторонние файлы в каталоге сборки · ' + extra.join(', '));
const market = {
  name: 'sf-inbox-local',
  interface: { displayName: 'SF inbox' },
  plugins: [
    {
      name: manifest.name,
      source: { source: 'local', path: './plugins/sf-inbox' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    },
  ],
};
atomic(
  path.join(out, '.agents', 'plugins', 'marketplace.json'),
  JSON.stringify(market, null, 2) + '\n',
);
const archive = path.join(out, 'sf-inbox-' + manifest.version + '.zip');
const buf = zip(entries);
atomic(archive, buf);
console.log(
  JSON.stringify(
    {
      plugin: manifest.name,
      version: manifest.version,
      skills: Object.keys(links).length,
      files: entries.length,
      source: pkg,
      archive,
      sha256: hashValue(buf),
    },
    null,
    2,
  ),
);
