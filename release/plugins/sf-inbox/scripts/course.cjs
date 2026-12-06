'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  label,
  inside,
  safeURL,
  shortTitle,
  titleKey,
  fileHash,
  hashValue,
  storeFile,
  checkAttachment,
} = require('./files.cjs');
const { inspectVideo, checkVtt } = require('./media.cjs');
const { signature, makeDocx } = require('./quiz.cjs');
const { kineId } = require('./source.cjs');
function project(root, create = false) {
  root = path.resolve(root);
  if (create) fs.mkdirSync(root, { recursive: true });
  if (!fs.existsSync(root)) throw Error('Папка курса не найдена');
  const state = inside(root, '.sf-inbox');
  if (create) fs.mkdirSync(state, { recursive: true });
  const filename = inside(root, '.sf-inbox/ledger.sqlite');
  if (!create && !fs.existsSync(filename))
    throw Error('В этой папке нет журнала SF inbox');
  const db = new DatabaseSync(filename);
  db.exec(
    'PRAGMA busy_timeout=20000; CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS lessons (id TEXT PRIMARY KEY, folder TEXT NOT NULL UNIQUE COLLATE NOCASE, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  );
  return { root, db };
}
function transaction(p, work) {
  p.db.exec('BEGIN IMMEDIATE');
  try {
    const r = work();
    p.db.exec('COMMIT');
    return r;
  } catch (e) {
    p.db.exec('ROLLBACK');
    throw e;
  }
}
function courseName(p, name, url = '') {
  const get = (k) =>
    p.db.prepare('SELECT value FROM meta WHERE name=?').get(k)?.value;
  const old = get('course');
  if (old && name && old !== name)
    throw Error('В папке уже ведётся другая специализация · ' + old);
  const original = get('url');
  if (original && url && original !== url)
    throw Error('В папке другая ссылка программы');
  const put = p.db.prepare('INSERT OR IGNORE INTO meta VALUES(?,?)');
  if (name) put.run('course', name);
  if (url) put.run('url', url);
  return old || name || '';
}
function rows(p) {
  return p.db
    .prepare('SELECT data FROM lessons ORDER BY rowid')
    .all()
    .map((r) => JSON.parse(r.data));
}
function save(p, r) {
  p.db
    .prepare(
      'INSERT INTO lessons(id,folder,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET folder=excluded.folder,data=excluded.data',
    )
    .run(r.key, r.folder, JSON.stringify(r));
}
function keyFor(l) {
  return JSON.stringify([
    String(l.moduleId || l.module),
    String(l.id || safeURL(l.url)),
  ]);
}
function srcFile(base, v) {
  return v ? path.resolve(base, v) : null;
}
function existing(p, file) {
  return !!(file?.rel && fs.existsSync(inside(p.root, file.rel)));
}
function collectLesson(p, l, base, only = 'all') {
  if (!l.module || !l.title || !(l.id || safeURL(l.url)))
    throw Error(
      'У урока нужны модуль, название и подтверждённый ID или ссылка',
    );
  const key = keyFor(l),
    found = p.db.prepare('SELECT data FROM lessons WHERE id=?').get(key),
    old = found ? JSON.parse(found.data) : null;
  const folder = old?.folder || label(l.module) + '/' + label(l.title);
  if (folder.split('/')[0].toLowerCase() === '.sf-inbox')
    throw Error('Имя модуля совпало со служебным каталогом');
  const owner = p.db
    .prepare('SELECT id FROM lessons WHERE folder=? COLLATE NOCASE')
    .get(folder);
  if (owner && owner.id !== key)
    throw Error('На сверку · два урока претендуют на папку ' + folder);
  const r = {
    key,
    folder,
    module: l.module,
    title: l.title,
    id: String(l.id || ''),
    url: safeURL(l.url) || old?.url || '',
    inspected: l.inspected ?? old?.inspected ?? false,
    state: l.state ?? old?.state ?? '',
    notes: [...new Set([...(old?.notes || []), ...(l.notes || [])])],
    seen: { ...(old?.seen || {}) },
    sourceIssues: l.sourceIssues ?? old?.sourceIssues ?? [],
    blocks: old?.blocks ?? null,
    parts: old?.parts || [],
    materials: old?.materials || [],
    tests: old?.tests || [],
  };
  fs.mkdirSync(inside(p.root, folder), { recursive: true });
  const wanted = (g) => only === 'all' || only === g;
  const pathFor = (filename, sub = '') =>
    folder + '/' + (sub ? sub + '/' : '') + label(filename);
  function receive(item, source, rel, previous, expected) {
    try {
      if (
        (!source || (!Buffer.isBuffer(source) && !fs.existsSync(source))) &&
        existing(p, previous?.file) &&
        (!expected || expected.toLowerCase() === previous.file.sha)
      ) {
        const d = inside(p.root, previous.file.rel);
        if (fileHash(d) === previous.file.sha) return previous.file;
      }
      return storeFile(p.root, rel, source, expected);
    } catch (e) {
      item.issues.push(e.message);
      return null;
    }
  }
  if (Array.isArray(l.videos) && (wanted('videos') || wanted('captions'))) {
    const parts = [],
      seen = new Map();
    r.blocks = l.videos.length;
    r.seen.videos = true;
    if (wanted('captions')) r.seen.captions = true;
    for (const [index, v] of l.videos.entries()) {
      const id = v.id || kineId(v.sourceUrl || v.url),
        provider = String(v.provider || 'unknown').toLowerCase(),
        k = id ? provider + '/' + id : 'block/' + index;
      if (seen.has(k)) {
        const held = seen.get(k);
        for (const field of [
          'path',
          'sourceUrl',
          'card',
          'originalName',
          'captions',
        ])
          if (!held[field] && v[field]) held[field] = v[field];
        continue;
      }
      seen.set(k, { ...v, id, provider, k });
    }
    for (const [idx, v] of [...seen.values()].entries()) {
      const prior = old?.parts.find((x) => x.k === v.k),
        number = idx + 1;
      const part = {
        ...prior,
        k: v.k,
        id: v.id || '',
        provider: v.provider,
        number,
        originalName: v.originalName || prior?.originalName || '',
        source: safeURL(v.sourceUrl) || prior?.source || r.url,
        card: safeURL(v.card) || prior?.card || '',
        lookup: v.lookup || prior?.lookup || '',
        issues: [],
        videoIssues: prior?.videoIssues || [],
        captionIssues: prior?.captionIssues || [],
      };
      if (wanted('videos')) {
        part.videoIssues = [];
        part.file = null;
        if (!v.id || !['kinescope', 'getcourse'].includes(v.provider))
          part.videoIssues.push('На сверку · источник видео не подтверждён');
        else {
          const src = srcFile(base, v.path);
          const ext = path
            .extname(part.originalName || v.path || prior?.file?.rel || '')
            .toLowerCase();
          if (
            !/^\.(mp4|mov|m4v|webm|mkv|avi|wmv|mpeg|mpg|mts|m2ts|qt)$/.test(ext)
          )
            part.videoIssues.push(
              'На сверку · неизвестен исходный формат видео',
            );
          else {
            const rec = { issues: part.videoIssues };
            let info;
            try {
              if (src && fs.existsSync(src)) info = inspectVideo(src);
              else if (existing(p, prior?.file))
                info = { seconds: prior.seconds, decoded: prior.decoded };
            } catch (e) {
              part.videoIssues.push(e.message);
            }
            if (!part.videoIssues.length)
              part.file = receive(
                rec,
                src,
                pathFor(label(l.title) + ' — часть ' + number + ext),
                prior,
                v.sha256,
              );
            if (part.file) {
              part.seconds = info?.seconds;
              part.decoded = !!info?.decoded;
              if (!part.decoded)
                part.videoIssues.push(
                  'На сверку · контейнер проверен, требуется проверка воспроизведения',
                );
            }
          }
        }
        if (v.provider === 'kinescope') {
          if (!part.card)
            part.videoIssues.push(
              'На сверку · отсутствует подтверждённая карточка Kinescope',
            );
          if (
            !part.originalName ||
            titleKey(part.originalName) !== titleKey(l.title)
          )
            part.videoIssues.push(
              'На сверку · GetCourse «' +
                l.title +
                '», оригинал «' +
                (part.originalName || 'имя неизвестно') +
                '»',
            );
        }
      }
      if (wanted('captions')) {
        part.captionIssues = [];
        const tracks = (v.captions || []).filter((c) =>
          /^(ru(?:[-_].*)?|русский|russian)$/iu.test(c.lang || ''),
        );
        const priority = (c) =>
          ['author', 'edited', 'авторская', 'отредактированная'].includes(
            String(c.kind || '').toLowerCase(),
          )
            ? 0
            : 1;
        tracks.sort((a, b) => priority(a) - priority(b));
        if (tracks.length) {
          const track = tracks[0],
            src = srcFile(base, track.path),
            priorTrack = prior?.caption,
            rec = { issues: part.captionIssues };
          part.captionAvailable = true;
          part.captionType = track.kind || 'тип неизвестен';
          part.caption = null;
          try {
            if (
              priorTrack?.corrected &&
              existing(p, priorTrack) &&
              fileHash(inside(p.root, priorTrack.rel)) === priorTrack.sha &&
              (!src ||
                fileHash(src) === priorTrack.originalSha ||
                fileHash(src) === priorTrack.sha)
            ) {
              part.caption = priorTrack;
            } else {
              const valid =
                src && fs.existsSync(src)
                  ? checkVtt(fs.readFileSync(src), part.seconds)
                  : null;
              if (valid?.errors.length) throw Error(valid.errors.join(' · '));
              part.caption = receive(
                rec,
                src,
                pathFor(
                  shortTitle(l.title) + ' — часть ' + number + '.vtt',
                  'транскрипт',
                ),
                { file: priorTrack },
                track.sha256,
              );
              if (valid) {
                part.cues = valid.cues;
                part.audioReview = valid.review;
                if (!valid.durationChecked)
                  part.captionIssues.push(
                    'На сверку · длительность связанного видео не подтверждена',
                  );
                if (valid.review.includes('Русский текст не подтверждён'))
                  part.captionIssues.push(
                    'На сверку · русский текст не подтверждён',
                  );
              }
            }
          } catch (e) {
            part.captionIssues.push(e.message);
          }
        } else if (!prior?.caption || Object.hasOwn(v, 'captions')) {
          part.captionAvailable = false;
          part.caption = null;
          part.captionIssues.push(
            v.captionStatus ||
              'На сверку · русская дорожка отсутствует или ещё не проверена',
          );
        }
      }
      part.issues = [...part.videoIssues, ...part.captionIssues];
      parts.push(part);
    }
    r.parts = parts;
  }
  if (wanted('materials') && Array.isArray(l.attachments)) {
    const grouped = new Map(),
      hashes = new Map();
    r.materials = [];
    r.seen.materials = true;
    for (const [index, a] of l.attachments.entries()) {
      const url = safeURL(a.sourceUrl || a.url),
        id = String(a.id || url || 'block/' + index),
        filename = a.name || a.download,
        src = srcFile(base, a.path);
      if (grouped.has(id) && grouped.get(id).file) continue;
      let item = grouped.get(id);
      if (!item) {
        item = {
          id,
          name: filename || '',
          source: url,
          kind:
            a.category === 'presentation' ||
            /\bPowerPoint\b|презентаци/iu.test(a.label || '') ||
            /\.(pptx?|odp)$/i.test(filename || '')
              ? 'presentation'
              : 'other',
          issues: [],
        };
        grouped.set(id, item);
        r.materials.push(item);
      }
      item.issues = [];
      try {
        if (!filename)
          throw Error('На сверку · неизвестно исходное имя вложения');
        if (src && fs.existsSync(src)) {
          checkAttachment(src, filename);
          const sha = fileHash(src);
          if (hashes.has(sha)) {
            r.materials = r.materials.filter((x) => x !== item);
            grouped.set(id, hashes.get(sha));
            continue;
          }
          const entry = receive(
            item,
            src,
            pathFor(filename),
            null,
            a.sha256 || sha,
          );
          item.file = entry;
          if (entry) hashes.set(sha, item);
        } else
          item.file = receive(
            item,
            null,
            pathFor(filename),
            old?.materials.find((x) => x.id === id),
            a.sha256,
          );
      } catch (e) {
        item.issues.push(e.message);
      }
    }
  }
  if (wanted('tests') && Array.isArray(l.tests)) {
    const uniq = new Map();
    for (const t of l.tests) {
      const sig = signature(t, base);
      if (!uniq.has(sig)) uniq.set(sig, t);
    }
    r.tests = [];
    r.seen.tests = true;
    const seenNames = new Set();
    for (const [sig, t] of uniq) {
      const item = {
        id: sig,
        source: safeURL(t.sourceUrl || t.url),
        settings: safeURL(t.settingsUrl || t.conditions?.url),
        issues: [],
        declared: t.declaredCount ?? null,
      };
      const pos = r.tests.length + 1;
      let suffix = uniq.size > 1 ? ' — ' + label(t.name || 'тест ' + pos) : '';
      if (seenNames.has(suffix.toLowerCase())) suffix += ' (' + pos + ')';
      seenNames.add(suffix.toLowerCase());
      item.name =
        'Тест для «' + label(shortTitle(r.title)) + '»' + suffix + '.docx';
      try {
        const q = makeDocx('Тест для «' + shortTitle(r.title) + '»', t, base);
        item.count = q.count;
        item.file = receive(item, q.bytes, pathFor(item.name), null);
        if (item.declared !== null && Number(item.declared) !== q.count) {
          const n = q.count % 100,
            last = q.count % 10,
            word =
              n >= 11 && n <= 14
                ? 'вопросов'
                : last === 1
                  ? 'вопрос'
                  : last >= 2 && last <= 4
                    ? 'вопроса'
                    : 'вопросов';
          item.issues.push(
            'На сверку · ' +
              q.count +
              ' ' +
              word +
              ' в банке, ' +
              item.declared +
              ' в описании',
          );
        }
        if (t.complete === false)
          item.issues.push('Частично · получен фрагмент банка');
      } catch (e) {
        item.issues.push(e.message);
      }
      r.tests.push(item);
    }
  }
  save(p, r);
  return r;
}
function inspectCourse(p, deep = true) {
  const list = rows(p),
    issues = [],
    counts = {
      lessons: list.length,
      blocks: 0,
      video: 0,
      test: 0,
      vtt: 0,
      presentation: 0,
      other: 0,
      files: 0,
    };
  for (const r of list) {
    r.files = [];
    r.problems = [];
    const registered = new Set();
    const issue = (s) => {
      r.problems.push(s);
      issues.push({ module: r.module, lesson: r.title, url: r.url, reason: s });
    };
    function check(obj, kind, sourceIssues = []) {
      sourceIssues.forEach(issue);
      if (!obj) return;
      const name = obj.rel,
        disk = inside(p.root, name);
      registered.add(name);
      try {
        if (
          !fs.statSync(disk).isFile() ||
          fs.statSync(disk).size !== obj.bytes ||
          (deep && fileHash(disk) !== obj.sha)
        )
          throw Error();
        if (!r.files.some((f) => f.rel === name)) {
          r.files.push({ rel: name, kind });
          counts[kind]++;
          counts.files++;
        }
      } catch {
        issue('Файл отсутствует или изменён · ' + name);
      }
    }
    for (const problem of r.sourceIssues || []) issue(problem);
    if (
      r.inspected &&
      r.state !== 'В разработке' &&
      ['videos', 'tests', 'materials', 'captions'].some((g) => !r.seen?.[g])
    )
      issue('На сверку · обработаны только выбранные категории');
    counts.blocks += Number(r.blocks) || 0;
    for (const part of r.parts) {
      check(part.file, 'video', part.videoIssues);
      check(part.caption, 'vtt', part.captionIssues);
    }
    for (const t of r.tests) check(t.file, 'test', t.issues);
    for (const m of r.materials) check(m.file, m.kind, m.issues);
    if (!r.inspected && r.state !== 'В разработке')
      issue('На сверку · источник урока ещё не проверен');
    const folder = inside(p.root, r.folder);
    if (!fs.existsSync(folder)) {
      issue('Нет папки урока');
      continue;
    }
    function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name),
          rel = path.relative(p.root, f).split(path.sep).join('/');
        if (e.isSymbolicLink()) {
          issue('На сверку · ссылка в папке ' + rel);
          continue;
        }
        if (e.isDirectory()) walk(f);
        else if (!registered.has(rel)) issue('Файл вне реестра · ' + rel);
      }
    }
    walk(folder);
  }
  const folders = new Set(list.map((r) => r.folder.toLowerCase()));
  const atRoot = fs.readdirSync(p.root, { withFileTypes: true });
  for (const f of atRoot)
    if (
      f.isFile() &&
      !f.name.startsWith('.') &&
      ![
        'Реестр материалов уроков.html',
        'Видео, скачанные с GetCourse.html',
      ].includes(f.name)
    )
      issues.push({ reason: 'Файл вне папки урока · ' + f.name });
  for (const m of atRoot.filter(
    (x) => x.isDirectory() && !x.isSymbolicLink() && x.name !== '.sf-inbox',
  )) {
    for (const d of fs.readdirSync(inside(p.root, m.name), {
      withFileTypes: true,
    }))
      if (
        d.isDirectory() &&
        !folders.has((m.name + '/' + d.name).toLowerCase())
      )
        issues.push({
          module: m.name,
          lesson: d.name,
          reason: 'Папка урока вне реестра',
        });
      else if (d.isFile() && !d.name.startsWith('.'))
        issues.push({
          module: m.name,
          reason: 'Файл вне папки урока · ' + m.name + '/' + d.name,
        });
  }
  return { course: courseName(p), rows: list, counts, issues };
}
module.exports = {
  project,
  transaction,
  courseName,
  rows,
  keyFor,
  collectLesson,
  inspectCourse,
  save,
};
