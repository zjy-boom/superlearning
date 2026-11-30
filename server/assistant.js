import { modelConfigured } from './coach.js';

export async function answerQuestion(input, history, env, skillInstructions) {
  if (modelConfigured(env)) {
    try {
      const res = await fetch(env.MODEL_BASE_URL.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + env.MODEL_API_KEY,
        },
        body: JSON.stringify({
          model: env.MODEL_NAME,
          max_tokens: 1500,
          messages: [
            {
              role: 'system',
              content:
                '你是看山，一位通用个人助手。用用户的语言回答，先给一句直白的解释。引入术语时配一个具体例子，按用户希望的深度展开。学习约定是可选工具，只有用户需要时才提。当前只提供对话，你可以给出建议和内容；不要声称浏览网页、读写文件、设置提醒或操作设备。' +
                (skillInstructions
                  ? '用户选择了一项技能。下面的技能文档提供方法参考。只采用适用于这次对话的部分。需要的资料若未提供，向用户询问。'
                  : ''),
            },
            ...(skillInstructions
              ? [{ role: 'user', content: '本次所选技能文档\n' + skillInstructions }]
              : []),
            ...history.slice(-12).map(({ role, text }) => ({ role, content: text })),
            { role: 'user', content: input },
          ],
        }),
      });
      if (!res.ok) throw new Error();
      const text = (await res.json()).choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) return text.trim().slice(0, 12000);
    } catch {
      if (skillInstructions)
        throw Object.assign(new Error('技能调用没有完成，请稍后重试。'), { status: 503 });
      return '模型暂时没有响应，请稍后重试。';
    }
    if (skillInstructions)
      throw Object.assign(new Error('模型未返回技能结果，请重试。'), { status: 503 });
  }
  const split = input.match(/^(?:请|帮我)?(统计字数|整理成清单|提取首句)[：:\n]\s*([\s\S]+)$/);
  if (split) {
    const body = split[2].trim();
    if (split[1] === '统计字数')
      return '共 ' + [...body.replace(/\s/g, '')].length + ' 个非空白字符。';
    if (split[1] === '提取首句') return body.match(/^[^。！？.!?\n]+[。！？.!?]?/)?.[0] || body;
    return body
      .split(/[；;。\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => '• ' + s)
      .join('\n');
  }
  return '当前为本地工具模式。可以输入“整理成清单：”或“统计字数：”，后面粘贴文字。开放式问答需要在服务端连接语言模型。';
}
