import { describe, expect, it } from 'vitest';
import {
  type DirectoryGroup,
  type DirectoryUser,
  GROUP,
  PATCH,
  patchedGroup,
  patchedUser,
  readFilter,
  readGroup,
  readUser,
  replacedUser,
  ScimFault,
  USER,
} from '../src/scim.ts';

const fault = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof ScimFault) return `${error.status} ${error.scimType}`;
    throw error;
  }
  return 'none';
};
const KNOWN = ['id', 'username', 'externalid', 'members', 'members.value'];
const patch = (...Operations: object[]) => ({ schemas: [PATCH], Operations });
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

describe('a filter', () => {
  it.each<[string, [string, string][]]>([
    ['userName eq "robin@harbour.example"', [['username', 'robin@harbour.example']]],
    ['USERNAME EQ "robin@harbour.example"', [['username', 'robin@harbour.example']]],
    [`${USER}:userName eq "r"`, [['username', 'r']]],
    [
      'id eq "a" and externalId eq "b"',
      [
        ['id', 'a'],
        ['externalid', 'b'],
      ],
    ],
    ['externalId eq "say \\"hi\\" \\u00e9"', [['externalid', 'say "hi" é']]],
    ['members[value eq "usr_1"]', [['members.value', 'usr_1']]],
    ['  externalId   eq   "a and b"  ', [['externalid', 'a and b']]],
  ])('reads %s', (text, expected) => {
    expect(readFilter(text, KNOWN).map((e) => [e.attribute, e.value])).toEqual(expected);
  });
  it.each([
    '',
    'userName',
    'userName eq',
    'userName eq robin',
    'userName eq true',
    'userName eq 7',
    'userName co "r"',
    'userName pr',
    'not (userName eq "r")',
    'userName eq "a" or userName eq "b"',
    'userName eq "a" userName eq "b"',
    'userName eq "a" and',
    'title eq "x"',
    'members[value eq "x"',
    'members[value eq "x"] extra',
    'userName eq "a\\q"',
    'userName eq "never closed',
    'userName eq "a"; drop table users',
    '"a" eq userName',
    `userName eq "${'a'.repeat(1000)}"`,
  ])('refuses %s', (text) => {
    expect(fault(() => readFilter(text, KNOWN))).toBe('400 invalidFilter');
  });
});

describe('a person', () => {
  const now: DirectoryUser = {
    userName: 'robin@harbour.example',
    active: true,
    externalId: 'e1',
    names: { displayName: 'Robin Hale', givenName: 'Robin', familyName: 'Hale' },
  };
  it('is read from what a directory sends, without the parts that are not kept', () => {
    const user = readUser({
      schemas: [USER, ENTERPRISE],
      USERNAME: 'robin@harbour.example',
      externalId: 'e1',
      name: { givenName: 'Robin', familyName: 'Hale', honorificPrefix: 'Dr' },
      emails: [{ value: 'other@harbour.example', primary: true }],
      password: 'made up',
      id: 'mine',
      [ENTERPRISE]: { department: 'Service' },
    });
    expect(user).toEqual({
      userName: 'robin@harbour.example',
      active: true,
      externalId: 'e1',
      names: { givenName: 'Robin', familyName: 'Hale' },
    });
  });
  it.each<[string, unknown, string]>([
    ['nothing', undefined, 'invalidSyntax'],
    ['a list', [], 'invalidSyntax'],
    ['no schema', { userName: 'a' }, 'invalidSyntax'],
    ['another schema', { schemas: [GROUP], userName: 'a' }, 'invalidSyntax'],
    ['no user name', { schemas: [USER] }, 'invalidValue'],
    ['a user name that is a number', { schemas: [USER], userName: 7 }, 'invalidValue'],
    ['a hidden character', { schemas: [USER], userName: 'a\u0000b' }, 'invalidValue'],
    ['active as a number', { schemas: [USER], userName: 'a', active: 1 }, 'invalidValue'],
    ['a name in one piece', { schemas: [USER], userName: 'a', name: 'Robin' }, 'invalidValue'],
  ])('is refused with %s', (_, given, type) => {
    expect(fault(() => readUser(given))).toBe(`400 ${type}`);
  });
  it('that is replaced loses what is not said, but is not let in again by accident', () => {
    const away = { ...now, active: false };
    const next = replacedUser(away, { schemas: [USER], userName: 'robin@harbour.example' });
    expect(next).toEqual({ userName: 'robin@harbour.example', active: false, names: {} });
    expect(replacedUser(away, { schemas: [USER], userName: 'r', active: true }).active).toBe(true);
  });
  it.each<[string, object, Partial<DirectoryUser>]>([
    ['is suspended', { op: 'replace', path: 'active', value: false }, { active: false }],
    ['is suspended as Entra may write it', { op: 'Replace', path: 'active', value: 'False' }, { active: false }],
    ['is suspended as Okta writes it', { op: 'replace', value: { active: false } }, { active: false }],
    [
      'gets one part of a name',
      { op: 'Add', path: 'name.givenName', value: 'Rob' },
      { names: { ...now.names, givenName: 'Rob' } },
    ],
    [
      'gets the parts of a name that are given, and keeps the others',
      { op: 'replace', path: 'name', value: { familyName: 'Hales' } },
      { names: { ...now.names, familyName: 'Hales' } },
    ],
    [
      'is changed by a path that stands as a name in the value',
      { op: 'add', value: { 'name.familyName': 'Hales', id: 'usr_x' } },
      { names: { ...now.names, familyName: 'Hales' } },
    ],
    ['loses a name', { op: 'remove', path: 'displayName' }, { names: { givenName: 'Robin', familyName: 'Hale' } }],
    ['stays the same for what is not kept', { op: 'replace', path: 'emails[type eq "work"].value', value: 'x' }, {}],
    ['stays the same for an extension', { op: 'add', path: `${ENTERPRISE}:department`, value: 'x' }, {}],
  ])('%s', (_, operation, expected) => {
    expect(patchedUser(now, patch(operation))).toEqual({ ...now, ...expected });
    expect(now.names.givenName).toBe('Robin');
  });
  it.each<[string, unknown, string]>([
    ['no operations', patch(), 'invalidSyntax'],
    ['no schema', { Operations: [{ op: 'replace', path: 'active', value: false }] }, 'invalidSyntax'],
    ['another word', patch({ op: 'move', path: 'active' }), 'invalidSyntax'],
    ['no value', patch({ op: 'replace', path: 'active' }), 'invalidValue'],
    ['a value of the wrong kind', patch({ op: 'replace', path: 'active', value: 'perhaps' }), 'invalidValue'],
    ['nothing to remove', patch({ op: 'remove' }), 'noTarget'],
    ['an attribute nobody knows', patch({ op: 'add', path: 'shoeSize', value: '7' }), 'invalidPath'],
    ['a prototype', patch({ op: 'add', path: '__proto__', value: { active: false } }), 'invalidPath'],
    ['its ID', patch({ op: 'replace', path: 'id', value: 'usr_2' }), 'mutability'],
    ['its groups', patch({ op: 'add', path: 'groups', value: [{ value: 'g' }] }), 'mutability'],
    ['its user name removed', patch({ op: 'remove', path: 'userName' }), 'mutability'],
  ])('is not changed with %s', (_, given, type) => {
    expect(fault(() => patchedUser(now, given))).toBe(`400 ${type}`);
  });
});

