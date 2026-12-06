'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { readJSON, safeURL } = require('./files.cjs');
function kineId(url) {
  try {
    const u = new URL(url);
    if (
      !/(^|\.)kinescope\.io$/.test(u.hostname) ||
      u.hostname.startsWith('app.')
    )
      return '';
    const pieces = u.pathname.split('/').filter(Boolean);
    if (['embed', 'player'].includes(pieces[0])) pieces.shift();
    return /^[\w-]{8,64}$/.test(pieces[0] || '') ? pieces[0] : '';
  } catch {
    return '';
  }
}
function readExport(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        const block = JSON.parse(
          Buffer.from(l.trim(), 'base64').toString('utf8'),
        );
        const params =
          typeof block.params === 'string'
            ? JSON.parse(block.params)
            : block.params || {};
        const result = { type: block.type };
        if (block.type === 'video-hosting-with-defence')
          result.video = {
            provider: 'getcourse',
            id: params.config?.file || '',
          };
        if (block.type === 'lesson-files')
          result.files = Object.values(params.files || {}).map((f) => ({
            id: (typeof f.file === 'string' ? f.file : f.file?.hash) || '',
            name: f.name || f.file?.name || '',
          }));
        return result;
      } catch {
        throw Error(
          'Не удалось прочитать строку ' + (i + 1) + ' авторского экспорта',
        );
      }
    });
}
function inlineSignature(lines) {
  const questions = [],
    rules = [];
  const norm = (x) =>
    String(x)
      .toLowerCase()
      .normalize('NFC')
      .replaceAll('ё', 'е')
      .replace(/[\s\u00a0]+/gu, ' ')
      .trim()
      .replace(/[.:?]+$/, '');
  for (const l of lines || []) {
    const text = l.trim();
    const q = text.match(/^(?:вопрос\s*\d+\s*[.):—-]*|\d+[.)])\s*(.+)$/iu);
    const a = text.match(/^[a-zа-я][.)]\s*(.+)$/iu);
    if (q) questions.push(['q', norm(q[1])]);
    else if (a)
      questions.push([
        'a',
        norm(a[1].replace(/\s*[-—–]\s*(правильный ответ|верно)\s*$/iu, '')),
        /[-—–]\s*(правильный ответ|верно)\s*$/iu.test(a[1]),
      ]);
    else if (
      /время|попыток|проходной|лимит|ограничение/iu.test(text) &&
      text.includes(':')
    )
      rules.push(norm(text));
  }
  return { questions: JSON.stringify(questions), rules };
}
function covered(inline, bank) {
  const a = inlineSignature(inline.lines),
    b = inlineSignature(bank.lines);
  if (a.questions === '[]' || a.questions !== b.questions) return false;
  if (
    !a.rules.every((x) =>
      [
        ...b.rules,
        ...(bank.conditions?.lines || []).map((l) =>
          l.toLowerCase().replace(/\.$/, '').trim(),
        ),
      ].includes(x),
    )
  )
    return false;
  const ids = (pics) =>
    (pics || [])
      .map((x) => x.id || x.url || x.path)
      .filter(Boolean)
      .sort()
      .join('|');
  return (
    ids(inline.pictures) ===
    ids((bank.bank || bank.questions || []).flatMap((x) => x.images || []))
  );
}
function prepareLesson(spec, base) {
  if (!spec.snapshot) return { ...spec };
  const raw = readJSON(path.resolve(base, spec.snapshot));
  const quiz = spec.quiz
    ? readJSON(path.resolve(base, spec.quiz))
    : { sets: [] };
  const cards = spec.media || {},
    assets = spec.files || {},
    images = spec.images || {};
  const declared = (q) => {
    const line = (q.conditions?.lines || []).find((x) =>
      /^(?:количество вопросов (?:в тесте|в тестировании)|вопросов в тесте)\s*:/iu.test(
        x,
      ),
    );
    return (
      q.declaredCount ??
      (line ? Number(line.match(/:\s*(\d+)/u)?.[1]) || undefined : undefined)
    );
  };
  const bank = (quiz.sets || []).map((q) => ({
    ...q,
    declaredCount: declared(q),
    sourceUrl: q.url,
    settingsUrl: q.conditions?.url,
    questions: (q.bank || q.questions || []).map((row) => ({
      ...row,
      images: (row.images || []).map((i) => ({
        ...i,
        path: images[i.fullUrl] || images[i.url] || i.path,
      })),
    })),
  }));
  const containsQuestion = (t) =>
    (t.lines || []).some((s) =>
      /^(?:вопрос\s*\d+[.:)\s]|\d+[.)]\s)/iu.test(s.trim()),
    );
  const inline = (raw.tests || [])
    .filter((t) => containsQuestion(t) && !bank.some((b) => covered(t, b)))
    .map((t) => ({
      lines: t.lines,
      images: (t.pictures || []).map((i) => ({
        ...i,
        path: images[i.url] || i.path,
      })),
    }));
  const videos = (raw.vids || []).map((v, i) => {
    const id = v.id || kineId(v.url);
    const provider =
      v.provider?.toLowerCase() === 'kinescope' || kineId(v.url)
        ? 'kinescope'
        : v.provider?.toLowerCase() === 'getcourse'
          ? 'getcourse'
          : 'unknown';
    return {
      provider,
      id,
      sourceUrl: id && provider === 'kinescope' ? v.url : raw.url,
      ...(cards[id] || cards['block-' + (i + 1)] || {}),
    };
  });
  if (spec.teacherExport) {
    const native = readExport(path.resolve(base, spec.teacherExport))
      .filter((b) => b.video)
      .map((b) => b.video);
    if (native.length) {
      const unknown = videos
        .map((v, i) => (v.provider === 'unknown' ? i : -1))
        .filter((i) => i >= 0);
      if (unknown.length === native.length)
        native.forEach((n, i) => {
          videos[unknown[i]] = { ...n, sourceUrl: raw.url, ...cards[n.id] };
        });
      else if (!videos.length)
        native.forEach((n) =>
          videos.push({ ...n, sourceUrl: raw.url, ...cards[n.id] }),
        );
      else if (
        !native.every((n) =>
          videos.some((v) => v.provider === 'getcourse' && v.id === n.id),
        )
      )
        throw Error(
          'Требуется сверка порядка видеоблоков и авторского экспорта',
        );
    }
  }
  const sourceIssues = [];
  if (
    (raw.quizButtons?.length ||
      (raw.tests || []).some((t) => !containsQuestion(t))) &&
    !bank.length &&
    !spec.tests
  )
    sourceIssues.push('Частично · авторский банк ещё не получен');
  if (raw.pendingBlocks?.length && !spec.teacherExport && !spec.videos) {
    for (const block of raw.pendingBlocks)
      videos.push({ provider: 'unknown', id: '', sourceUrl: raw.url });
    sourceIssues.push(
      'На сверку · порядок и источник незаполненных видеоблоков',
    );
  }
  const attachments = [...(raw.attachments || [])];
  for (const f of raw.files || [])
    if (!attachments.some((a) => a.url === f.url)) attachments.push(f);
  return {
    id: String(raw.id || ''),
    title: raw.title,
    module: raw.module,
    moduleId: raw.stream,
    url: raw.url,
    inspected: true,
    sourceIssues,
    ...spec,
    videos: spec.videos || videos,
    attachments:
      spec.attachments ||
      attachments.map((f, i) => ({
        id: f.id || f.url,
        sourceUrl: f.url,
        name: f.download || f.name || '',
        label: f.label,
        path: assets[f.url] || assets[f.download] || f.path,
      })),
    tests: spec.tests || [...bank, ...inline],
  };
}
function readPlan(file) {
  const base = path.dirname(path.resolve(file)),
    raw = readJSON(file);
  if (!raw.course || !Array.isArray(raw.lessons))
    throw Error('Нужны название course и массив lessons');
  const course = typeof raw.course === 'string' ? raw.course : raw.course.title;
  if (!course?.trim()) throw Error('Не указано название специализации');
  return {
    course,
    url: safeURL(raw.url || raw.course.url),
    base,
    lessons: raw.lessons.map((s) => prepareLesson(s, base)),
  };
}
function catalog(file) {
  const raw = readJSON(file),
    groups = Array.isArray(raw) ? raw : raw.modules;
  if (!Array.isArray(groups))
    throw Error('В каталоге ожидается список модулей');
  return groups.map((m) => ({
    module: m.title || m.module,
    id: m.id || safeURL(m.url),
    url: safeURL(m.url),
    lessons: (m.rows || m.lessons || []).map((l) => ({
      id: l.id || safeURL(l.url),
      title: l.title,
      url: safeURL(l.url),
    })),
  }));
}
function specialization(input) {
  const data = readJSON(input),
    source = data.selected || [],
    modules = data.modules || [],
    cards = data.specializations || [];
  if (
    !data.title ||
    !Array.isArray(source) ||
    !Array.isArray(modules) ||
    !Array.isArray(cards)
  )
    throw Error('Нужны название специализации, выбранные модули и снимок базы');
  const clean = (s) =>
    String(s || '')
      .normalize('NFC')
      .trim()
      .toLocaleLowerCase('ru')
      .replace(/\s+/g, ' ');
  const candidates = cards.filter((c) =>
    data.cardId
      ? String(c.id) === String(data.cardId)
      : clean(c.title) === clean(data.title),
  );
  if (candidates.length > 1 || (data.cardId && candidates.length !== 1))
    return {
      title: data.title,
      action: 'review',
      candidates: candidates.map((c) => ({ id: c.id, url: safeURL(c.url) })),
      add: [],
    };
  const card = candidates[0],
    assigned = new Set((card?.moduleIds || []).map(String)),
    add = [],
    keep = [],
    review = [];
  for (const s of source) {
    const url = safeURL(s.url);
    const exact = modules.filter((m) =>
      s.sfId
        ? String(m.id) === String(s.sfId)
        : (s.id && m.sourceId && String(m.sourceId) === String(s.id)) ||
          (url && safeURL(m.sourceUrl) === url),
    );
    const matches =
      exact.length || s.sfId
        ? exact
        : modules.filter(
            (m) =>
              clean(m.title) === clean(s.title) &&
              (!m.sourceId || !s.id || String(m.sourceId) === String(s.id)) &&
              (!m.sourceUrl || !url || safeURL(m.sourceUrl) === url),
          );
    if (matches.length !== 1 || !matches[0].id) {
      review.push({
        module: s.title,
        candidates: matches.map((m) => ({ id: m.id, url: safeURL(m.url) })),
      });
      continue;
    }
    const id = String(matches[0].id),
      record = { sourceId: s.id, sourceUrl: url, id, module: matches[0].title };
    if (assigned.has(id)) keep.push(record);
    else if (!add.some((x) => x.id === id)) add.push(record);
  }
  return {
    title: data.title,
    cardId: card?.id,
    url: safeURL(card?.url),
    action: card ? 'use' : 'create',
    add,
    keep,
    review,
    verified: !!card && !add.length && !review.length,
  };
}
module.exports = { kineId, readExport, readPlan, catalog, specialization };
