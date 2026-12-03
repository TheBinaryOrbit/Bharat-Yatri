import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { api, fieldMap } from '../../lib/api.js';
import { Button, ErrorNote, Field, Input, Modal, Select, Textarea, useToast } from '../ui/index.js';
import { FilePick } from './FilePick.jsx';

const STEPS = [
  { value: 'personal', label: 'Personal' },
  { value: 'licence', label: 'Licence' },
  { value: 'vehicle', label: 'Vehicle' },
];

const toDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const str = (v) => (v == null ? '' : String(v));

const startOf = (step, d, v) => {
  if (step === 'personal') {
    return {
      name: d.name || '', dob: toDay(d.dob), gender: d.gender || '', email: d.email || '',
      address: d.address || '', aadharCardNumber: d.aadharCardNumber || '',
    };
  }
  if (step === 'licence') return { dlNumber: d.dlDetails?.dlNumber || '' };
  return {
    vehicleTypeId: str(v?.vehicleTypeId?._id || v?.vehicleTypeId), vehicleNumber: v?.vehicleNumber || '',
    vehicleName: v?.vehicleName || '', ownerName: v?.ownerName || '', seatingCapacity: str(v?.seatingCapacity),
    manufactureYear: str(v?.manufactureYear), insuranceExpiryMonth: str(v?.insuranceExpiry?.month),
    insuranceExpiryYear: str(v?.insuranceExpiry?.year),
  };
};

// What each step needs before it counts — mirrors the backend's syncOnboarding.
const stepDone = (step, d, v) =>
  step === 'personal' ? Boolean(d.name && d.dob) : step === 'licence' ? Boolean(d.dlDetails?.dlNumber) : Boolean(v);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, i) => ({ value: String(i + 1), label: m }));

