export type Block = {
  type: "heading" | "paragraph" | "table";
  text: string;
  page: number;
};

export type ParsedDocument = {
  /** Number of real pages (PDF) or null for formats without pages. */
  pageCount: number | null;
  blocks: Block[];
};

export class ParseError extends Error {}
