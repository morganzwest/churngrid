import type { ColumnType } from '@churngrid/contract';
import type { App, Line, Read, Tokens } from './call.ts';

/** One sales invoice, the same whichever system it comes from (FR-140). Days are written as 2026-03-14. */
export interface Invoice {
  invoice_id: string;
  invoice_number: string | null;
  /** The customer's name, as the accounting system knows it. */
  contact: string | null;
  /** A number the firm gave this customer. Often there is none. */
  contact_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  /** When the last of it was paid. */
  paid_date: string | null;
  /** With tax, in the currency of the invoice. */
  amount: number;
  currency: string | null;
  status: 'Paid' | 'Unpaid';
}
/** What each column holds. Nobody has to guess it from the rows, which may all be unpaid or have no number. */
export const COLUMNS: Record<keyof Invoice, ColumnType> = {
  invoice_id: 'id',
  invoice_number: 'id',
  contact: 'text',
  contact_number: 'id',
  invoice_date: 'date',
  due_date: 'date',
  paid_date: 'date',
  amount: 'number',
  currency: 'category',
  status: 'category',
};
/** The day of `2026-03-14` or `2026-03-14T00:00:00`. */
export const day = (given: string | null | undefined) => /^\d{4}-\d\d-\d\d/.exec(given ?? '')?.[0] ?? null;
export interface Company {
  id: string;
  name: string;
  /** Whose approval it is, at a service that can only end all approvals of one person. */
  account?: string;
}
/** Some invoices, and how many there are in all. */
export interface Page {
  rows: Invoice[];
  of: number;
}

/** More than this is not read. It is half the calls that the smallest plan of Xero allows in a day. */
export const MOST_INVOICES = 500_000;

/**
 * A service where somebody approves ChurnGrid instead of giving it a password. Nothing here can change what is in it.
 * The company is the one that was approved, or the sheet.
 */
export interface Service {
  /** Where it is read, for the record of where a source leads. */
  host: string;
  /** The page on which somebody approves the app. */
  approval(app: App, back: string, state: string): string;
  exchange(line: Line, app: App, code: string, back: string): Promise<Tokens>;
  /** The old refresh token may be of no more use after this. */
  renew(line: Line, app: App, refresh: string): Promise<Tokens>;
  /** Which company was approved. None when it cannot be told, because there are several. `named` is what came back with the code. */
  company(read: Read, tokens: Tokens, named?: string): Promise<Company | null>;
  /** Whether the company can still be read. */
  still(read: Read, company: string): Promise<boolean>;
  /** Takes the approval back over there. */
  end(line: Line, app: App, tokens: Tokens, read: Read, company: string): Promise<void>;
}
/** One accounting system. */
export interface Books extends Service {
  /** Every invoice that was approved, a page at a time. With `newest` one page of the latest. */
  invoices(read: Read, company: string, newest?: boolean): AsyncGenerator<Page>;
}
