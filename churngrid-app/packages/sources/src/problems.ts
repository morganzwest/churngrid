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
    text: 'It is for another name, it has expired, or nobody ChurnGrid knows has signed it. If the database has a certificate authority of its own, add its certificate. A certificate that MySQL or SQL Server made for itself does not name its server, so the server needs one that does.',
  },
  'sign-in-refused': {
    field: 'password',
    title: 'The database refused the sign-in',
    text: 'Check the user name and the password. The account may also be locked, expired, only for other addresses, or use a way of signing in that ChurnGrid does not support. After five failures ChurnGrid waits 15 minutes, so that it cannot lock the account.',
  },
  'no-such-database': {
    field: 'database',
    title: 'This sign-in cannot open that database',
    text: 'The server answered, but there is no database with this name, or this sign-in may not use it.',
  },
  'too-many-connections': {
    field: 'host',
    title: 'The database has no room for another connection',
    text: 'Every connection it allows is in use. Try again in a few minutes.',
  },
  busy: {
    field: 'host',
    title: 'The database is busy',
    text: 'It is still starting, has too much to do, or something else holds on to one of its tables. Try again in a few minutes.',
  },
  'not-let-in': {
    field: 'host',
    title: 'The database refuses connections from ChurnGrid',
    text: 'Its server answered, but it does not accept connections from this address, or has blocked it after too many failures. Its administrator has to allow the address of ChurnGrid. In Azure that is under Networking.',
  },
  'sent-elsewhere': {
    field: 'host',
    title: 'The server sends ChurnGrid to another address',
    text: 'ChurnGrid only connects to the server that you enter. In Azure, set the connection policy of the server to Proxy.',
  },
  'nothing-readable': {
    field: 'user',
    title: 'This sign-in cannot read any table',
    text: 'Give it the right to read the tables that ChurnGrid should use, then try again.',
  },
  'broken-off': {
    field: 'host',
    title: 'The connection broke off',
    text: 'The server stopped half way, or it holds another kind of database than the one you chose.',
  },
};
