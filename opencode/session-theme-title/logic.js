export function shouldCheckTitle(completedTurns) {
  return Number.isInteger(completedTurns) && completedTurns > 0 && completedTurns % 3 === 0;
}

export function recentUserMessages(messages, limit = 8, maxLength = 1200) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message) => message?.type === "user" && typeof message.text === "string")
    .slice(-limit)
    .map((message) => {
      const text = message.text.trim();
      return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
    })
    .filter(Boolean);
}

export function parseTitleResponse(response, currentTitle) {
  if (typeof response !== "string") return null;

  let title = response.trim();
  if (/[\r\n]/.test(title)) return null;
  if ((title.startsWith('"') && title.endsWith('"')) ||
      (title.startsWith("'") && title.endsWith("'")) ||
      (title.startsWith("`") && title.endsWith("`"))) {
    title = title.slice(1, -1).trim();
  }
  if (/^(?:KEEP|UNCHANGED|NO CHANGE)$/i.test(title)) return null;
  title = title.replace(/\s+/g, " ");
  if (!title || title.toLowerCase() === String(currentTitle ?? "").trim().toLowerCase()) return null;
  return title.slice(0, 64).trim();
}
