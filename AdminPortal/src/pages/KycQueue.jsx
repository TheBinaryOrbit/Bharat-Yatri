import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCheck, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { useApi, useUrlFilters, useUrlSort } from '../lib/hooks.js';
import { KYC_LABEL, fmtAgo, fmtDateTime } from '../lib/format.js';
import {
  Badge, Button, Card, Confirm, EmptyState, ErrorNote, ExportButton, Modal, PageHead, Pagination, Person, Select, Table, Tabs, Toolbar, useToast,
} from '../components/ui/index.js';
import { SearchInput } from '../components/people/shared.jsx';

const EXPORT_COLUMNS = [
  { header: 'Driver ID', value: (r) => r._id },
  { header: 'Name', value: (r) => r.name, width: 24 },
  { header: 'Phone', value: (r) => r.phoneNumber },
  { header: 'KYC status', value: (r) => KYC_LABEL[r.kycStatus] || r.kycStatus },
  { header: 'Method', value: (r) => (r.kycMethod === 'digilocker' ? 'DigiLocker' : r.kycMethod === 'manual' ? 'Manual' : '') },
  { header: 'Submitted', value: (r) => r.manualKyc?.submittedAt, type: 'datetime' },
  { header: 'Reviewed', value: (r) => r.manualKyc?.reviewedAt, type: 'datetime' },
  { header: 'Rejected because', value: (r) => r.kycFailedReason, width: 36 },
  { header: 'Last updated', value: (r) => r.updatedAt, type: 'datetime' },
];

const waitTone = (at) => {
  const h = (Date.now() - new Date(at).getTime()) / 3600000;
  if (h > 48) return 'bad';
  if (h > 12) return 'warn';
  return 'muted';
};

