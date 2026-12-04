import { Marked } from './marked.js';

const markdown = new Marked({ gfm: true, breaks: true });
const inlineTags = { strong: 'strong', em: 'em', del: 'del' };
const blockTags = { paragraph: 'p', blockquote: 'blockquote' };

// Decode a single, syntactically complete entity. Model-provided tags, attributes
// and URLs never enter an HTML parser.
function decodeEntities(text, doc) {
  if (!text.includes('&')) return text;
  const decoder = doc.createElement('span');
  return text.replace(/&(?:#\d{1,10}|#x[\da-f]{1,8}|[a-z][\da-z]{0,31});/gi, (entity) => {
    decoder.innerHTML = entity;
    return decoder.textContent;
  });
}

function appendText(parent, text, doc) {
  // Some Chinese responses put whitespace inside a closing **, or punctuation
  // against its outer edge. CommonMark leaves these pairs inside a text token.
  let start = 0;
  for (const match of text.matchAll(/(?<!\*)\*\*(?!\*)([^*\n]+?)\*\*(?!\*)/gu)) {
    if (!/\p{Script=Han}/u.test(match[1])) continue;
    parent.append(decodeEntities(text.slice(start, match.index), doc));
    const strong = doc.createElement('strong');
    strong.textContent = decodeEntities(match[1].trim(), doc);
    parent.append(strong);
    start = match.index + match[0].length;
  }
  parent.append(decodeEntities(text.slice(start), doc));
}

function finishTruncatedEmphasis(tokens) {
  const paragraph = tokens.findLast((token) => token.type !== 'space');
  if (paragraph?.type !== 'paragraph') return;
  const tail = paragraph.tokens.at(-1);
  if (tail?.type !== 'text') return;
  // Only recover an unmistakable, unpaired opening on unfinished Chinese prose.
  // Codespans, escaped stars, closed pairs and earlier paragraphs remain literal.
  const pairs = tail.text.match(/(?<!\*)\*\*(?!\*)/g);
  if (!pairs || pairs.length % 2 === 0) return;
  const end = /(?:^|[，。；：！？、][ \t]*)\*\*(\p{Script=Han}[^*\n`]*\p{Script=Han})$/u.exec(
    tail.text,
  );
  if (!end || end[1].length < 6) return;
  tail.text = tail.text.slice(0, -(2 + end[1].length));
  paragraph.tokens.push({ type: 'strong', tokens: [{ type: 'text', text: end[1] }] });
}

function externalUrl(raw, doc) {
  try {
    const url = new URL(decodeEntities(raw, doc));
    if (['https:', 'http:', 'mailto:'].includes(url.protocol)) return url;
  } catch {
    // Unresolvable links remain readable as ordinary text.
  }
}

function appendTokens(parent, tokens, doc) {
  for (const token of tokens) {
    const simpleTag = inlineTags[token.type] || blockTags[token.type];
    if (simpleTag || token.type === 'heading') {
      const child = doc.createElement(simpleTag || 'h' + token.depth);
      appendTokens(child, token.tokens, doc);
      parent.append(child);
      continue;
    }
    switch (token.type) {
      case 'text':
        if (token.tokens) appendTokens(parent, token.tokens, doc);
        else appendText(parent, token.text, doc);
        break;
      case 'escape':
      case 'html':
        parent.append(token.text);
        break;
      case 'space':
        break;
      case 'br':
      case 'hr':
        parent.append(doc.createElement(token.type));
        break;
      case 'codespan':
      case 'code': {
        const code = doc.createElement('code');
        code.textContent = token.text;
        if (token.type === 'codespan') {
          parent.append(code);
          break;
        }
        if (token.lang && /^[\w+#.-]{1,32}$/.test(token.lang)) code.dataset.language = token.lang;
        const pre = doc.createElement('pre');
        pre.append(code);
        parent.append(pre);
        break;
      }
      case 'link':
      case 'image': {
        const url = externalUrl(token.href, doc);
        const label = url ? doc.createElement('a') : parent;
        if (url) {
          label.href = url.href;
          label.target = '_blank';
          label.rel = 'noopener noreferrer';
          if (token.title) label.title = decodeEntities(token.title, doc);
        }
        // A generated image is a labelled link: rendering a response must not
        // contact an external host, including when reopening a saved conversation.
        if (token.type === 'image') label.append(decodeEntities(token.text || '图片', doc));
        else appendTokens(label, token.tokens, doc);
        if (url) parent.append(label);
        break;
      }
      case 'list': {
        const list = doc.createElement(token.ordered ? 'ol' : 'ul');
        if (token.ordered && Number.isSafeInteger(token.start) && token.start !== 1)
          list.start = token.start;
        for (const item of token.items) {
          const row = doc.createElement('li');
          appendTokens(row, item.tokens, doc);
          list.append(row);
        }
        parent.append(list);
        break;
      }
      case 'checkbox': {
        const check = doc.createElement('input');
        check.type = 'checkbox';
        check.disabled = true;
        check.checked = token.checked;
        check.setAttribute('aria-label', token.checked ? '已完成' : '未完成');
        parent.append(check, ' ');
        break;
      }
      case 'table': {
        const wrapper = doc.createElement('div');
        wrapper.className = 'markdown-table';
        const table = doc.createElement('table');
        const head = doc.createElement('thead');
        const body = doc.createElement('tbody');
        for (const cells of [token.header, ...token.rows]) {
          const header = cells === token.header;
          const row = doc.createElement('tr');
          for (const cell of cells) {
            const td = doc.createElement(header ? 'th' : 'td');
            if (header) td.scope = 'col';
            if (cell.align) td.style.textAlign = cell.align;
            appendTokens(td, cell.tokens, doc);
            row.append(td);
          }
          (header ? head : body).append(row);
        }
        table.append(head, body);
        wrapper.append(table);
        parent.append(wrapper);
        break;
      }
      default:
        parent.append(token.raw);
    }
  }
}

export function renderMarkdown(text, doc = document) {
  const fragment = doc.createDocumentFragment();
  try {
    const tokens = markdown.lexer(text);
    finishTruncatedEmphasis(tokens);
    appendTokens(fragment, tokens, doc);
  } catch {
    fragment.replaceChildren(doc.createTextNode(text));
  }
  return fragment;
}
