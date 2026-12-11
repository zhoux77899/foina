export function isCompletionReview(messages) {
  const header = messages[0];
  return (header?.role === 'system' || header?.role === 'developer')
    && typeof header.content === 'string'
    && header.content.startsWith('Review whether this Foina Run is ready to end.');
}

export function originalRequest(content) {
  const contextHeader = 'Foina Run context (JSON):\n';
  const requestHeader = '\n\nUser request:\n';
  if (!content.startsWith(contextHeader)) return content;
  const start = content.indexOf(requestHeader, contextHeader.length);
  return start === -1 ? content : content.slice(start + requestHeader.length);
}
