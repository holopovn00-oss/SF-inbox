'use strict';
// Standalone read-only DOM functions for a background tab supplied by the host.
function catalog() {
  const seen = new Set(),
    modules = [],
    lessons = [];
  for (const a of document.querySelectorAll('a[href]')) {
    const u = new URL(a.href, location.href),
      m = u.pathname.match(
        /\/teach\/control\/(stream|lesson)\/view(?:\/id\/(\d+))?\/?$/,
      );
    if (!m || u.origin !== location.origin) continue;
    const id = m[2] || u.searchParams.get('id'),
      title = (
        a.querySelector('.stream-title,.lesson-title,.link.title,.title')
          ?.textContent ||
        a.innerText ||
        ''
      ).trim();
    if (!id || !title || seen.has(m[1] + '/' + id)) continue;
    seen.add(m[1] + '/' + id);
    (m[1] === 'stream' ? modules : lessons).push({ id, title, url: u.href });
  }
  return {
    title: (document.querySelector('h1')?.textContent || document.title).trim(),
    url: location.href,
    modules,
    lessons,
  };
}
function lesson() {
  const blocks = [...document.querySelectorAll('.lt-block')];
  if (!blocks.length) throw Error('Блоки урока не прочитаны');
  const vids = [],
    files = [],
    tests = [],
    unresolved = [];
  for (const block of blocks) {
    if (block.matches('.lt-lesson-feedback-block,.lt-lesson-comment-block'))
      continue;
    const media = [...block.querySelectorAll('iframe[src],video')].filter(
      (e) =>
        e.tagName === 'VIDEO' ||
        /kinescope|player|video|youtu|vimeo|rutube/i.test(e.src || ''),
    );
    if (!media.length && block.matches('.lt-lesson-video'))
      unresolved.push('Видеоблок без доступного источника');
    for (const el of media) {
      const raw =
        el.getAttribute('src') ||
        el.querySelector('source')?.getAttribute('src') ||
        '';
      let url = null;
      try {
        if (raw) url = new URL(raw, location.href);
      } catch {}
      const kine = url && /(^|\.)kinescope\.io$/.test(url.hostname);
      vids.push({
        provider: kine ? 'kinescope' : 'unknown',
        url: kine ? url.origin + url.pathname : '',
        kind: el.tagName.toLowerCase(),
      });
    }
    for (const a of block.querySelectorAll('a[href]')) {
      const u = new URL(a.href, location.href);
      if (
        !['https:', 'http:'].includes(u.protocol) ||
        !(
          a.closest('.lt-lesson-files') ||
          a.hasAttribute('download') ||
          /fileservice|\/system\/files\/|\.(?:pdf|pptx?|docx?|xlsx?|zip|csv)$/i.test(
            u.pathname,
          )
        )
      )
        continue;
      files.push({
        url: u.href,
        label: a.textContent.trim(),
        download: a.getAttribute('download') || '',
        block: block.className,
      });
    }
    const content = block.querySelector('.modal-block-content,.note-editable');
    if (!content) continue;
    const lines = (content.innerText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const start = lines.findIndex((x) =>
      /проверьте\s+(?:(?:свои|ваши)\s+)?знания|^вопрос\s*1[.) :]/iu.test(x),
    );
    if (start >= 0)
      tests.push({
        lines: lines.slice(start),
        pictures: [...content.querySelectorAll('img[src]')]
          .filter((i) => !i.src.includes('/mimetypes/'))
          .map((i) => ({ url: i.src, alt: i.alt })),
      });
  }
  const banks = [
    ...document.querySelectorAll('a[href*="questionary/update-testing"]'),
  ].map((a) => a.href);
  return {
    title: (document.querySelector('h1')?.innerText || document.title).trim(),
    editUrl: location.href,
    vids,
    files,
    tests,
    quizLinks: banks,
    pendingBlocks: unresolved,
    kinds: blocks.map((b) => b.className),
  };
}
function quiz() {
  const rows = [...document.querySelectorAll('.questionary-list-item')].filter(
    (q) => q.querySelector('.question-title'),
  );
  if (!rows.length) throw Error('Авторский банк вопросов не прочитан');
  return rows.map((q) => {
    const variants = [...q.querySelectorAll('.question-variant')].filter((v) =>
      v.querySelector('.variant-value'),
    );
    return {
      text:
        q.querySelector('.question-title-input')?.value ||
        q.querySelector('.question-title').innerText.trim(),
      desc: q.querySelector('.question-description-input')?.value || '',
      points: q.querySelector('.question-points-input')?.value || '',
      options: variants.map((v) => ({
        value:
          v.querySelector('.variant-value')?.value ||
          v.querySelector('.variant-value')?.innerText ||
          '',
        right: v.querySelector('.variant-is-right')?.checked,
        note:
          v.querySelector('.variant-description-input,.variant-notice-input')
            ?.value || '',
      })),
      images: [...q.querySelectorAll('img[src]')]
        .filter((i) => !/(?:\/mimetypes\/|blank\.gif)/i.test(i.src))
        .map((i) => ({
          url: i.src,
          alt: i.alt,
          choiceIndex: variants.indexOf(i.closest('.question-variant')),
        })),
    };
  });
}
function kinescopeCard() {
  const links = [...document.querySelectorAll('a[href]')];
  const preview = links.find((a) =>
    /предпросмотр|preview/iu.test(a.innerText || ''),
  );
  const names = [
    ...new Set(
      [...document.querySelectorAll('[title]')]
        .map((e) => e.title)
        .filter((t) =>
          /\.(mp4|mov|m4v|webm|mkv|avi|wmv|mpeg|mpg|mts|m2ts)$/i.test(t),
        ),
    ),
  ];
  const subs = links.find((a) =>
    /\/captions\/?$/.test(new URL(a.href).pathname),
  );
  return {
    card: location.origin + location.pathname,
    preview: preview?.href || '',
    originalNames: names,
    subtitlesPage: subs?.href || '',
  };
}
function russianTracks() {
  const tracks = [...document.querySelectorAll('a[href*="/captions/view/"]')]
    .map((a) => ({ url: a.href, label: a.innerText.trim() }))
    .filter((x) => /русск|russian|^ru(?:$|[\s-])/iu.test(x.label))
    .map((x) => ({
      ...x,
      lang: 'ru',
      kind: /автомат|automatic|auto-generated/iu.test(x.label)
        ? 'automatic'
        : /отредакт|edited/iu.test(x.label)
          ? 'edited'
          : 'author',
    }));
  return tracks.sort(
    (a, b) => Number(a.kind === 'automatic') - Number(b.kind === 'automatic'),
  );
}
module.exports = { catalog, lesson, quiz, kinescopeCard, russianTracks };
