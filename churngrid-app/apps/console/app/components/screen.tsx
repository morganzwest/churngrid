'use client';
import {
  addDays,
  Badge,
  Bars,
  Button,
  Card,
  Checkbox,
  Choice,
  Code,
  CodeBoxes,
  ColumnChart,
  CopyText,
  DateField,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Figures,
  FileDrop,
  Filters,
  Flow,
  Head,
  KeyValues,
  LaneChart,
  LineChart,
  Menu,
  Message,
  Pager,
  Pairs,
  Pick,
  Progress,
  Ramp,
  Reasons,
  SearchBox,
  Segmented,
  Shell,
  Slider,
  type Square,
  Squares,
  Strip,
  Suggest,
  Switcher,
  Table,
  Tabs,
  TextArea,
  TextField,
  Toggle,
  today,
  useToast,
} from '@churngrid/ui';
import {
  Bell,
  CircleAlert,
  CircleCheck,
  Copy,
  Database,
  Download,
  Ellipsis,
  FileUp,
  Layers,
  Pencil,
  Plus,
  Save,
  Trash,
  TriangleAlert,
  X,
} from '@churngrid/ui/icons';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

// Made-up people and companies only
const PEOPLE = [
  'Marta Ellis',
  'Tom Ashdown',
  'Priya Nair',
  'Owen Carter',
  'Lena Fischer',
  'Sam Doyle',
  'Zoë Hart',
  'Ravi Menon',
];
const NAMES = [
  'Fernhill Water',
  'Harbour IT Support',
  'Tidewell Payroll',
  'Brightmoor Dental',
  'Calder Cleaning',
  'Larkspur Studios',
  'Oakmere Fitness',
];
const CLIENTS = Array.from({ length: 137 }, (_, i) => ({
  id: `C-${1001 + i}`,
  name: `${NAMES[i % NAMES.length]}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ''}`,
  chance: ((i * 37) % 97) / 100,
  value: 240 + ((i * 131) % 1900),
}));
const pounds = (value: number) => `£${Math.round(value).toLocaleString('en-GB')}`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const SQUARES: Square[] = Array.from({ length: 180 }, (_, i) => ({
  id: `C-${1001 + i}`,
  name: `${NAMES[i % NAMES.length]} ${i + 1}`,
  heat: i < 6 ? 4 : i < 20 ? 3 : i < 48 ? 2 : i < 90 ? 1 : 0,
  lines: [`£${(9100 - i * 37).toLocaleString('en-GB')} at risk`],
}));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
const REQUEST = `curl https://api.churngrid.example/v1/goals/leaving/scores \\
  -H "Authorization: Bearer $CHURNGRID_API_KEY" \\
  -d '{"record_id": "C-1001"}'  # one client`;

function Row(props: { name: string; children: ReactNode }) {
  return (
    <div className="kit">
      <h3>{props.name}</h3>
      <div className="row">{props.children}</div>
    </div>
  );
}

