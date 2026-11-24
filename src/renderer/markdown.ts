import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ linkify: true });

export function renderMarkdown(text: string): string {
  return markdown.render(text);
}
