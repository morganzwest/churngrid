import type { BooksKind } from '@churngrid/contract';
import { quickbooks } from './quickbooks.ts';
import { sage } from './sage.ts';
import type { Books } from './service.ts';
import { xero } from './xero.ts';

export { type App, BooksError, type BooksProblem, Line, type Tokens } from './call.ts';
export { COLUMNS, type Invoice } from './service.ts';

export const BOOKS_AT: Record<BooksKind, Books> = { xero, quickbooks, sage };
