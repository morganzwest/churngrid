/**
 * The words of SCIM 2.0 (RFC 7643 and 7644): how a directory says whom it means and what to change, and what it is told
 * when that cannot be done. Nothing here knows the database.
 */
export class ScimFault extends Error {
  override readonly name = 'ScimFault';
  readonly status: 400 | 401 | 403 | 404 | 409;
  /** One of the words in table 9 of RFC 7644. */
  readonly scimType: string | undefined;
  /** Whom it was about, for the audit trail. */
  readonly about: string | undefined;
  constructor(status: ScimFault['status'], message: string, scimType?: string, about?: string) {
    super(message);
    this.status = status;
    this.scimType = scimType;
    this.about = about;
  }
}
const bad = (scimType: string, message: string) => new ScimFault(400, message, scimType);

export const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

export interface Names {
  displayName?: string;
  givenName?: string;
  familyName?: string;
  formatted?: string;
}
/** A person as a directory writes them. What is not here is not kept, and reading it back shows that. */
export interface DirectoryUser {
  userName: string;
  active: boolean;
  externalId?: string;
  names: Names;
}
export interface DirectoryGroup {
  displayName: string;
  externalId?: string;
  members: Set<string>;
}

// ---- Filters

/** Something that has to be equal. Where there are several, all of them have to be. */
export interface Equal {
  attribute: string;
  value: string;
}
const NOT_UNDERSTOOD = 'The filter was not understood.';
const ONLY_EQUAL = 'Only “eq” and “and” can be used in a filter here.';
const TOKEN = /\s*(?:([A-Za-z][\w$:.-]*)|("(?:[^"\\]|\\.)*")|([[\]]))/y;
type Token = { word: string } | { text: string } | { mark: string };

function tokens(filter: string): Token[] {
  const whole = filter.trimEnd();
  if (whole.length > 1000) throw bad('invalidFilter', 'The filter is too long.');
  const found: Token[] = [];
  for (let at = 0; at < whole.length; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const [, word, quoted, mark] = TOKEN.exec(whole) ?? [];
    if (word) found.push({ word });
    else if (mark) found.push({ mark });
    else if (quoted) found.push({ text: unquoted(quoted) });
    else throw bad('invalidFilter', ONLY_EQUAL);
  }
  return found;
}
function unquoted(quoted: string): string {
  try {
    const text: string = JSON.parse(quoted);
    if (isPlain(text)) return text;
  } catch {
    // Said below
  }
  throw bad('invalidFilter', NOT_UNDERSTOOD);
}
/** Without control characters and halves of characters, which no database keeps. */
const isPlain = (text: string) => !/[\p{Cc}\p{Cs}]/u.test(text);
/** In small letters, and without the name of the schema that may stand in front (RFC 7644, 3.10). */
export const attributeName = (name: string) => {
  const small = name.toLowerCase();
  const schema = [USER, GROUP].map((s) => `${s.toLowerCase()}:`).find((s) => small.startsWith(s));
  return schema ? small.slice(schema.length) : small;
};

/** `userName eq "a@b.example"`, several joined by `and`, or `members[value eq "…"]`. */
export function readFilter(filter: string, known: readonly string[]): Equal[] {
  const left = tokens(filter);
  const found: Equal[] = [];
  const word = () => {
    const token = left.shift();
    if (!token || !('word' in token)) throw bad('invalidFilter', NOT_UNDERSTOOD);
    return token.word;
  };
  const next = (mark: string) => {
    const token = left[0];
    if (!token || !('mark' in token) || token.mark !== mark) return false;
    left.shift();
    return true;
  };
  do {
    const outer = attributeName(word());
    const inside = next('[');
    const attribute = inside ? `${outer}.${word().toLowerCase()}` : outer;
    if (word().toLowerCase() !== 'eq') throw bad('invalidFilter', ONLY_EQUAL);
    const value = left.shift();
    if (!value || !('text' in value)) throw bad('invalidFilter', 'The filter has to compare with text in quotes.');
    if (inside && !next(']')) throw bad('invalidFilter', NOT_UNDERSTOOD);
    if (!known.includes(attribute))
      throw bad('invalidFilter', `Nothing can be found by “${attribute.slice(0, 60)}” here.`);
    found.push({ attribute, value: value.text });
    if (!left.length) return found;
  } while (word().toLowerCase() === 'and');
  throw bad('invalidFilter', ONLY_EQUAL);
}