export default function KycQueue() {
  const navigate = useNavigate();
  const [f, set] = useUrlFilters({ status: 'pending', method: 'manual', page: '1', limit: '20' });
  const { data, error, loading, reload } = useApi('/kyc', f);
  const counts = data?.counts || {};
  const pending = f.status === 'pending';
  const sortProps = useUrlSort(f, set);
  const toast = useToast();

  // Bulk review — only pending manual requests can be decided, so selection is offered on the
  // Waiting tab alone and cleared whenever the list underneath it changes.
  const selectable = pending && f.method !== 'digilocker';
  const [selected, setSelected] = useState(() => new Set());
  const [bulk, setBulk] = useState(null); // 'approve' | 'reject'
  const [skipped, setSkipped] = useState([]);
  const rows = data?.data || [];
  const listKey = JSON.stringify(f);
  useEffect(() => setSelected(new Set()), [listKey]);

  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r._id));
  const toggleOne = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      rows.forEach((r) => (allOnPage ? next.delete(r._id) : next.add(r._id)));
      return next;
    });

  const decideBulk = async (reason) => {
    const d = await api.post('/kyc/bulk-review', { ids: [...selected], decision: bulk, reason });
    toast(d.message);
    setSelected(new Set());
    if (d.skipped?.length) setSkipped(d.skipped);
    reload();
  };

  const checkbox = (checked, onChange, label) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
      className="h-4 w-4 cursor-pointer rounded border-line accent-brand"
    />
  );

  const columns = [
    selectable && {
      key: 'select',
      header: checkbox(allOnPage, toggleAll, 'Select all on this page'),
      className: 'w-10',
      render: (r) => (
        <span onClick={(e) => e.stopPropagation()} className="-m-3 inline-flex p-3">
          {checkbox(selected.has(r._id), () => toggleOne(r._id), `Select ${r.name || 'driver'}`)}
        </span>
      ),
    },
    { key: 'driver', header: 'Driver', sortable: true, render: (r) => <Person name={r.name} sub={r.phoneNumber} src={r.profileImageUrl} avatar /> },
    { key: 'submitted', header: 'Submitted', sortable: true, render: (r) => fmtDateTime(r.manualKyc?.submittedAt || r.updatedAt) },
    pending && {
      key: 'waiting',
      header: 'Waiting',
      render: (r) => {
        const at = r.manualKyc?.submittedAt || r.updatedAt;
        return <Badge tone={waitTone(at)}>{fmtAgo(at).replace(' ago', '')}</Badge>;
      },
    },
    !pending && { key: 'reviewed', header: 'Reviewed', sortable: true, render: (r) => fmtDateTime(r.manualKyc?.reviewedAt || r.updatedAt) },
    { key: 'method', header: 'Method', sortable: true, render: (r) => (r.kycMethod ? <Badge value={r.kycMethod} /> : '—') },
    { key: 'status', header: 'Status', render: (r) => <Badge value={r.kycStatus} /> },
    f.status === 'rejected' && { key: 'reason', header: 'Reason', render: (r) => <span className="block max-w-xs truncate text-ink/65" title={r.kycFailedReason}>{r.kycFailedReason || '—'}</span> },
  ].filter(Boolean);

  return (
    <>
      <PageHead
        eyebrow="People"
        title="KYC review"
        description="Drivers who chose manual KYC upload photos of their Aadhaar. Check each one against what they typed, then approve or reject. Oldest requests are first."
        action={<ExportButton path="/kyc" params={f} columns={EXPORT_COLUMNS} filename={`kyc-${f.status}`} sheet="KYC" />}
      />
      <Card>
        <Toolbar>
          <Tabs
            value={f.status}
            onChange={(status) => set({ status })}
            options={[
              { value: 'pending', label: 'Waiting', count: f.method === 'manual' ? counts.pending ?? 0 : undefined },
              { value: 'verified', label: 'Verified', count: f.method === 'manual' ? counts.verified ?? 0 : undefined },
              { value: 'rejected', label: 'Rejected', count: f.method === 'manual' ? counts.rejected ?? 0 : undefined },
            ]}
          />
          <Select className="w-36" value={f.method} onChange={(e) => set({ method: e.target.value })} options={[{ value: 'manual', label: 'Manual' }, { value: 'digilocker', label: 'DigiLocker' }, { value: 'any', label: 'Any method' }]} />
          <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="Name or phone" className="w-52 lg:ml-auto" />
        </Toolbar>
        {selectable && selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-b border-line bg-brand/5 px-5 py-2.5 text-sm">
            <span className="font-medium">
              {selected.size} selected
            </span>
            <button type="button" className="text-xs text-ink/60 underline hover:text-ink" onClick={() => setSelected(new Set())}>
              Clear
            </button>
            <div className="ml-auto flex gap-2">
              <Button variant="danger" size="sm" onClick={() => setBulk('reject')}>
                <X size={14} /> Reject selected
              </Button>
              <Button size="sm" onClick={() => setBulk('approve')}>
                <CheckCheck size={14} /> Approve selected ({selected.size})
              </Button>
            </div>
          </div>
        )}
        {error && <ErrorNote error={error} className="m-4" />}
        <Table
          {...sortProps}
          columns={columns}
          rows={data?.data}
          loading={loading}
          onRowClick={(r) => navigate(`/kyc/${r._id}`)}
          empty={<EmptyState title={pending ? 'All clear' : 'Nothing here'} hint={pending ? 'No KYC requests are waiting for review.' : 'No drivers match.'} />}
        />
        {data && <Pagination page={data.page} pages={data.pages} total={data.total} limit={data.limit} onPage={(page) => set({ page }, { resetPage: false })} onLimit={(limit) => set({ limit })} />}
      </Card>

      <Confirm
        open={bulk === 'approve'}
        onClose={() => setBulk(null)}
        onConfirm={decideBulk}
        eyebrow="KYC decision"
        title={`Approve ${selected.size} KYC request${selected.size === 1 ? '' : 's'}?`}
        confirmLabel={`Approve ${selected.size}`}
        tone="primary"
      >
        <p>
          Each selected driver is marked verified and can go online. Every driver gets a push notification, and each approval is recorded in the
          audit log. Requests another admin has already decided are skipped.
        </p>
      </Confirm>
      <Confirm
        open={bulk === 'reject'}
        onClose={() => setBulk(null)}
        onConfirm={decideBulk}
        eyebrow="KYC decision"
        title={`Reject ${selected.size} KYC request${selected.size === 1 ? '' : 's'}?`}
        confirmLabel={`Reject ${selected.size}`}
        reason
        reasonLabel="Reason shown to the drivers"
        reasonPlaceholder="e.g. The Aadhaar photos are blurry — please upload clearer ones."
      >
        <p>Every selected driver is told this reason in a push notification and can submit KYC again.</p>
      </Confirm>

      <Modal
        open={skipped.length > 0}
        onClose={() => setSkipped([])}
        eyebrow="Bulk review"
        title={`${skipped.length} request${skipped.length === 1 ? ' was' : 's were'} skipped`}
        footer={<Button onClick={() => setSkipped([])}>OK</Button>}
      >
        <ul className="space-y-2 text-sm">
          {skipped.map((s) => (
            <li key={s.id} className="flex justify-between gap-4 border-b border-line/70 pb-2 last:border-0">
              <span className="font-medium">{s.name || s.id}</span>
              <span className="text-right text-ink/60">{s.reason}</span>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}
