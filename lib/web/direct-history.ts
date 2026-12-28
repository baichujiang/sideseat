/** The API returns each page oldest first, and a cursor before the first item.
 * Re-read the expanded window when the realtime revision changes, including
 * previously loaded rows that might have been retracted since the last poll. */
export type MessageWindow<T> = {
  messages: T[];
  hasMore: boolean;
  revision?: string;
};

export async function readMessageWindow<T extends { id: string }>(
  newest: MessageWindow<T>,
  previous: MessageWindow<T> | null,
  readBefore: (id: string) => Promise<MessageWindow<T>>,
): Promise<MessageWindow<T>> {
  if (!previous?.messages.length || !newest.hasMore) return newest;
  if (newest.revision && newest.revision === previous.revision &&
      newest.messages.at(-1)?.id === previous.messages.at(-1)?.id) return previous;

  const oldest = previous.messages[0].id;
  const pages = [newest.messages];
  let page = newest;
  const cursors = new Set<string>();
  while (page.hasMore && !page.messages.some(row => row.id === oldest)) {
    const cursor = page.messages[0]?.id;
    if (!cursor || cursors.has(cursor)) throw new Error("消息列表已变化，请刷新后重试。");
    cursors.add(cursor);
    page = await readBefore(cursor);
    pages.push(page.messages);
  }
  const byID = new Map<string, T>();
  for (const rows of pages.reverse()) {
    for (const row of rows) byID.set(row.id, row);
  }
  const all = [...byID.values()];
  const start = all.findIndex(row => row.id === oldest);
  return {
    messages: start < 0 ? all : all.slice(start),
    hasMore: page.hasMore || start > 0,
    revision: newest.revision,
  };
}
