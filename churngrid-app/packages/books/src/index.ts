import type { ApprovedKind, BooksKind } from '@churngrid/contract';
import { sheets } from './google.ts';
import { quickbooks } from './quickbooks.ts';
import { sage } from './sage.ts';
import type { Books, Service } from './service.ts';
import { xero } from './xero.ts';

export { type App, BooksError, type BooksProblem, Line, type Tokens } from './call.ts';
export { COLUMNS, type Invoice } from './service.ts';
export { sheets };

export const BOOKS_AT: Record<BooksKind, Books> = { xero, quickbooks, sage };
export const APPROVED_AT: Record<ApprovedKind, Service> = { ...BOOKS_AT, sheets };
