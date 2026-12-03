import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fieldMap } from '../../lib/api.js';
import { Button, ErrorNote, Field, Input, Modal, Select, useToast } from '../ui/index.js';
import { FilePick } from './FilePick.jsx';

const EMPTY = { phoneNumber: '', name: '', gender: '', dob: '', email: '' };

// Creates a driver account from the portal. Only the phone number is required: the driver signs in
// with OTP on that number later and lands in the same account. Everything else can be filled now or
// later from the onboarding wizard on the driver's page.
export function AddDriver({ open, onClose, onCreated }) {
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY);
    setPhoto(null);
    setError(null);
  }, [open]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      Object.entries(form).forEach(([k, v]) => v.trim() && fd.append(k, v.trim()));
      if (photo) fd.append('profileImage', photo);
      const res = await api.upload('/drivers', fd);
      toast('Driver created');
      onCreated(res);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const fe = fieldMap(error);
  const existingId = error?.body?.code === 'DRIVER_EXISTS' ? error.body.driverId : null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      eyebrow="Drivers"
      title="Add driver"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!form.phoneNumber.trim()}>Create &amp; continue</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Mobile number" hint="Required — the driver signs in with it" error={fe.phoneNumber} className="sm:col-span-2">
          <Input value={form.phoneNumber} onChange={set('phoneNumber')} error={fe.phoneNumber} inputMode="tel" placeholder="98765 43210" autoFocus />
        </Field>
        <Field label="Full name" error={fe.name} className="sm:col-span-2">
          <Input value={form.name} onChange={set('name')} error={fe.name} maxLength={80} />
        </Field>
        <Field label="Date of birth" error={fe.dob}>
          <Input type="date" value={form.dob} onChange={set('dob')} error={fe.dob} />
        </Field>
        <Field label="Gender" error={fe.gender}>
          <Select
            value={form.gender}
            onChange={set('gender')}
            error={fe.gender}
            placeholder="Not set"
            options={[{ value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }, { value: 'other', label: 'Other' }]}
          />
        </Field>
        <Field label="Email" hint="Optional" error={fe.email} className="sm:col-span-2">
          <Input type="email" value={form.email} onChange={set('email')} error={fe.email} />
        </Field>
        <Field label="Profile photo" hint="Optional" error={fe.profileImage} className="sm:col-span-2">
          <FilePick file={photo} onChange={setPhoto} />
        </Field>
      </div>
      <p className="mt-3 text-[11px] text-ink/45">
        Next you can fill the licence and vehicle steps and upload documents. KYC can be pending — the driver can still go online.
      </p>
      {existingId && (
        <div className="mt-3 rounded-md border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {error.message}{' '}
          <Link to={`/drivers/${existingId}`} onClick={onClose} className="font-medium underline">Open profile</Link>
        </div>
      )}
      {error && !existingId && !error.fieldErrors?.length && <ErrorNote error={error} className="mt-3" />}
    </Modal>
  );
}