// The admin's onboarding wizard. Any step can be opened and saved in any order, before or after the
// driver finishes onboarding themselves; only changed fields and chosen files are sent.
export function OnboardDriver({ open, onClose, driver, vehicle, vehicleTypes = [], initialStep, onSaved }) {
  const toast = useToast();
  const [step, setStep] = useState('personal');
  const [form, setForm] = useState({});
  const [files, setFiles] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const initial = useMemo(() => startOf(step, driver, vehicle), [step, driver, vehicle]);

  useEffect(() => {
    if (open) setStep(initialStep || STEPS.find((s) => !stepDone(s.value, driver, vehicle))?.value || 'personal');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    setForm(initial);
    setFiles({});
    setError(null);
  }, [initial]);

  const set = (k, transform = (x) => x) => (e) => setForm((f) => ({ ...f, [k]: transform(e.target.value) }));
  const setFile = (k) => (file) => setFiles((f) => ({ ...f, [k]: file }));
  const changed = Object.entries(form).filter(([k, val]) => val !== initial[k]);
  const chosen = Object.entries(files).filter(([, f]) => (Array.isArray(f) ? f.length : f));
  const dirty = changed.length > 0 || chosen.length > 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      changed.forEach(([k, val]) => fd.append(k, val));
      chosen.forEach(([k, f]) => [].concat(f).forEach((file) => fd.append(k, file)));
      const res = await api.upload(`/drivers/${driver._id}/onboarding/${step}`, fd, 'PUT');
      toast(res.message || 'Saved');
      onSaved(res);
      const next = STEPS[STEPS.findIndex((s) => s.value === step) + 1];
      if (next) setStep(next.value);
      else onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const fe = fieldMap(error);
  const year = new Date().getFullYear();
  return (
    <Modal
      open={open}
      onClose={onClose}
      eyebrow={driver.name || 'Driver'}
      title="Onboarding"
      width="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={save} loading={busy} disabled={!dirty}>
            Save {STEPS.find((s) => s.value === step)?.label.toLowerCase()}
          </Button>
        </>
      }
    >
      <nav className="mb-5 grid grid-cols-3 gap-2" aria-label="Onboarding steps">
        {STEPS.map((s, i) => {
          const done = stepDone(s.value, driver, vehicle);
          const active = s.value === step;
          return (
            <button
              key={s.value}
              type="button"
              onClick={() => setStep(s.value)}
              className={`flex items-center gap-2 rounded-md border px-3 py-2 text-left text-xs transition-colors ${active ? 'border-brand bg-brand/5 text-ink' : 'border-line text-ink/60 hover:bg-mist'}`}
            >
              {done ? <CheckCircle2 size={15} className="shrink-0 text-emerald-600" /> : <Circle size={15} className="shrink-0 text-ink/30" />}
              <span>
                <span className="block text-[10px] uppercase tracking-wider text-ink/40">Step {i + 1}</span>
                <span className="font-medium">{s.label}</span>
              </span>
            </button>
          );
        })}
      </nav>

      {step === 'personal' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" error={fe.name} className="sm:col-span-2">
            <Input value={form.name ?? ''} onChange={set('name')} error={fe.name} maxLength={80} />
          </Field>
          <Field label="Date of birth" hint="Needed to finish this step" error={fe.dob}>
            <Input type="date" value={form.dob ?? ''} onChange={set('dob')} error={fe.dob} />
          </Field>
          <Field label="Gender" error={fe.gender}>
            <Select value={form.gender ?? ''} onChange={set('gender')} error={fe.gender} placeholder="Not set" options={[{ value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }, { value: 'other', label: 'Other' }]} />
          </Field>
          <Field label="Email" hint="Optional" error={fe.email}>
            <Input type="email" value={form.email ?? ''} onChange={set('email')} error={fe.email} />
          </Field>
          <Field label="Aadhaar number" hint="Optional" error={fe.aadharCardNumber}>
            <Input value={form.aadharCardNumber ?? ''} onChange={set('aadharCardNumber', (x) => x.replace(/[^\d\s]/g, ''))} error={fe.aadharCardNumber} inputMode="numeric" maxLength={14} />
          </Field>
          <Field label="Address" error={fe.address} className="sm:col-span-2">
            <Textarea value={form.address ?? ''} onChange={set('address')} error={fe.address} rows={2} maxLength={300} />
          </Field>
          <Field label={driver.profileImageUrl ? 'Replace profile photo' : 'Profile photo'} error={fe.profileImage} className="sm:col-span-2">
            <FilePick file={files.profileImage} onChange={setFile('profileImage')} />
          </Field>
        </div>
      )}

      {step === 'licence' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Driving licence number" error={fe.dlNumber} className="sm:col-span-2">
            <Input value={form.dlNumber ?? ''} onChange={set('dlNumber', (x) => x.toUpperCase())} error={fe.dlNumber} maxLength={20} />
          </Field>
          <Field label={driver.dlDetails?.dlFrontImageUrl ? 'Replace DL front' : 'DL front'} hint="Optional" error={fe.dlFrontImage}>
            <FilePick file={files.dlFrontImage} onChange={setFile('dlFrontImage')} />
          </Field>
          <Field label={driver.dlDetails?.dlBackImageUrl ? 'Replace DL back' : 'DL back'} hint="Optional" error={fe.dlBackImage}>
            <FilePick file={files.dlBackImage} onChange={setFile('dlBackImage')} />
          </Field>
        </div>
      )}

      {step === 'vehicle' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Vehicle type" error={fe.vehicleTypeId}>
            <Select value={form.vehicleTypeId ?? ''} onChange={set('vehicleTypeId')} error={fe.vehicleTypeId} placeholder="Choose type" options={vehicleTypes.map((t) => ({ value: t._id, label: t.name }))} />
          </Field>
          <Field label="Vehicle number" error={fe.vehicleNumber}>
            <Input value={form.vehicleNumber ?? ''} onChange={set('vehicleNumber', (x) => x.toUpperCase())} error={fe.vehicleNumber} maxLength={15} placeholder="DL01AB1234" />
          </Field>
          <Field label="Model" hint="Optional" error={fe.vehicleName}>
            <Input value={form.vehicleName ?? ''} onChange={set('vehicleName')} error={fe.vehicleName} maxLength={80} />
          </Field>
          <Field label="Owner name" hint="Optional" error={fe.ownerName}>
            <Input value={form.ownerName ?? ''} onChange={set('ownerName')} error={fe.ownerName} maxLength={80} />
          </Field>
          <Field label="Seats" hint="Optional" error={fe.seatingCapacity}>
            <Input type="number" min={1} max={60} value={form.seatingCapacity ?? ''} onChange={set('seatingCapacity')} error={fe.seatingCapacity} />
          </Field>
          <Field label="Manufacture year" hint="Optional" error={fe.manufactureYear}>
            <Input type="number" min={1980} max={year + 1} value={form.manufactureYear ?? ''} onChange={set('manufactureYear')} error={fe.manufactureYear} />
          </Field>
          <Field label="Insurance expiry" hint="Optional" error={fe.insuranceExpiryMonth || fe.insuranceExpiryYear} className="sm:col-span-2">
            <div className="flex gap-2">
              <Select className="w-32" value={form.insuranceExpiryMonth ?? ''} onChange={set('insuranceExpiryMonth')} placeholder="Month" options={MONTHS} />
              <Input className="w-28" type="number" placeholder="Year" min={year - 5} max={year + 15} value={form.insuranceExpiryYear ?? ''} onChange={set('insuranceExpiryYear')} />
            </div>
          </Field>
          <Field label={vehicle?.vehicleImages?.length ? 'Replace vehicle photos' : 'Vehicle photos'} hint="Up to 3" error={fe.vehicleImages} className="sm:col-span-2">
            <FilePick multiple file={files.vehicleImages} onChange={setFile('vehicleImages')} label="Choose photos" />
          </Field>
          <Field label={vehicle?.rcDetails?.frontImageUrl ? 'Replace RC front' : 'RC front'} hint="Optional" error={fe.rcFrontImage}>
            <FilePick file={files.rcFrontImage} onChange={setFile('rcFrontImage')} />
          </Field>
          <Field label={vehicle?.rcDetails?.backImageUrl ? 'Replace RC back' : 'RC back'} hint="Optional" error={fe.rcBackImage}>
            <FilePick file={files.rcBackImage} onChange={setFile('rcBackImage')} />
          </Field>
        </div>
      )}

      <p className="mt-4 text-[11px] text-ink/45">
        Steps can be filled in any order. A step counts as done once its required details are on file; the driver’s app picks up from the first unfinished one. Every save is recorded in the audit log.
      </p>
      {error && !error.fieldErrors?.length && <ErrorNote error={error} className="mt-3" />}
      {error && error.fieldErrors?.some((f) => !(f.field in startOf(step, driver, vehicle))) && <ErrorNote error={error} className="mt-3" />}
    </Modal>
  );
}