// ---- Reading and changing

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function body(given: unknown, schema: string): Json {
  if (!isObject(given)) throw bad('invalidSyntax', 'The request was not understood.');
  const { schemas } = given;
  if (
    !Array.isArray(schemas) ||
    !schemas.some((s) => typeof s === 'string' && s.toLowerCase() === schema.toLowerCase())
  )
    throw bad('invalidSyntax', `“schemas” has to name ${schema}.`);
  return given;
}
function text(name: string, value: unknown, most: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > most || !isPlain(value))
    throw bad('invalidValue', `“${name}” has to be text of 1 to ${most} characters.`);
  return value.trim();
}
/** Some directories write it as text. */
function truth(name: string, value: unknown): boolean {
  const said = typeof value === 'string' ? value.toLowerCase() : value;
  if (said === true || said === 'true') return true;
  if (said === false || said === 'false') return false;
  throw bad('invalidValue', `“${name}” has to be true or false.`);
}

/** Real attributes of a person that ChurnGrid has no use for. Directories send them without being asked. */
const NOT_KEPT = new Set(
  `nickname profileurl title usertype preferredlanguage locale timezone password emails phonenumbers ims photos addresses
   entitlements roles x509certificates name.middlename name.honorificprefix name.honorificsuffix`.split(/\s+/),
);
const READ_ONLY = new Set(['id', 'meta', 'schemas', 'groups']);
const NAMES = new Map<string, keyof Names>([
  ['displayname', 'displayName'],
  ['name.givenname', 'givenName'],
  ['name.familyname', 'familyName'],
  ['name.formatted', 'formatted'],
]);
const EMPTY: unknown[] = [undefined, null, ''];

/** `asked` is set where a path names the attribute. Anything else that is not known is passed over (RFC 7644, 3.3). */
function notKept(name: string, asked: boolean): void {
  if (!asked) return;
  if (READ_ONLY.has(name)) throw bad('mutability', `“${name}” is given by ChurnGrid and cannot be changed.`);
  // An extension, such as the one with somebody's department, is not kept either
  if (!NOT_KEPT.has(name) && !name.startsWith('urn:'))
    throw bad('invalidPath', `There is no attribute “${name.slice(0, 60)}”.`);
}
function setInUser(user: DirectoryUser, name: string, value: unknown, asked: boolean): void {
  const part = NAMES.get(name);
  if (name === 'username') user.userName = text('userName', value, 254);
  else if (name === 'active') user.active = truth('active', value);
  else if (name === 'externalid') {
    delete user.externalId;
    if (!EMPTY.includes(value)) user.externalId = text('externalId', value, 400);
  } else if (part) {
    delete user.names[part];
    if (!EMPTY.includes(value)) user.names[part] = text(part, value, 400);
  } else if (name === 'name') {
    const parts = value === null ? { givenName: null, familyName: null, formatted: null } : value;
    if (!isObject(parts)) throw bad('invalidValue', '“name” has parts, such as “givenName”.');
    for (const [key, its] of Object.entries(parts)) setInUser(user, `name.${key.toLowerCase()}`, its, asked);
  } else notKept(name, asked);
}
function setInGroup(group: DirectoryGroup, name: string, value: unknown, asked: boolean): void {
  if (name === 'displayname') group.displayName = text('displayName', value, 256);
  else if (name === 'externalid') {
    delete group.externalId;
    if (!EMPTY.includes(value)) group.externalId = text('externalId', value, 400);
  } else if (name === 'members') group.members = new Set(membersIn(value ?? []));
  else notKept(name, asked);
}
function membersIn(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).map((member) => {
    if (!isObject(member)) throw bad('invalidValue', 'A member is written as {"value": "…"}.');
    if (typeof member.type === 'string' && member.type.toLowerCase() === 'group')
      throw bad('invalidValue', 'A group cannot hold another group here. Send the people in it.');
    return text('members.value', member.value, 60);
  });
}

