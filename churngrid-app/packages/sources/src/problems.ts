import type { ConnectProblem, Refusal } from '@churngrid/contract';

/** Each way a connection can fail, in words for a person, and the part of the form it is about (FR-33). */
export const CONNECT: Record<ConnectProblem, Refusal & { field: string }> = {
  'name-not-found': {
    field: 'host',
    title: 'No server has this name',
    text: 'Check the host name for typing mistakes.',
  },
  'address-refused': {
    field: 'host',
    title: 'This address is not allowed',
    text: 'It leads into a private network. ChurnGrid refuses that, to protect the servers it runs on.',
  },
  'no-answer': {
    field: 'host',
    title: 'The database did not answer',
    text: 'Check the host and the port, and that its firewall lets ChurnGrid in.',
  },
  'not-encrypted': {
    field: 'host',
    title: 'The connection is not encrypted',
    text: 'ChurnGrid only connects over TLS. Turn it on in the database, then try again.',
  },
  'certificate-refused': {
    field: 'authority',
    title: 'The certificate of the database is not trusted',
    text: 'It is for another name, it has expired, or nobody ChurnGrid knows has signed it. If the database has a certificate authority of its own, add its certificate.',
  },
  'sign-in-refused': {
    field: 'password',
    title: 'The database refused the sign-in',
    text: 'Check the user name and the password. After five failures ChurnGrid waits 15 minutes, so that it cannot lock the account.',
  },
  'no-such-database': {
    field: 'database',
    title: 'There is no database with this name',
    text: 'The server answered and the sign-in may be right. Check the name of the database.',
  },
  'too-many-connections': {
    field: 'host',
    title: 'The database has no room for another connection',
    text: 'Every connection it allows is in use. Try again in a few minutes.',
  },
  'nothing-readable': {
    field: 'user',
    title: 'This sign-in cannot read any table',
    text: 'Give it the right to read the tables that ChurnGrid should use, then try again.',
  },
  'broken-off': {
    field: 'host',
    title: 'The connection broke off',
    text: 'The server stopped half way, or it is not a PostgreSQL database.',
  },
};
