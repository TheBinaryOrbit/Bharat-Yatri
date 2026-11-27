import { useEffect, useMemo, useState } from 'react';
import { Bell, Send, Users } from 'lucide-react';
import { api, fieldMap } from '../lib/api.js';
import { useApi, useDebounced } from '../lib/hooks.js';
import { fmtDateTime } from '../lib/format.js';
import {
  Badge, Button, Card, CardBody, CardHead, Confirm, ErrorNote, Field, InfoNote, Input, PageHead, Pagination, Select, Table, Tabs, Textarea, useToast,
} from '../components/ui/index.js';

// Kept in step with BROADCAST_TITLE_MAX / BROADCAST_BODY_MAX on the backend.
const TITLE_MAX = 65;
const BODY_MAX = 240;

const AUDIENCES = [
  { value: 'driver', label: 'Drivers' },
  { value: 'user', label: 'Customers' },
];

const SCREENS = {
  driver: [
    { value: 'home', label: 'Home screen' },
    { value: 'driver_ride_requests', label: 'Ride requests' },
    { value: 'driver_kyc', label: 'KYC' },
    { value: 'driver_ride_history', label: 'Ride history' },
  ],
  user: [
    { value: 'home', label: 'Home screen' },
    { value: 'user_ride_history', label: 'Ride history' },
  ],
};

const KYC_OPTIONS = [
  { value: '', label: 'Any KYC status' },
  { value: 'verified', label: 'KYC verified' },
  { value: 'pending', label: 'KYC waiting for review' },
  { value: 'rejected', label: 'KYC rejected' },
  { value: 'not_started', label: 'KYC not started' },
];

const PROFILE_OPTIONS = [
  { value: '', label: 'Any registration state' },
  { value: 'complete', label: 'Registration complete' },
  { value: 'incomplete', label: 'Registration not finished' },
];

const EMPTY = { audience: 'driver', target: 'all', kycStatus: '', profile: '', phones: '', title: '', body: '', screen: 'home' };

