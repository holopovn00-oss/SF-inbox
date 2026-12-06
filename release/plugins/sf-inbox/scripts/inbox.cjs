'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const {
  readJSON,
  inside,
  safeURL,
  fileHash,
  atomic,
  storeFile,
} = require('./files.cjs');
const {
  project,
  transaction,
  courseName,
  collectLesson,
  inspectCourse,
  rows,
  save,
} = require('./course.cjs');
const { readExport, catalog, readPlan } = require('./source.cjs');
const { checkVtt, inspectVideo } = require('./media.cjs');
const { publish } = require('./reports.cjs');
const HELP = [
  'SF inbox · локальный сбор материалов',
  'catalog каталог.json | inspect-export экспорт.txt | plan задание.json',
  'specialization сверка-базы.json | download запрос.json файл',
  'template папка [название] | collect задание.json папка [all|videos|captions|tests|materials]',
  'audit папка | report папка | video файл',
  'vtt файл.vtt [длительность-в-секундах или путь-к-видео]',
  'replace-vtt папка относительный-путь новый.vtt sha256 описание-проверки-по-звуку',
  'job папка reserve|update|status данные.json',
  'note папка id-урока текст [название-модуля]',
].join('\n');
function using(root, create, fn) {
  const p = project(root, create);
  try {
    return fn(p);
  } finally {
    p.db.close();
  }
}
function job(p, op, v) {
  if (!v.scope || !v.assetId || !['upload', 'captions'].includes(v.operation))
    throw Error('Нужны scope, assetId и операция upload или captions');
  const key = JSON.stringify([v.scope, v.assetId, v.operation]),
    get = () => p.db.prepare('SELECT data FROM jobs WHERE id=?').get(key);
  return transaction(p, () => {
    const raw = get(),
      old = raw ? JSON.parse(raw.data) : null;
    if (op === 'status') return old || { state: 'new' };
    if (op === 'reserve') {
      if (old) return { ...old, perform: false };
      if (!String(v.approval || '').trim())
        throw Error(
          'Укажите фактическое решение редактора об объёме, стоимости и хранении',
        );
      const data = {
        key,
        state: 'reserved',
        approval: v.approval,
        at: new Date().toISOString(),
      };
      p.db
        .prepare('INSERT INTO jobs VALUES(?,?)')
        .run(key, JSON.stringify(data));
      return { ...data, perform: true };
    }
    if (op !== 'update' || !old)
      throw Error('Для обновления нужна существующая запись');
    if (!['submitted', 'complete', 'review'].includes(v.state))
      throw Error('Состояние должно быть submitted, complete или review');
    if (old.state === 'complete' && v.state !== 'complete')
      throw Error('Завершённая операция уже учтена');
    const card = safeURL(v.card) || old.card,
      jobId = String(v.jobId || old.jobId || '');
    if (v.state !== 'review' && !(card || jobId))
      throw Error('Укажите подтверждённую карточку или ID задания');
    if ((old.card && card !== old.card) || (old.jobId && jobId !== old.jobId))
      throw Error('Получен другой идентификатор для выполненной операции');
    const data = {
      ...old,
      state: v.state,
      card,
      jobId,
      note: v.note || old.note || '',
    };
    p.db
      .prepare('UPDATE jobs SET data=? WHERE id=?')
      .run(JSON.stringify(data), key);
    return { ...data, perform: false };
  });
}
function replaceTrack(p, rel, input, expected, evidence) {
  rel = rel.split(/[\\/]/).join('/');
  const dest = inside(p.root, rel);
  if (!/^[a-f\d]{64}$/i.test(expected || '') || !evidence?.trim())
    throw Error('Укажите исходный SHA-256 и подтверждённые по звуку интервалы');
  const bytes = fs.readFileSync(input),
    newSha = fileHash(input);
  let changed = false,
    backup;
  try {
    return transaction(p, () => {
      const r = rows(p).find((x) =>
        x.parts.some((v) => v.caption?.rel === rel),
      );
      if (!r) throw Error('Дорожка не указана в журнале');
      const part = r.parts.find((v) => v.caption?.rel === rel);
      if (part.caption.sha === newSha && fileHash(dest) === newSha)
        return { alreadyApplied: true, sha: newSha };
      if (part.caption.sha !== expected || !part.seconds)
        throw Error('Дорожка или подтверждённая длительность изменились');
      const scan = checkVtt(bytes, part.seconds);
      if (scan.errors.length || !/[А-Яа-яЁё]/u.test(bytes.toString('utf8')))
        throw Error(
          'Исправленный VTT не прошёл проверку · ' + scan.errors.join(' · '),
        );
      const actual = fileHash(dest),
        archive = '.sf-inbox/original-vtt/' + expected + '.vtt';
      backup = inside(p.root, archive);
      if (actual === expected) {
        storeFile(p.root, archive, dest, expected);
        atomic(dest, bytes);
        changed = true;
      } else if (
        actual !== newSha ||
        !fs.existsSync(backup) ||
        fileHash(backup) !== expected
      )
        throw Error('Файл был изменён вне этого исправления');
      part.caption = {
        ...part.caption,
        sha: newSha,
        bytes: bytes.length,
        corrected: true,
        originalSha: part.caption.originalSha || expected,
        evidence,
      };
      part.cues = scan.cues;
      part.audioReview = scan.review;
      part.captionIssues = [];
      part.issues = [...(part.videoIssues || [])];
      save(p, r);
      return {
        file: rel,
        sha: newSha,
        cues: scan.cues,
        audioReview: scan.review,
      };
    });
  } catch (e) {
    if (changed && fileHash(dest) === newSha)
      atomic(dest, fs.readFileSync(backup));
    throw e;
  }
}
function run([cmd, ...args]) {
  if (!cmd || ['--help', 'help', '-h'].includes(cmd)) return HELP;
  const need = (n) => {
    if (args.length < n)
      throw Error('Недостаточно аргументов. Используйте --help');
  };
  if (cmd === 'download') {
    need(2);
    return require('./download.cjs').download(args[0], args[1]);
  }
  if (cmd === 'specialization') {
    need(1);
    return require('./source.cjs').specialization(args[0]);
  }
  if (cmd === 'catalog') {
    need(1);
    return catalog(args[0]);
  }
  if (cmd === 'inspect-export') {
    need(1);
    return readExport(args[0]);
  }
  if (cmd === 'plan') {
    need(1);
    const p = readPlan(args[0]);
    return {
      course: p.course,
      lessons: p.lessons.map((l) => ({
        module: l.module,
        lesson: l.title,
        url: safeURL(l.url),
        blocks: l.videos?.length ?? null,
        uniqueKnownVideos: new Set(
          (l.videos || [])
            .filter((v) => v.id)
            .map((v) => v.provider + '/' + v.id),
        ).size,
        tests: l.tests?.length,
        attachments: l.attachments?.length,
      })),
    };
  }
  if (cmd === 'video') {
    need(1);
    return inspectVideo(args[0]);
  }
  if (cmd === 'vtt') {
    need(1);
    let duration;
    if (args[1]) {
      duration = Number(args[1]);
      if (!Number.isFinite(duration)) duration = inspectVideo(args[1]).seconds;
      if (!(duration > 0))
        throw Error('Длительность должна быть положительной');
    }
    const scan = checkVtt(fs.readFileSync(args[0]), duration);
    if (scan.errors.length) process.exitCode = 2;
    return scan;
  }
  if (cmd === 'template') {
    need(1);
    return using(args[0], true, (p) => {
      if (rows(p).length)
        throw Error('Для пустого шаблона выберите папку без собранных уроков');
      const d = inspectCourse(p);
      d.course = args[1] || 'Шаблон';
      return { reports: publish(p.root, d) };
    });
  }
  if (cmd === 'collect') {
    need(2);
    const plan = readPlan(args[0]),
      only = args[2] || 'all';
    if (!['all', 'videos', 'captions', 'tests', 'materials'].includes(only))
      throw Error('Неизвестный режим ' + only);
    return using(args[1], true, (p) => {
      transaction(p, () => courseName(p, plan.course, plan.url));
      const failed = [];
      for (const lesson of plan.lessons) {
        try {
          transaction(p, () => collectLesson(p, lesson, plan.base, only));
        } catch (e) {
          failed.push({
            module: lesson.module,
            lesson: lesson.title,
            reason: e.message,
          });
        }
      }
      return transaction(p, () => {
        const d = inspectCourse(p, false),
          reports = publish(p.root, d);
        if (failed.length) process.exitCode = 2;
        return { counts: d.counts, issues: d.issues, failed, reports };
      });
    });
  }
  if (['audit', 'report'].includes(cmd)) {
    need(1);
    return using(args[0], false, (p) =>
      transaction(p, () => {
        const d = inspectCourse(p, true);
        const reports = cmd === 'report' ? publish(p.root, d) : undefined;
        return { counts: d.counts, issues: d.issues, reports };
      }),
    );
  }
  if (cmd === 'replace-vtt') {
    need(5);
    return using(args[0], false, (p) => {
      const result = replaceTrack(p, ...args.slice(1));
      return {
        ...result,
        reports: transaction(p, () => publish(p.root, inspectCourse(p, false))),
      };
    });
  }
  if (cmd === 'job') {
    need(3);
    return using(args[0], true, (p) => job(p, args[1], readJSON(args[2])));
  }
  if (cmd === 'note') {
    need(3);
    return using(args[0], false, (p) =>
      transaction(p, () => {
        const matches = rows(p).filter(
          (r) => r.id === args[1] && (!args[3] || r.module === args[3]),
        );
        if (matches.length !== 1) throw Error('Уточните ID урока и модуль');
        const r = matches[0];
        r.notes = [...new Set([...r.notes, args[2]])];
        save(p, r);
        return { reports: publish(p.root, inspectCourse(p, false)) };
      }),
    );
  }
  throw Error('Неизвестная команда ' + cmd);
}
if (require.main === module) {
  Promise.resolve()
    .then(() => run(process.argv.slice(2)))
    .then((value) =>
      console.log(
        typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
module.exports = { run };
