import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from '../public/js/chat-markdown.js';

// A recording DOM checks the actual elements/attributes produced by the renderer
// without requiring a browser installation for the server's node:test suite.
function render(source) {
  const elements = [];
  function element(tag) {
    const node = {
      tag,
      dataset: {},
      style: {},
      children: [],
      append(...children) {
        this.children.push(...children);
      },
      setAttribute(name, value) {
        this[name] = value;
      },
    };
    elements.push(node);
    return node;
  }
  const root = renderMarkdown(source, {
    createDocumentFragment: () => element('fragment'),
    createElement: element,
  });
  function text(node) {
    if (typeof node === 'string') return node;
    return node.textContent ?? node.children.map(text).join('');
  }
  const all = (tag) => elements.filter((node) => node.tag === tag);
  return { root, all, text };
}

test('the Chinese project review renders headings and its padded bold delimiters in old replies', () => {
  const md = render(
    '结论先给： **这是个范围收得很准的项目。 ** 下面分三层说。\n\n' +
      '## 一、我认可的三处设计\n\n**1. 指标定义得很明确，可以单独成立。 **\n它把北极星指标定义为十分钟起笔率。',
  );
  assert.deepEqual(md.all('h2').map(md.text), ['一、我认可的三处设计']);
  assert.deepEqual(md.all('strong').map(md.text), [
    '这是个范围收得很准的项目。',
    '1. 指标定义得很明确，可以单独成立。',
  ]);
  assert.doesNotMatch(md.text(md.root), /\*\*|##/u);
});

test('uses semantic GFM elements and preserves literal Markdown in code and escaped text', () => {
  const md = render(
    '3. **正确**\n4. `**原样。 **`\n\n' +
      '> 提示\n\n|课件|进度|\n|---|---:|\n|英语|一页|\n\n' +
      '```js\n## 标题\n**原样。 ** <x>\n```\n\n\\*\\*星号\\*\\*',
  );
  assert.equal(md.all('ol')[0].start, 3);
  assert.equal(md.all('li').length, 2);
  assert.deepEqual(md.all('strong').map(md.text), ['正确']);
  assert.deepEqual(md.all('code').map(md.text), ['**原样。 **', '## 标题\n**原样。 ** <x>']);
  assert.equal(md.all('code')[1].dataset.language, 'js');
  assert.deepEqual(md.all('th').map(md.text), ['课件', '进度']);
  assert.deepEqual(md.all('td').map(md.text), ['英语', '一页']);
  assert.equal(md.text(md.all('blockquote')[0]), '提示');
  assert.match(md.text(md.root), /\*\*星号\*\*$/);
});

test('an unfinished Chinese bold span at the end of a review renders without its opening marker', () => {
  const clipped = '当前能证明的是系统能运行，还不能证明它';
  const md = render('**证据有限**。也就是说，**' + clipped);
  assert.deepEqual(md.all('strong').map(md.text), ['证据有限', clipped]);
  assert.equal(md.text(md.root), '证据有限。也就是说，' + clipped);
  for (const literal of [
    '`也就是说，**' + clipped + '`',
    '也就是说，\\*\\*' + clipped,
    'x ** exponent',
    '也就是说，**' + clipped + '\n\n这是后续的段落。',
  ]) {
    assert.equal(render(literal).all('strong').length, 0);
  }
});

test('raw tags, untrusted link protocols and remote images never become active content', () => {
  const md = render(
    '<b>标签示例</b> [不支持的地址](custom:sample) [参考](https://example.com/guide) ' +
      '![配图](https://example.com/illustration.png)',
  );
  assert.equal(md.all('b').length, 0);
  assert.equal(md.all('img').length, 0);
  assert.match(md.text(md.root), /<b>标签示例<\/b>/);
  assert.deepEqual(
    md.all('a').map((a) => a.href),
    ['https://example.com/guide', 'https://example.com/illustration.png'],
  );
  assert.ok(md.all('a').every((a) => a.rel === 'noopener noreferrer'));
});