const describeTarget = (r) => {
  if (r.target === 'all') return `All ${r.audience === 'driver' ? 'drivers' : 'customers'}`;
  if (r.target === 'phones') return `${r.phones?.length || 0} phone number${r.phones?.length === 1 ? '' : 's'}`;
  const parts = [
    KYC_OPTIONS.find((o) => o.value === r.segment?.kycStatus && o.value)?.label,
    PROFILE_OPTIONS.find((o) => o.value === r.segment?.profile && o.value)?.label,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'All drivers';
};

export default function Notifications() {
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [fieldErrors, setFieldErrors] = useState({});
  const [confirming, setConfirming] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyAudience, setHistoryAudience] = useState('');

  const update = (patch) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setFieldErrors((prev) => {
      const next = { ...prev };
      Object.keys(patch).forEach((k) => delete next[k]);
      return next;
    });
  };

  // Audience → request body, shared by the live count and the send.
  const audienceBody = useMemo(
    () => ({
      audience: form.audience,
      target: form.target,
      ...(form.target === 'segment' && { segment: { kycStatus: form.kycStatus || undefined, profile: form.profile || undefined } }),
      ...(form.target === 'phones' && { phones: form.phones }),
    }),
    [form.audience, form.target, form.kycStatus, form.profile, form.phones]
  );

  // The live "this will reach N phones" line, re-asked as the audience changes.
  const debouncedAudience = useDebounced(audienceBody, 400);
  const [count, setCount] = useState(null);
  const [countError, setCountError] = useState(null);
  useEffect(() => {
    let live = true;
    if (debouncedAudience.target === 'phones' && !String(debouncedAudience.phones || '').trim()) {
      setCount(null);
      setCountError(null);
      return undefined;
    }
    api
      .post('/notifications/preview', debouncedAudience)
      .then((d) => {
        if (!live) return;
        setCount(d);
        setCountError(null);
      })
      .catch((e) => {
        if (!live) return;
        setCount(null);
        setCountError(e);
      });
    return () => {
      live = false;
    };
  }, [debouncedAudience]);

  const history = useApi('/notifications', { page: historyPage, limit: 10, audience: historyAudience || undefined });

  const openConfirm = () => {
    const errors = {};
    if (!form.title.trim()) errors.title = 'A title is required';
    if (!form.body.trim()) errors.body = 'A message is required';
    if (form.target === 'phones' && !form.phones.trim()) errors.phones = 'Add at least one phone number';
    setFieldErrors(errors);
    if (Object.keys(errors).length === 0) setConfirming(true);
  };

  const send = async () => {
    try {
      const d = await api.post('/notifications/send', { ...audienceBody, title: form.title, body: form.body, screen: form.screen });
      toast(d.message);
      setForm((prev) => ({ ...prev, title: '', body: '' }));
      setHistoryPage(1);
      history.reload();
    } catch (e) {
      setFieldErrors(fieldMap(e));
      throw e;
    }
  };

  const reachable = count?.reachable ?? 0;
  const audienceLabel = form.audience === 'driver' ? 'drivers' : 'customers';

  const historyColumns = [
    {
      key: 'message',
      header: 'Message',
      render: (r) => (
        <div className="max-w-sm">
          <p className="truncate font-medium">{r.title}</p>
          <p className="truncate text-xs text-ink/55">{r.body}</p>
        </div>
      ),
    },
    { key: 'audience', header: 'To', render: (r) => <Badge tone="muted">{r.audience === 'driver' ? 'Drivers' : 'Customers'}</Badge> },
    { key: 'target', header: 'Audience', render: (r) => <span className="text-ink/70">{describeTarget(r)}</span> },
    {
      key: 'delivered',
      header: 'Delivered',
      align: 'right',
      render: (r) => (
        <span className="num">
          {(r.successCount || 0).toLocaleString('en-IN')}
          <span className="text-ink/40"> / {(r.reachable || 0).toLocaleString('en-IN')}</span>
          {r.failureCount ? <span className="ml-1 text-xs text-red-700">({r.failureCount} failed)</span> : null}
        </span>
      ),
    },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'sent' ? 'good' : r.status === 'failed' ? 'bad' : 'warn'}>{r.status}</Badge> },
    { key: 'by', header: 'Sent by', render: (r) => <span className="text-ink/70">{r.adminId?.name || r.adminId?.email || '—'}</span> },
    { key: 'at', header: 'Sent', render: (r) => fmtDateTime(r.createdAt) },
  ];

  return (
    <>
      <PageHead
        eyebrow="Engagement"
        title="Push notifications"
        description="Write a message and send it straight to drivers' or customers' phones. It appears on the lock screen even when the app is closed."
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <CardHead eyebrow="Compose" title="New notification" />
          <CardBody className="space-y-5">
            <Field label="Send to">
              <Tabs
                value={form.audience}
                onChange={(audience) => update({ audience, target: form.target === 'segment' && audience !== 'driver' ? 'all' : form.target, screen: 'home' })}
                options={AUDIENCES}
              />
            </Field>

            <Field label="Who" error={fieldErrors.target}>
              <Tabs
                value={form.target}
                onChange={(target) => update({ target })}
                options={[
                  { value: 'all', label: `All ${audienceLabel}` },
                  ...(form.audience === 'driver' ? [{ value: 'segment', label: 'Filtered drivers' }] : []),
                  { value: 'phones', label: 'Specific phone numbers' },
                ]}
              />
            </Field>

            {form.target === 'segment' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="KYC status">
                  <Select value={form.kycStatus} onChange={(e) => update({ kycStatus: e.target.value })} options={KYC_OPTIONS} />
                </Field>
                <Field label="Registration">
                  <Select value={form.profile} onChange={(e) => update({ profile: e.target.value })} options={PROFILE_OPTIONS} />
                </Field>
              </div>
            )}

            {form.target === 'phones' && (
              <Field label="Phone numbers" hint="One per line, or separated by commas. Up to 500." error={fieldErrors.phones}>
                <Textarea
                  value={form.phones}
                  onChange={(e) => update({ phones: e.target.value })}
                  rows={4}
                  placeholder={'9876543210\n9123456780'}
                  error={fieldErrors.phones}
                />
              </Field>
            )}

            <div className="flex items-center gap-2 rounded-md border border-line bg-mist/60 px-3 py-2.5 text-sm">
              <Users size={16} className="text-ink/50" />
              {countError ? (
                <span className="text-red-700">{countError.message}</span>
              ) : count ? (
                <span>
                  Will reach <strong className="num">{reachable.toLocaleString('en-IN')}</strong> phone{reachable === 1 ? '' : 's'}
                  <span className="text-ink/55">
                    {' '}
                    · {count.matched.toLocaleString('en-IN')} matching {audienceLabel}
                    {count.matched > reachable ? `, ${(count.matched - reachable).toLocaleString('en-IN')} not signed in on a phone` : ''}
                  </span>
                </span>
              ) : (
                <span className="text-ink/55">Counting recipients…</span>
              )}
            </div>
            {count?.unknownPhones?.length > 0 && (
              <InfoNote>
                No {form.audience === 'driver' ? 'driver' : 'customer'} account for: {count.unknownPhones.slice(0, 10).join(', ')}
                {count.unknownPhones.length > 10 ? ` and ${count.unknownPhones.length - 10} more` : ''}
              </InfoNote>
            )}
            {count && count.pushEnabled === false && (
              <ErrorNote error={{ message: 'Push notifications are not configured on the server (Firebase credentials missing). Sending will fail.' }} />
            )}

            <Field label="Title" hint={`${form.title.length}/${TITLE_MAX}`} error={fieldErrors.title}>
              <Input
                value={form.title}
                onChange={(e) => update({ title: e.target.value })}
                maxLength={TITLE_MAX}
                placeholder="e.g. Big demand at the airport today 🚖"
                error={fieldErrors.title}
              />
            </Field>

            <Field label="Message" hint={`${form.body.length}/${BODY_MAX}`} error={fieldErrors.body}>
              <Textarea
                value={form.body}
                onChange={(e) => update({ body: e.target.value })}
                maxLength={BODY_MAX}
                rows={4}
                placeholder="Hindi or English — it is sent exactly as written."
                error={fieldErrors.body}
              />
            </Field>

            <Field label="When tapped, open" error={fieldErrors.screen}>
              <Select value={form.screen} onChange={(e) => update({ screen: e.target.value })} options={SCREENS[form.audience]} />
            </Field>

            <div className="flex justify-end">
              <Button onClick={openConfirm} disabled={!count || reachable === 0}>
                <Send size={15} /> Send notification
              </Button>
            </div>
          </CardBody>
        </Card>

        {/* What it will look like on the phone. */}
        <div>
          <p className="eyebrow mb-2">Preview</p>
          <div className="rounded-2xl bg-navy p-4 shadow-card">
            <div className="rounded-xl bg-white/95 p-3 shadow">
              <div className="mb-1 flex items-center gap-2 text-[11px] text-ink/55">
                <span className="flex h-5 w-5 items-center justify-center rounded bg-brand text-white">
                  <Bell size={11} />
                </span>
                {form.audience === 'driver' ? 'Bharat Yaatri Partner' : 'Bharat Yaatri'} · now
              </div>
              <p className="text-sm font-semibold leading-snug">{form.title || 'Notification title'}</p>
              <p className="mt-0.5 whitespace-pre-line text-sm leading-snug text-ink/70">{form.body || 'Your message will appear here.'}</p>
            </div>
          </div>
        </div>
      </div>

      <Card className="mt-6">
        <CardHead
          eyebrow="History"
          title="Sent notifications"
          action={
            <Select
              className="w-36"
              value={historyAudience}
              onChange={(e) => {
                setHistoryAudience(e.target.value);
                setHistoryPage(1);
              }}
              options={[{ value: '', label: 'Everyone' }, ...AUDIENCES]}
            />
          }
        />
        {history.error && <ErrorNote error={history.error} className="m-4" />}
        <Table columns={historyColumns} rows={history.data?.data} loading={history.loading} />
        {history.data && (
          <Pagination page={history.data.page} pages={history.data.pages} total={history.data.total} limit={history.data.limit} onPage={setHistoryPage} />
        )}
      </Card>

      <Confirm
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={send}
        eyebrow="Push notification"
        title={`Send to ${reachable.toLocaleString('en-IN')} phone${reachable === 1 ? '' : 's'}?`}
        confirmLabel="Send now"
        tone="primary"
      >
        <p>
          <strong>{form.title}</strong>
          <br />
          {form.body}
        </p>
        <p>A sent notification cannot be taken back. It is recorded in the history and the audit log.</p>
      </Confirm>
    </>
  );
}
