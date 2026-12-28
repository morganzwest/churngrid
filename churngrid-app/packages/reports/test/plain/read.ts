import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

interface Node {
  role?: string;
  alt?: string;
  id?: string;
  children?: Node[];
}
/** What a reader finds in a PDF: its text, and the structure that a program reads aloud. */
export async function readPdf(file: Uint8Array) {
  const doc = await getDocument({ data: Uint8Array.from(file), verbosity: 0 }).promise;
  const { info, metadata } = await doc.getMetadata();
  const words: string[] = [];
  const roles: string[] = [];
  const alts: string[] = [];
  /** Text that belongs to no part of the structure and is not marked as decoration. */
  const loose: string[] = [];
  const walk = (node: Node) => {
    if (node.role) roles.push(node.role);
    if (node.alt) alts.push(node.alt);
    for (const child of node.children ?? []) walk(child);
  };
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { items } = await page.getTextContent({ includeMarkedContent: true });
    let open = 0;
    for (const item of items)
      if ('str' in item) {
        words.push(item.str + (item.hasEOL ? '\n' : ''));
        if (open === 0 && item.str.trim()) loose.push(item.str);
      } else open += item.type === 'endMarkedContent' ? -1 : 1;
    walk((await page.getStructTree()) as Node);
  }
  const { Title: title, Language: language } = info as { Title?: string; Language?: string };
  return { ...{ title, language, roles, alts, loose }, pages: doc.numPages, text: words.join(' '), xmp: metadata };
}