describe('a group', () => {
  const now: DirectoryGroup = { displayName: 'Data team', externalId: 'g1', members: new Set(['usr_1', 'usr_2']) };
  const members = (...operations: object[]) => [...patchedGroup(now, patch(...operations)).members];
  it('is read, and holds each person once', () => {
    const [member, again] = [{ value: 'usr_1' }, { value: 'usr_1', display: 'x' }];
    const group = readGroup({ schemas: [GROUP], displayName: 'Data team', members: [member, again] });
    expect(group).toEqual({ displayName: 'Data team', members: new Set(['usr_1']) });
    expect(fault(() => readGroup({ schemas: [GROUP] }))).toBe('400 invalidValue');
  });
  it('gains and loses members in every way that directories write it', () => {
    expect(members({ op: 'add', path: 'members', value: [{ value: 'usr_3' }] })).toEqual(['usr_1', 'usr_2', 'usr_3']);
    expect(members({ op: 'Add', value: { members: [{ value: 'usr_2' }] } })).toEqual(['usr_1', 'usr_2']);
    expect(members({ op: 'remove', path: 'members[value eq "usr_1"]' })).toEqual(['usr_2']);
    expect(members({ op: 'Remove', path: 'members', value: [{ value: 'usr_2' }] })).toEqual(['usr_1']);
    expect(members({ op: 'replace', path: 'members', value: [{ value: 'usr_9' }] })).toEqual(['usr_9']);
    expect(members({ op: 'remove', path: 'members' })).toEqual([]);
    // An empty list to remove is nobody, and not everybody
    expect(members({ op: 'remove', path: 'members', value: [] })).toEqual(['usr_1', 'usr_2']);
    expect(members({ op: 'remove', path: 'members[value eq "usr_9"]' })).toEqual(['usr_1', 'usr_2']);
    expect(now.members.size).toBe(2);
  });
  it('is renamed with its ID beside it, as Okta sends it', () => {
    const next = patchedGroup(now, patch({ op: 'replace', value: { id: 'scg_1', displayName: 'Data' } }));
    expect(next).toEqual({ ...now, displayName: 'Data' });
    expect(patchedGroup(now, patch({ op: 'remove', path: 'externalId' })).externalId).toBeUndefined();
  });
  it.each<[string, object, string]>([
    ['another group in it', { op: 'add', path: 'members', value: [{ value: 'g', type: 'Group' }] }, 'invalidValue'],
    ['a member without an ID', { op: 'add', path: 'members', value: [{ display: 'Robin' }] }, 'invalidValue'],
    ['a member picked by name', { op: 'remove', path: 'members[display eq "Robin"]' }, 'invalidPath'],
    ['a member changed', { op: 'replace', path: 'members[value eq "usr_1"]', value: {} }, 'mutability'],
    ['its name removed', { op: 'remove', path: 'displayName' }, 'mutability'],
    ['its ID', { op: 'replace', path: 'id', value: 'x' }, 'mutability'],
  ])('is not changed with %s', (_, operation, type) => {
    expect(fault(() => patchedGroup(now, patch(operation)))).toBe(`400 ${type}`);
  });
});
