import { useRef, useState } from 'react';
import { FileText, Plus, Trash2, Upload } from 'lucide-react';
import { api, fieldMap } from '../../lib/api.js';
import { fmtDateTime } from '../../lib/format.js';
import { Button, Card, CardBody, CardHead, Confirm, DocThumb, EmptyState, ErrorNote, Field, Input, InfoNote, useToast } from '../ui/index.js';
import { DOC_ACCEPT, FilePick, IMAGE_ACCEPT } from './FilePick.jsx';

const DRIVER_SLOTS = [
  { field: 'profileImage', label: 'Profile photo', src: (d) => d.profileImageUrl },
  { field: 'dlFrontImage', label: 'DL front', src: (d) => d.dlDetails?.dlFrontImageUrl },
  { field: 'dlBackImage', label: 'DL back', src: (d) => d.dlDetails?.dlBackImageUrl },
  { field: 'aadhaarFrontImage', label: 'Aadhaar front', src: (d) => d.manualKyc?.aadhaarFrontImageUrl },
  { field: 'aadhaarBackImage', label: 'Aadhaar back', src: (d) => d.manualKyc?.aadhaarBackImageUrl },
];

const VEHICLE_SLOTS = [
  { field: 'rcFrontImage', label: 'RC front', src: (v) => v.rcDetails?.frontImageUrl },
  { field: 'rcBackImage', label: 'RC back', src: (v) => v.rcDetails?.backImageUrl },
];

const isPdf = (doc) => doc.mimeType === 'application/pdf' || /\.pdf($|\?)/i.test(doc.url);

// One document slot: the thumbnail plus an Upload / Replace button that sends the file at once.
function Slot({ label, src, field, onUpload, canEdit, busy }) {
  const ref = useRef(null);
  return (
    <div>
      <DocThumb label={label} src={src} />
      {canEdit && (
        <>
          <input
            ref={ref}
            type="file"
            accept={IMAGE_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onUpload(field, file);
            }}
          />
          <Button variant="ghost" size="sm" className="mt-1 w-full" loading={busy === field} disabled={Boolean(busy)} onClick={() => ref.current?.click()}>
            <Upload size={12} /> {src ? 'Replace' : 'Upload'}
          </Button>
        </>
      )}
    </div>
  );
}

// Every document on file for a driver and their vehicle, with upload / replace on each slot and
// any number of extra labelled documents (image or PDF). Works at any onboarding step and any KYC
// status; uploading Aadhaar photos does not change KYC status.
export function DriverDocuments({ driver: d, vehicle: v, canEdit, onChanged, onAddVehicle }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [label, setLabel] = useState('');
  const [file, setFile] = useState(null);
  const [removing, setRemoving] = useState(null);

  const send = async (fd, key) => {
    setBusy(key);
    setError(null);
    try {
      const res = await api.upload(`/drivers/${d._id}/documents`, fd);
      toast(res.message || 'Uploaded');
      onChanged();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const uploadSlot = (field, f) => {
    const fd = new FormData();
    fd.append(field, f);
    return send(fd, field);
  };

  const addOther = async () => {
    const fd = new FormData();
    fd.append('label', label.trim());
    fd.append('otherDocument', file);
    if (await send(fd, 'otherDocument')) {
      setLabel('');
      setFile(null);
    }
  };

  const photos = v?.vehicleImages || [];
  const others = d.documents || [];
  const fe = fieldMap(error);

  return (
    <div className="space-y-5">
      {error && <ErrorNote error={error} />}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHead eyebrow="Driver" title="Identity & licence" />
          <CardBody>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {DRIVER_SLOTS.map((s) => (
                <Slot key={s.field} {...s} src={s.src(d)} onUpload={uploadSlot} canEdit={canEdit} busy={busy} />
              ))}
            </div>
            <p className="mt-3 text-[11px] text-ink/40">Uploading Aadhaar photos puts them on file only — use “Change KYC status” on the Licence &amp; KYC tab to send them for review or verify.</p>
          </CardBody>
        </Card>

        <Card>
          <CardHead eyebrow="Vehicle" title={v ? `${v.vehicleNumber} · RC & photos` : 'RC & photos'} />
          <CardBody>
            {v ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {VEHICLE_SLOTS.map((s) => (
                  <Slot key={s.field} {...s} src={s.src(v)} onUpload={uploadSlot} canEdit={canEdit} busy={busy} />
                ))}
                {photos.map((src, i) => (
                  <div key={src}>
                    <DocThumb label={`Photo ${i + 1}`} src={src} />
                    {canEdit && (
                      <Button variant="ghost" size="sm" className="mt-1 w-full" disabled={Boolean(busy)} onClick={() => setRemoving({ kind: 'vehicleImage', url: src, name: `vehicle photo ${i + 1}` })}>
                        <Trash2 size={12} /> Remove
                      </Button>
                    )}
                  </div>
                ))}
                {canEdit && photos.length < 3 && (
                  <Slot label={`Photo ${photos.length + 1}`} src="" field="vehicleImages" onUpload={uploadSlot} canEdit busy={busy} />
                )}
              </div>
            ) : (
              <div className="py-6">
                <EmptyState
                  title="No vehicle yet"
                  hint="RC and vehicle photos are added once the vehicle exists."
                />
                {canEdit && onAddVehicle && (
                  <div className="mt-3 flex justify-center">
                    <Button size="sm" onClick={onAddVehicle}><Plus size={13} /> Add vehicle</Button>
                  </div>
                )}
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHead eyebrow="Other" title="Additional documents" />
        <CardBody className="space-y-4">
          {others.length ? (
            <ul className="divide-y divide-line rounded-md border border-line">
              {others.map((doc) => (
                <li key={doc._id} className="flex items-center gap-3 px-3 py-2.5">
                  {isPdf(doc) ? (
                    <FileText size={18} className="shrink-0 text-ink/45" />
                  ) : (
                    <img src={doc.url} alt="" className="h-9 w-12 shrink-0 rounded border border-line object-cover" />
                  )}
                  <div className="min-w-0 flex-1">
                    <a href={doc.url} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium hover:text-brand">{doc.label}</a>
                    <span className="text-[11px] text-ink/45">Uploaded {fmtDateTime(doc.uploadedAt)}</span>
                  </div>
                  {canEdit && (
                    <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setRemoving({ kind: 'other', documentId: doc._id, name: doc.label })}>
                      <Trash2 size={13} /> Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink/45">No additional documents.</p>
          )}

          {canEdit && (
            <div className="grid gap-3 rounded-md border border-dashed border-line p-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
              <Field label="Document name" error={fe.label}>
                <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="e.g. Police verification, Permit, Badge" error={fe.label} />
              </Field>
              <FilePick file={file} onChange={setFile} accept={DOC_ACCEPT} label="Choose image or PDF" />
              <Button onClick={addOther} loading={busy === 'otherDocument'} disabled={!label.trim() || !file || Boolean(busy)}>
                <Upload size={13} /> Upload
              </Button>
            </div>
          )}
          {!canEdit && <InfoNote>You can view documents. Uploading needs the “drivers.onboard” permission.</InfoNote>}
        </CardBody>
      </Card>

      <Confirm
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name || 'document'}?`}
        confirmLabel="Remove"
        onConfirm={async () => {
          const { name, ...body } = removing;
          await api.del(`/drivers/${d._id}/documents`, body);
          toast('Document removed');
          onChanged();
        }}
      >
        <p>The file is taken off the driver’s record. This is recorded in the audit log.</p>
      </Confirm>
    </div>
  );
}