/** Every control in every state. A control that is not here does not exist yet (section 4.4 of the plan). */
export function Screen() {
  const say = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [band, setBand] = useState(40);
  const [report, setReport] = useState(false);
  const example = () => say('This button is only an example');
  return (
    <Shell
      link={Link}
      current="/components"
      groups={[{ title: 'Design', places: [{ title: 'Components', href: '/components', icon: Layers, count: 2 }] }]}
      switchers={
        <Switcher
          name="UK clients"
          note="Harbour IT Support"
          what="workspace"
          items={[
            { heading: 'Harbour IT Support' },
            { label: 'UK clients', onSelect: example },
            { label: 'Ireland', onSelect: example },
          ]}
        />
      }
    >
      <Head title="Components" actions={<Button onClick={() => setOpen(true)}>Open in a dialog</Button>}>
        Every control ChurnGrid uses, in every state. Every screen is built from this set.
      </Head>

      <Card
        title="Buttons"
        about="One primary button per screen or dialog. Red is only for something that removes or cannot be undone."
      >
        <div className="stack">
          <Row name="Kinds">
            <Button kind="primary" onClick={example}>
              Save changes
            </Button>
            <Button onClick={example}>Cancel</Button>
            <Button kind="plain" onClick={example}>
              Learn more
            </Button>
            <Button kind="danger" onClick={example}>
              Remove
            </Button>
          </Row>
          <Row name="With an icon">
            <Button icon={Plus} onClick={example}>
              Add a source
            </Button>
            <Button icon={Download} kind="primary" onClick={example}>
              Download
            </Button>
            <Button icon={Pencil} label="Rename" onClick={example} />
            <Button icon={X} kind="plain" label="Dismiss" onClick={example} />
          </Row>
          <Row name="Small, for tables">
            <Button small kind="primary" onClick={example}>
              Approve
            </Button>
            <Button small onClick={example}>
              Edit
            </Button>
            <Button small kind="plain" onClick={example}>
              Skip
            </Button>
            <Button small icon={Copy} label="Copy" onClick={example} />
          </Row>
          <Row name="Not available">
            <Button kind="primary" disabled>
              Save changes
            </Button>
            <Button disabled>Cancel</Button>
            <Button kind="danger" why="Your role (Viewer) cannot do this">
              Remove
            </Button>
          </Row>
          <Row name="Working">
            <Button
              kind="primary"
              icon={Save}
              busy={busy}
              onClick={() => {
                setBusy(true);
                setTimeout(() => {
                  setBusy(false);
                  say('Saved');
                }, 1600);
              }}
            >
              {busy ? 'Saving' : 'Try saving'}
            </Button>
          </Row>
          <Row name="Menu">
            <Menu
              button={{ icon: Ellipsis, children: 'Actions' }}
              items={[
                { heading: 'Actions' },
                { label: 'Rename', icon: Pencil, onSelect: example },
                { label: 'Copy', icon: Copy, onSelect: example },
                'line',
                { label: 'Remove', icon: Trash, onSelect: example },
              ]}
            />
            <Menu
              button={{ icon: Bell, label: 'Notifications, 1 unread', dot: true }}
              items={[
                { heading: 'Notifications' },
                {
                  label: 'Not read yet',
                  note: 'With a note. 5 minutes ago',
                  icon: Pencil,
                  fresh: true,
                  onSelect: example,
                },
                { label: 'Read', note: 'With a note. Yesterday', icon: Copy, onSelect: example },
                { text: '3 more are not shown.' },
              ]}
            />
          </Row>
        </div>
      </Card>

      <Card
        title="Dropdowns"
        about="Up to five options open as a plain list. More than five get a search box. Arrow keys, Home, End, Enter and Escape all work."
      >
        <div className="fields">
          <Field label="Plan" hint="Four options, so no search.">
            <Dropdown options={['Starter', 'Standard', 'Premium', 'Enterprise']} defaultValue="Standard" />
          </Field>
          <Field label="Account manager" hint="Eight options, so it can be searched. Accents are ignored.">
            <Dropdown options={PEOPLE} />
          </Field>
          <Field label="Nothing chosen">
            <Dropdown options={['North', 'South', 'Midlands']} placeholder="Choose a region" />
          </Field>
          <Field label="With an error" error="Choose a table.">
            <Dropdown options={['Invoices', 'Tickets']} placeholder="Choose a table" />
          </Field>
          <Field label="Not available">
            <Dropdown options={['Daily', 'Weekly']} disabled />
          </Field>
          <Field label="Type or pick" hint="Suggests as you type and accepts anything.">
            <Suggest
              options={CLIENTS.map((c) => ({ value: c.name, label: c.name, note: c.id }))}
              placeholder="Start typing"
            />
          </Field>
        </div>
      </Card>

      <Card title="Text, search and dates" about="The label is always visible. An error says what to do next.">
        <div className="fields">
          <Field label="Text">
            <TextField placeholder="Fernhill Water" />
          </Field>
          <Field label="Domain with an error" error="Enter a full domain, such as fernhill.example.">
            <TextField defaultValue="fernhill" />
          </Field>
          <div className="f">
            <span className="lab">Six-digit code</span>
            <CodeBoxes name="example-code" />
          </div>
          <div className="f">
            <span className="lab">Six-digit code with an error</span>
            <CodeBoxes
              name="example-wrong"
              label="Six-digit code with an error"
              error="That code is not right. Use the newest one."
            />
          </div>
          <Field label="Text, not available">
            <TextField defaultValue="Set by your administrator" disabled />
          </Field>
          <Field label="Date" hint="Type it or pick it.">
            <DateField defaultValue={today()} />
          </Field>
          <Field label="Search">
            <SearchBox />
          </Field>
          <Field label="Note">
            <TextArea placeholder="What was agreed?" />
          </Field>
        </div>
      </Card>

      <Card
        title="Toggles, checkboxes, choices and sliders"
        about="A toggle takes effect at once. A checkbox waits for the form to be saved."
      >
        <div className="stack">
          <Row name="Toggle">
            <Toggle defaultChecked>Weekly digest</Toggle>
            <Toggle disabled>Not available, off</Toggle>
            <Toggle disabled defaultChecked>
              Not available, on
            </Toggle>
            <Toggle checked={report} why="Your role (Viewer) cannot do this" onChange={setReport}>
              Monthly report, {report ? 'on' : 'off'}
            </Toggle>
          </Row>
          <Row name="Checkbox">
            <Checkbox defaultChecked>Invoices</Checkbox>
            <Checkbox>Tickets</Checkbox>
            <Checkbox defaultChecked disabled>
              Clients, always needed
            </Checkbox>
          </Row>
          <Row name="One of a few">
            <Choice
              label="Whose clients"
              defaultValue="all"
              options={[
                { value: 'all', label: 'Every client' },
                { value: 'mine', label: 'Only mine' },
                { value: 'none', label: 'Not available', disabled: true },
              ]}
            />
          </Row>
          <Row name="Switch view">
            <Segmented
              label="View"
              options={[
                { value: 'chart', label: 'Chart' },
                { value: 'table', label: 'Table' },
              ]}
            />
          </Row>
          <div style={{ maxWidth: 420 }}>
            <Field label="High risk starts at" aside={`${band}%`}>
              <Slider min={1} max={95} value={band} onChange={setBand} says={(v) => `${v}%`} />
            </Field>
          </div>
        </div>
      </Card>

      <Card title="Badges and messages" about="Colour always comes with words or an icon.">
        <div className="stack">
          <div className="row">
            <Badge tone="ok" icon={CircleCheck}>
              Live
            </Badge>
            <Badge tone="warn" icon={TriangleAlert}>
              Needs a check
            </Badge>
            <Badge tone="bad" icon={CircleAlert}>
              Failed
            </Badge>
            <Badge>Draft</Badge>
          </div>
          <Message tone="info" title="Scores refresh every morning.">
            The next run is at 06:00.
          </Message>
          <Message tone="warn" title="Two columns changed.">
            Check the data map before the next run.
          </Message>
          <Message tone="bad" title="The sign-in was refused.">
            Ask for a new read-only password.
          </Message>
          <Row name="Progress">
            <div className="grow">
              <Progress percent={62} label="Reading invoices" />
            </div>
          </Row>
        </div>
      </Card>

      <Figures
        items={[
          { name: 'Monthly revenue at risk', value: '£18,420', note: '9% of all revenue' },
          { name: 'High risk', value: '24', note: 'of 137 clients' },
          { name: 'Scored', value: '06:02', note: 'today' },
        ]}
      />

      <Clients />

      <Card title="Charts" about="Point at a chart for its values, or open it as a table.">
        <Tabs
          label="Kinds of chart"
          tabs={[
            {
              id: 'line',
              title: 'Over time',
              content: (
                <LineChart
                  label="Expected monthly revenue, January to June"
                  close
                  along={MONTHS}
                  alongName="Month"
                  write={(v) => (v === 0 ? '£0' : `£${Math.round(v / 1000)}k`)}
                  series={[
                    { name: 'Expected', colour: 'c1', values: [201_000, 197_000, 194_000, 190_000, 187_000, 185_000] },
                    {
                      name: 'If nobody left',
                      colour: 'ref',
                      dashed: true,
                      values: [204_000, 204_000, 204_000, 204_000, 204_000, 204_000],
                    },
                  ]}
                  range={{
                    name: 'Likely range',
                    low: [198_000, 191_000, 185_000, 179_000, 174_000, 170_000],
                    high: [203_000, 201_000, 200_000, 198_000, 196_000, 195_000],
                  }}
                />
              ),
            },
            {
              id: 'columns',
              title: 'Side by side',
              content: (
                <ColumnChart
                  label="Clients who left in each month"
                  alongName="Month"
                  valueName="Left"
                  write={(v) => String(v)}
                  data={MONTHS.map((name, i) => ({ name, value: [6, 9, 4, 11, 7, 5][i] ?? 0 }))}
                />
              ),
            },
            {
              id: 'lanes',
              title: 'What happened when',
              content: (
                <LaneChart
                  label="What happened with a client in a year"
                  from="2026-01-01"
                  to="2026-12-28"
                  line={{
                    name: 'Score',
                    points: ['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-28'].map((day, i) => ({
                      day,
                      value: [0.08, 0.12, 0.19, 0.31][i] ?? 0,
                    })),
                    breaks: [2],
                    limit: { name: 'High 25%', value: 0.25 },
                    write: (v) => `${Math.round(v * 100)}%`,
                  }}
                  lanes={[
                    {
                      name: 'Tickets',
                      marks: [
                        { day: '2026-04-11', count: 1 },
                        { day: '2026-10-02', count: 4 },
                      ],
                    },
                    { name: 'Actions', marks: [{ day: '2026-10-08', count: 1 }] },
                  ]}
                />
              ),
            },
            {
              id: 'bars',
              title: 'Largest first',
              content: (
                <Bars
                  write={(v) => v.toFixed(1)}
                  items={[
                    { name: 'Months since last order', value: 6.2 },
                    { name: 'Tickets in the last 90 days', value: 4.8 },
                    { name: 'Late invoices', value: 1.4 },
                  ]}
                />
              ),
            },
            {
              id: 'pairs',
              title: 'Two groups',
              content: (
                <Pairs
                  names={['Contacted', 'Similar, not contacted']}
                  write={(v) => `${Math.round(v * 100)}%`}
                  items={[
                    { name: 'All actions', note: '86 contacts', values: [0.08, 0.17] },
                    { name: 'Call the client', note: '49 contacts', values: [0.1, 0.16] },
                  ]}
                />
              ),
            },
            {
              id: 'flow',
              title: 'What it came from',
              content: (
                <Flow
                  link={Link}
                  steps={[
                    { name: 'Data map', what: 'Version 2', note: 'With the tickets', href: '/components#map' },
                    { name: 'Recipe', what: 'Version 3', note: '14 steps on', href: '/components#recipe' },
                    { name: 'Model', what: 'Version 4', note: 'Random forest' },
                  ]}
                />
              ),
            },
            {
              id: 'squares',
              title: 'One for each',
              content: (
                <div className="stack">
                  <Squares label="Made-up clients" items={SQUARES} onOpen={(id) => say(`Opened ${id}`)} />
                  <Ramp steps={['Under 10%', '10%', '20%, medium', '40%, high', '64% or more']} />
                </div>
              ),
            },
            {
              id: 'why',
              title: 'Reasons',
              content: (
                <Reasons
                  items={[
                    { name: 'Months since last order', value: '7 months', points: 18.4 },
                    { name: 'Late invoices', value: '3', points: 9.1 },
                    { name: 'Support tickets', value: '1', points: -2.2 },
                    { name: 'Years as a client', value: '6 years', points: -6.7 },
                  ]}
                  footnote="Points add up from a starting point of 11.4% to this score of 30.0%. Red raises the risk, blue lowers it."
                />
              ),
            },
          ]}
        />
      </Card>

      <Card title="Code and details" about="Code is always coloured and can be copied.">
        <div className="stack">
          <Code language="bash">{REQUEST}</Code>
          <Code language="json">
            {JSON.stringify({ record_id: 'C-1001', chance: 0.3, band: 'medium', warnings: [], when: null }, null, 2)}
          </Code>
          <KeyValues
            items={[
              ['Version', 'Version 4'],
              [
                'Address',
                <CopyText key="a" name="the address">
                  https://churngrid.example/api
                </CopyText>,
              ],
              ['Fingerprint', <code key="f">9f2c41d07ab3</code>],
            ]}
          />
        </div>
      </Card>

      <Card title="Files and large choices" about="A file can be dropped, or chosen with the keyboard.">
        <div className="stack">
          <Pick
            onPick={example}
            options={[
              { value: 'file', icon: FileUp, title: 'Upload a file', note: 'XLSX, CSV, TSV, Parquet or JSON Lines' },
              { value: 'postgres', icon: Database, title: 'PostgreSQL', note: 'Read-only database sign-in' },
              { value: 'mysql', icon: Database, title: 'MySQL or MariaDB', note: 'Read-only database sign-in' },
              { value: 'sqlserver', icon: Database, title: 'SQL Server', note: '2016 or later, or Azure SQL' },
            ]}
          />
          <FileDrop accept={['.csv']} onFile={example}>
            CSV, up to 5 GB. Nothing is sent from this page.
          </FileDrop>
        </div>
      </Card>

      <Card title="Nothing here yet">
        <Empty
          icon={Database}
          title="No sources yet"
          actions={
            <Button icon={Plus} onClick={example}>
              Add a source
            </Button>
          }
        >
          Connect a database or drop in a spreadsheet. ChurnGrid only ever reads.
        </Empty>
      </Card>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="An example dialog"
        about="Lists open above the dialog and Escape closes the list first."
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button kind="primary" onClick={() => setOpen(false)}>
              Done
            </Button>
          </>
        }
      >
        <div className="fields">
          <Field label="Who follows up">
            <Dropdown options={PEOPLE} />
          </Field>
          <Field label="Due">
            <DateField defaultValue={addDays(today(), 7)} />
          </Field>
        </div>
      </Dialog>
    </Shell>
  );
}

