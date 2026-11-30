// Only the sections selected by the student leave the browser.
export function parseMarkdownNote(markdown, filename = '') {
  const lines = markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (end > 0) lines.splice(0, end + 1);
  }
  const ranges = [];
  let firstTitle = '';
  let section = { title: '', body: [] };
  let fence = '';
  function next(title, level) {
    if (section.title || section.body.some((line) => line.trim())) ranges.push(section);
    section = { title, level, body: [] };
    if (!firstTitle) firstTitle = title;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !line.slice(marker[0].length).trim()
      )
        fence = '';
      section.body.push(line);
      continue;
    }
    const heading = !fence && line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*$/);
    if (heading) next(heading[2].replace(/\s+#+\s*$/, '').trim(), heading[1].length);
    else if (!fence && line.trim() && /^ {0,3}(?:=+|-{2,})\s*$/.test(lines[i + 1] || '')) {
      next(line.trim(), lines[i + 1].trim()[0] === '=' ? 1 : 2);
      i++;
    } else section.body.push(line);
  }
  if (section.title || section.body.some((line) => line.trim())) ranges.push(section);
  const title = (filename.replace(/\.markdown$|\.md$/i, '') || firstTitle || '学习笔记').slice(
    0,
    120,
  );
  const sections = ranges
    .filter(
      (range, i) =>
        !(
          i === 0 &&
          range.level === 1 &&
          ranges.length > 1 &&
          ranges.slice(1).every((r) => r.level > 1) &&
          !range.body.join('').trim()
        ),
    )
    .map(({ title: heading, body }) => ({
      title: (heading || title).slice(0, 120),
      sourceHeading: heading.slice(0, 240),
      text: body.join('\n').trim() || heading,
    }));
  return { title, sections };
}

export function isObsidianNoteLink(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'obsidian:' &&
      url.host === 'open' &&
      !url.username &&
      !url.password &&
      !url.pathname &&
      !url.hash &&
      !!url.searchParams.get('vault') &&
      !!url.searchParams.get('file') &&
      [...url.searchParams.keys()].every((key) => ['vault', 'file'].includes(key))
    );
  } catch {
    return false;
  }
}
