/** The kinds of record that a question can be asked about, by the names HubSpot has for them (13.4 in the plan). */
export const HUBSPOT_RECORDS = {
  companies: { one: 'Company', many: 'Companies', type: '0-2' },
  deals: { one: 'Deal', many: 'Deals', type: '0-3' },
  contacts: { one: 'Contact', many: 'Contacts', type: '0-1' },
  tickets: { one: 'Ticket', many: 'Tickets', type: '0-5' },
} as const;
export type HubSpotRecord = keyof typeof HUBSPOT_RECORDS;
export const HUBSPOT_KINDS = Object.keys(HUBSPOT_RECORDS) as [HubSpotRecord, ...HubSpotRecord[]];

/** Every permission the app asks for, and what for. `hubspot-app/` has to ask for the same, or HubSpot refuses. */
export const HUBSPOT_SCOPES: Record<string, string> = {
  oauth: 'Connect and disconnect',
  ...Object.fromEntries(
    HUBSPOT_KINDS.flatMap((kind) => [
      [`crm.objects.${kind}.read`, `Read ${kind}`],
      [`crm.objects.${kind}.write`, `Save its own properties on ${kind}`],
    ]),
  ),
  // HubSpot lists none for tickets
  'crm.schemas.companies.write': 'Create its own properties for companies',
  'crm.schemas.deals.write': 'Create its own properties for deals',
  'crm.schemas.contacts.write': 'Create its own properties for contacts',
  automation: 'Finish a workflow action that had to wait',
};

/**
 * What the workflow action answers, and what is saved on a record if somebody wants that (FR-134). The value of an option
 * is its label in small letters.
 */
export const HUBSPOT_ANSWERS = {
  churngrid_chance: { type: 'number', label: 'Chance, from 0 to 100' },
  churngrid_risk: { type: 'enumeration', label: 'Risk', options: ['High', 'Medium', 'Low'] },
  churngrid_main_reason: { type: 'string', label: 'Main reason' },
  churngrid_value_at_risk: { type: 'number', label: 'Value at risk, in pounds' },
  churngrid_model_version: { type: 'number', label: 'Version' },
  churngrid_model_tested: { type: 'enumeration', label: 'Version is tested', options: ['Yes', 'No'] },
  churngrid_score_id: { type: 'string', label: 'Score ID' },
} as const;
/** One score, as a workflow in HubSpot gets it. */
export interface HubSpotScore {
  /** Finds it again here. */
  id: string;
  chance: number;
  band: 'high' | 'medium' | 'low';
  /** The fact that raised the chance most, if any did. */
  reason: string | null;
  value: number | null;
  version: number;
  /** False when nobody could test that version (FR-183). */
  tested?: boolean;
}