function Clients() {
  const [by, setBy] = useState('chance');
  const [down, setDown] = useState(true);
  const [page, setPage] = useState(0);
  const [text, setText] = useState('');
  const [risk, setRisk] = useState('all');
  const [value, setValue] = useState('all');
  const toast = useToast();
  const size = 8;
  const found = CLIENTS.filter(
    (c) =>
      c.name.toLowerCase().includes(text.trim().toLowerCase()) &&
      (risk === 'all' || (risk === 'high') === c.chance >= 0.4) &&
      (value === 'all' || c.value >= 1000),
  );
  const changed = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(0);
  };
  const clear = () => {
    setText('');
    setRisk('all');
    setValue('all');
    setPage(0);
  };
  const rows = found.toSorted((a, b) => {
    const order =
      by === 'name' ? a.name.localeCompare(b.name) : by === 'value' ? a.value - b.value : a.chance - b.chance;
    return down ? -order : order;
  });
  return (
    <Card title="Tables" about="Point at a row for what can be done with it. On a phone each row becomes a card." flush>
      <div className="inset">
        <Strip
          items={[
            { name: 'clients', value: CLIENTS.length },
            { name: 'at high risk', value: CLIENTS.filter((c) => c.chance >= 0.4).length },
            { name: 'a month', value: pounds(CLIENTS.reduce((sum, c) => sum + c.value, 0)) },
          ]}
        />
      </div>
      <Filters
        onClear={clear}
        filters={[
          {
            label: 'Risk',
            value: risk,
            onChange: changed(setRisk),
            options: [
              { value: 'all', label: 'Any risk' },
              { value: 'high', label: 'High' },
              { value: 'low', label: 'Low' },
            ],
          },
          {
            label: 'A month',
            value,
            onChange: changed(setValue),
            options: [
              { value: 'all', label: 'Any amount' },
              { value: 'more', label: '£1,000 or more' },
            ],
          },
        ]}
      >
        <SearchBox label="Search clients" value={text} onChange={changed(setText)} />
      </Filters>
      <Table
        label="Clients"
        rows={rows.slice(page * size, (page + 1) * size)}
        rowKey={(c) => c.id}
        sorting={{
          by,
          down,
          onSort: (name) => {
            setDown(name === by ? !down : name !== 'name');
            setBy(name);
            setPage(0);
          },
        }}
        columns={[
          { title: 'Client', sort: 'name', cell: (c) => <strong>{c.name}</strong> },
          { title: 'ID', cell: (c) => <code>{c.id}</code> },
          {
            title: 'Risk',
            cell: (c) =>
              c.chance >= 0.4 ? (
                <Badge tone="bad" icon={TriangleAlert}>
                  High
                </Badge>
              ) : (
                <Badge>Low</Badge>
              ),
          },
          { title: 'Chance', number: true, sort: 'chance', cell: (c) => percent(c.chance) },
          { title: 'A month', number: true, sort: 'value', cell: (c) => pounds(c.value) },
          {
            title: 'Open',
            actions: true,
            cell: (c) => (
              <Button small onClick={() => toast('Only an example')}>
                Open<span className="sr"> {c.name}</span>
              </Button>
            ),
          },
        ]}
      />
      <Pager page={page} size={size} total={found.length} onPage={setPage} />
    </Card>
  );
}
