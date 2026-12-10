/** Operational limits and fixed names, in one place so they are easy to find and tune. */

export const SESSION_COOKIE = "sid";
export const SESSION_DAYS = 14;

export const MAX_DOCS_PER_USER = 200;
/** Upper bound on chunks per document, to keep one huge file from dominating the index. */
export const MAX_CHUNKS_PER_DOCUMENT = 4000;
export const MAX_PDF_PAGES = 600;
export const MAX_QUESTION_CHARS = 2000;
