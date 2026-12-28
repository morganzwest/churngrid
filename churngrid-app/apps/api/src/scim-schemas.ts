import { GROUP, USER } from '@churngrid/auth';

/** What this server says about itself (RFC 7643, 5 to 7). A directory reads it to learn what it may send. */
const SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';
const RESOURCE_TYPE = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';

export const SERVICE_PROVIDER = {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
  patch: { supported: true },
  bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
  filter: { supported: true, maxResults: 200 },
  changePassword: { supported: false },
  sort: { supported: false },
  etag: { supported: false },
  authenticationSchemes: [
    {
      type: 'oauthbearertoken',
      name: 'Bearer token',
      description: 'A directory token from ChurnGrid, under Sign-on and SCIM.',
      primary: true,
    },
  ],
};

interface About {
  type?: 'string' | 'boolean' | 'complex' | 'reference' | 'dateTime';
  many?: true;
  required?: true;
  exact?: true;
  mutability?: 'readOnly' | 'readWrite' | 'immutable';
  returned?: 'always' | 'default';
  uniqueness?: 'none' | 'server';
  canonicalValues?: string[];
  referenceTypes?: string[];
  parts?: object[];
}
const attribute = (name: string, description: string, a: About = {}) => ({
  name,
  type: a.type ?? 'string',
  multiValued: a.many ?? false,
  description,
  required: a.required ?? false,
  caseExact: a.exact ?? false,
  mutability: a.mutability ?? 'readWrite',
  returned: a.returned ?? 'default',
  uniqueness: a.uniqueness ?? 'none',
  ...(a.canonicalValues ? { canonicalValues: a.canonicalValues } : {}),
  ...(a.referenceTypes ? { referenceTypes: a.referenceTypes } : {}),
  ...(a.parts ? { subAttributes: a.parts } : {}),
});
const readOnly = { mutability: 'readOnly' } as const;
const list = { type: 'complex', many: true } as const;
const theirId = attribute('externalId', 'What the directory itself calls it.', { exact: true });

export const SCHEMAS = [
  {
    schemas: [SCHEMA],
    id: USER,
    name: 'User',
    description: 'Somebody in the team.',
    attributes: [
      attribute('userName', 'The email address that they sign in with, in a domain that the organisation has proved.', {
        required: true,
        uniqueness: 'server',
      }),
      theirId,
      attribute('displayName', 'The name that others see.'),
      attribute('name', 'The parts of the name. Used where there is no displayName.', {
        type: 'complex',
        parts: [
          attribute('formatted', 'The whole name.'),
          attribute('givenName', 'The first name.'),
          attribute('familyName', 'The last name.'),
        ],
      }),
      attribute('active', 'False suspends them, and ends their access at once.', { type: 'boolean' }),
      attribute('emails', 'The same address as userName.', {
        ...list,
        ...readOnly,
        parts: [
          attribute('value', 'The address.', readOnly),
          attribute('type', 'Always work.', { ...readOnly, canonicalValues: ['work'] }),
          attribute('primary', 'Always true.', { type: 'boolean', ...readOnly }),
        ],
      }),
      attribute('groups', 'The groups that they are in. Change the group instead.', {
        ...list,
        ...readOnly,
        parts: [
          attribute('value', 'The ID of the group.', { ...readOnly, exact: true }),
          attribute('$ref', 'The address of the group.', { type: 'reference', referenceTypes: ['Group'], ...readOnly }),
          attribute('display', 'The name of the group.', readOnly),
          attribute('type', 'Always direct.', { ...readOnly, canonicalValues: ['direct'] }),
        ],
      }),
    ],
  },
  {
    schemas: [SCHEMA],
    id: GROUP,
    name: 'Group',
    description: 'A group of the directory. In ChurnGrid it can be given a role.',
    attributes: [
      attribute('displayName', 'The name of the group.', { required: true, uniqueness: 'server' }),
      theirId,
      attribute('members', 'The people in it. A group in a group is refused.', {
        ...list,
        parts: [
          attribute('value', 'The ID of the person.', { mutability: 'immutable', exact: true, required: true }),
          attribute('$ref', 'The address of the person.', { type: 'reference', referenceTypes: ['User'], ...readOnly }),
          attribute('display', 'The name of the person.', readOnly),
          attribute('type', 'Always User.', { mutability: 'immutable', canonicalValues: ['User'] }),
        ],
      }),
    ],
  },
];

export const RESOURCE_TYPES = [
  { id: 'User', name: 'User', description: 'Somebody in the team.', endpoint: '/Users', schema: USER },
  { id: 'Group', name: 'Group', description: 'A group of the directory.', endpoint: '/Groups', schema: GROUP },
].map((type) => ({ schemas: [RESOURCE_TYPE], ...type }));
