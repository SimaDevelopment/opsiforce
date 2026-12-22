export interface WebSearchResult {
  url: string;
  title?: string;
  content?: string;
  time: { published?: number };
}

const RESULT_SEPARATOR = /\n\n---\n\n/;

export function parseWebSearchResults(text: string): WebSearchResult[] {
  return text.split(RESULT_SEPARATOR).flatMap((block) => {
    const url = block.match(/^URL:\s*(.+)$/m)?.[1]?.trim();
    if (!url) return [];
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
    const publishedText = block.match(/^Published:\s*(.+)$/m)?.[1]?.trim();
    const published = publishedText && publishedText !== 'N/A' ? Date.parse(publishedText) : undefined;
    const content = block.match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/m)?.[1]?.trim();
    return [
      {
        url,
        ...(title && title !== 'N/A' ? { title } : {}),
        ...(content ? { content } : {}),
        time: published !== undefined && Number.isFinite(published) ? { published } : {},
      },
    ];
  });
}