export function readUser(given: unknown): DirectoryUser {
  const user: DirectoryUser = { userName: '', active: true, names: {} };
  for (const [name, value] of Object.entries(body(given, USER))) setInUser(user, attributeName(name), value, false);
  if (!user.userName) throw bad('invalidValue', '“userName” is missing.');
  return user;
}
/** All of it again. Whether they are active stays when it is not said, so that nobody is let in again by accident. */
export function replacedUser(now: DirectoryUser, given: unknown): DirectoryUser {
  const next = readUser(given);
  const said = Object.keys(given as Json).some((name) => attributeName(name) === 'active');
  return said ? next : { ...next, active: now.active };
}
export function readGroup(given: unknown): DirectoryGroup {
  const group: DirectoryGroup = { displayName: '', members: new Set() };
  for (const [name, value] of Object.entries(body(given, GROUP))) setInGroup(group, attributeName(name), value, false);
  if (!group.displayName) throw bad('invalidValue', '“displayName” is missing.');
  return group;
}

interface Change {
  op: 'add' | 'replace' | 'remove';
  name: string;
  value: unknown;
  /** The one member that a filter in the path picks. */
  member?: string;
  /** Whether a path named the attribute. */
  asked: boolean;
}
/** `name.givenName`, `members`, `members[value eq "…"]`, `emails[type eq "work"].value`. */
function readPath(path: unknown): Pick<Change, 'name' | 'member'> {
  if (typeof path !== 'string' || path.length > 400) throw bad('invalidPath', 'The path was not understood.');
  const name = attributeName(path.trim());
  if (!name.includes('[')) return { name };
  // Only who is in a group can be picked by a filter. The other lists are not kept
  const list = name.slice(0, name.indexOf('['));
  if (list !== 'members') return { name: list };
  try {
    const [only, ...more] = readFilter(path, ['members.value']);
    if (only && !more.length) return { name: list, member: only.value };
  } catch {
    // Said below, as a fault in the path
  }
  throw bad('invalidPath', 'A member is picked by “members[value eq "…"]”.');
}
/** What a PATCH asks for, one attribute at a time (RFC 7644, 3.5.2). */
function changes(given: unknown): Change[] {
  const all = Object.entries(body(given, PATCH)).find(([name]) => name.toLowerCase() === 'operations')?.[1];
  if (!Array.isArray(all) || !all.length) throw bad('invalidSyntax', '“Operations” is missing.');
  return all.flatMap((one): Change[] => {
    const op = isObject(one) && typeof one.op === 'string' ? one.op.toLowerCase() : '';
    if (!isObject(one) || (op !== 'add' && op !== 'replace' && op !== 'remove'))
      throw bad('invalidSyntax', 'An operation is “add”, “replace” or “remove”.');
    const { path, value } = one;
    if (path === undefined || path === '') {
      if (op === 'remove') throw bad('noTarget', 'The operation does not say what to remove.');
      if (!isObject(value)) throw bad('invalidSyntax', 'An operation without a path needs the attributes to change.');
      return Object.entries(value).map(([name, its]) => ({ op, name: attributeName(name), value: its, asked: false }));
    }
    if (op !== 'remove' && value === undefined) throw bad('invalidValue', 'The operation has no value.');
    return [{ op, ...readPath(path), value, asked: true }];
  });
}
const mayRemove = (name: string, needed: string[]) => {
  if (needed.includes(name)) throw bad('mutability', `“${name}” can be changed, but not removed.`);
};

/** Every change in turn. A fault in any of them leaves everything as it was, because nothing has been saved. */
export function patchedUser(now: DirectoryUser, given: unknown): DirectoryUser {
  const user = { ...now, names: { ...now.names } };
  for (const { op, name, value, asked } of changes(given)) {
    if (op === 'remove') mayRemove(name, ['username', 'active']);
    setInUser(user, name, op === 'remove' ? null : value, asked);
  }
  return user;
}
export function patchedGroup(now: DirectoryGroup, given: unknown): DirectoryGroup {
  const group = { ...now, members: new Set(now.members) };
  for (const { op, name, value, member, asked } of changes(given)) {
    if (op === 'remove') mayRemove(name, ['displayname']);
    if (member !== undefined) {
      if (op !== 'remove') throw bad('mutability', 'Members can be added and removed, but not changed.');
      group.members.delete(member);
    } else if (name === 'members' && op === 'add') for (const id of membersIn(value)) group.members.add(id);
    // Some directories say whom to remove in the value
    else if (name === 'members' && op === 'remove' && !EMPTY.includes(value))
      for (const id of membersIn(value)) group.members.delete(id);
    else setInGroup(group, name, op === 'remove' ? null : value, asked);
  }
  return group;
}
