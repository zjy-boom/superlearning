// Only structured tool_calls are executable. Some providers occasionally put their
// wire format in message.content instead, especially after the final tool round.
export function hasToolMarkup(text) {
  if (typeof text !== 'string') return false;
  const normalized = text.normalize('NFKC').replace(/&lt;/gi, '<');
  return /<\s*\/?\s*(?:[|│]\s*)+(?:DSML\b|tool[_▁](?:calls?|outputs?)[_▁](?:begin|end|section))|<\s*\/?\s*(?:tool_calls?|function_calls)\s*>/iu.test(
    normalized,
  );
}

export function visibleAssistantText(text) {
  return hasToolMarkup(text) ? '上次回复未能生成完整答案，可以在这段对话中重试。' : text;
}
