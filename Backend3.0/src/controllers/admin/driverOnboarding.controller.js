import fs from 'fs';
import path from 'path';
import { Driver } from '../../models/driver.model.js';
import { Vehicle } from '../../models/vehicle.model.js';
import { buildFileUrl } from '../../utils/fileUrl.js';
import { UPLOAD_DIR } from '../../middlewares/upload.js';
import { onboardingProgress } from '../../utils/onboardingProgress.js';
import { kycProgress } from '../../utils/kycProgress.js';
import { recordAudit, diffFields } from '../../services/admin/audit.service.js';
import { logDriverActivity, uploadsFrom } from '../../services/driverActivity.service.js';
import { ONBOARDING_STEPS } from '../../constants/driver.constants.js';
import { DRIVER_HIDDEN, badRequest, handle, isId, maskPerson } from './helpers.js';
import { readPersonalFields, readPhone, readVehicleFields, syncOnboarding, toUpdate } from './driverFields.js';

// Admin-side driver onboarding and documents.
//
// An admin can create a driver account from the portal, fill any of the three onboarding steps in
// any order, and upload or replace any of the driver's documents at any point — before, during or
// after onboarding, whatever the KYC status. The driver later signs in with OTP on the same phone
// number and the app finds the account (and resumes onboarding from wherever it stands).
//
// Nothing here changes KYC status: uploading Aadhaar photos only puts them on file. Moving KYC is
// still done with PATCH /admin/kyc/:id/status, which now finds the photos it needs.

const VEHICLE_IMAGES_MAX = 3;

const fileOf = (req, field) => req.files?.[field]?.[0] || null;
const urlOf = (req, field) => (fileOf(req, field) ? buildFileUrl(req, fileOf(req, field).filename) : null);

// Files multer already wrote are removed when the request is refused, so a rejected form does not
// leave orphans in /uploads.
const discardUploads = (req) => {
  const files = req.files ? Object.values(req.files).flat() : [];
  files.forEach((f) => fs.promises.unlink(f.path).catch(() => {}));
};

const refuse = (req, res, status, body) => {
  discardUploads(req);
  return res.status(status).json(body);
};

const reject = (req, res, errors) => {
  discardUploads(req);
  return badRequest(res, errors);
};

const loadDriver = async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return refuse(req, res, 400, { message: 'Invalid driver id' }) && null;
  const driver = await Driver.findById(id);
  if (!driver) return refuse(req, res, 404, { message: 'Driver not found' }) && null;
  return driver;
};

// The full picture the portal re-renders after any change here.
const snapshot = async (req, driverId) => {
  const [driver, vehicle] = await Promise.all([
    Driver.findById(driverId).select(DRIVER_HIDDEN).lean(),
    Vehicle.findOne({ driverId }).populate('vehicleTypeId', 'name slug capacity').lean(),
  ]);
  return {
    driver: maskPerson(req, driver),
    onboarding: onboardingProgress(driver),
    kyc: kycProgress(driver),
    vehicle,
  };
};

export class DriverOnboardingController {
  // POST /admin/drivers  multipart or JSON:
  //   phoneNumber (required), name?, email?, dob?, gender?, address?, aadharCardNumber?, dlNumber?
  //   + profileImage?
  // Creates the account the driver will sign in to with OTP. 409 with the existing id if the
  // number already has an account, so the portal can open it instead.
  create = handle('create driver', async (req, res) => {
    const body = req.body || {};
    const errors = [];
    const phoneNumber = readPhone(body.phoneNumber, errors);
    const { set } = await readPersonalFields(body, null, errors);
    if (errors.length) return reject(req, res, errors);

    const existing = await Driver.findOne({ phoneNumber }).select('_id name').lean();
    if (existing) {
      return refuse(req, res, 409, {
        code: 'DRIVER_EXISTS',
        message: `A driver already uses this number${existing.name ? ` (${existing.name})` : ''}. Open their profile instead.`,
        driverId: existing._id,
        errors: [{ field: 'phoneNumber', message: 'Already registered' }],
      });
    }

    const profileImageUrl = urlOf(req, 'profileImage');
    const doc = { phoneNumber, ...set, ...(profileImageUrl && { profileImageUrl }) };
    // readPersonalFields hands back dlDetails.dlNumber as a dotted path.
    if (doc['dlDetails.dlNumber']) {
      doc.dlDetails = { dlNumber: doc['dlDetails.dlNumber'] };
      delete doc['dlDetails.dlNumber'];
    }

    let driver;
    try {
      driver = await Driver.create(doc);
    } catch (error) {
      discardUploads(req);
      throw error;
    }
    await syncOnboarding(driver._id);

    await recordAudit(req, { action: 'driver.create', entity: 'driver', entityId: driver._id, after: { phoneNumber, ...set } });
    logDriverActivity(req, driver._id, 'admin.created', { uploads: uploadsFrom(req), fields: Object.keys(set) });
    return res.status(201).json({ message: 'Driver created', ...(await snapshot(req, driver._id)) });
  });

  // PUT /admin/drivers/:id/onboarding/:step   step = personal | licence | vehicle
  //   personal: name, email, dob, gender, address, aadharCardNumber + profileImage
  //   licence:  dlNumber + dlFrontImage, dlBackImage
  //   vehicle:  vehicleTypeId, vehicleNumber, vehicleName, ownerName, seatingCapacity,
  //             manufactureYear, insuranceExpiryMonth, insuranceExpiryYear
  //             + vehicleImages[] (≤3, replace the set), rcFrontImage, rcBackImage
  // Any step, any order, whether or not onboarding is finished. Only fields sent are changed;
  // onboarding progress is then worked out from what is on file.
  saveStep = handle('save onboarding step', async (req, res) => {
    const { step } = req.params;
    if (!ONBOARDING_STEPS.includes(step)) {
      return refuse(req, res, 404, { message: `Unknown onboarding step. Use one of: ${ONBOARDING_STEPS.join(', ')}` });
    }
    const driver = await loadDriver(req, res);
    if (!driver) return undefined;
    const body = req.body || {};
    const errors = [];
    const before = driver.toObject();

    if (step === 'personal' || step === 'licence') {
      const allowed = step === 'personal'
        ? ['name', 'email', 'dob', 'gender', 'address', 'aadharCardNumber']
        : ['dlNumber'];
      const picked = Object.fromEntries(allowed.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
      const { set, unset } = await readPersonalFields(picked, driver._id, errors);

      if (step === 'personal') {
        if (picked.name === undefined && !driver.name) errors.push({ field: 'name', message: 'Name is required' });
        const profile = urlOf(req, 'profileImage');
        if (profile) set.profileImageUrl = profile;
      } else {
        const dlError = errors.some((e) => e.field === 'dlNumber');
        if (!dlError && (unset['dlDetails.dlNumber'] || !(set['dlDetails.dlNumber'] || driver.dlDetails?.dlNumber))) {
          errors.push({ field: 'dlNumber', message: 'Driving licence number is required' });
        }
        const front = urlOf(req, 'dlFrontImage');
        const back = urlOf(req, 'dlBackImage');
        if (front) set['dlDetails.dlFrontImageUrl'] = front;
        if (back) set['dlDetails.dlBackImageUrl'] = back;
      }
      if (errors.length) return reject(req, res, errors);
      if (Object.keys(set).length || Object.keys(unset).length) {
        await Driver.updateOne({ _id: driver._id }, toUpdate(set, unset), { runValidators: true });
      }
      await syncOnboarding(driver._id);

      const after = await Driver.findById(driver._id).lean();
      const flat = (d) => ({
        name: d.name, email: d.email, dob: d.dob, gender: d.gender, address: d.address, aadharCardNumber: d.aadharCardNumber,
        profileImageUrl: d.profileImageUrl, dlNumber: d.dlDetails?.dlNumber, dlFrontImageUrl: d.dlDetails?.dlFrontImageUrl,
        dlBackImageUrl: d.dlDetails?.dlBackImageUrl, onboardingStep: d.onboardingStep,
      });
      await recordAudit(req, { action: `driver.onboarding_${step}`, entity: 'driver', entityId: driver._id, ...diffFields(flat(before), flat(after), Object.keys(flat(after))) });
      logDriverActivity(req, driver._id, 'admin.onboarding', { uploads: uploadsFrom(req), fields: Object.keys(picked), meta: { step } });
      return res.status(200).json({ message: `${step === 'personal' ? 'Personal details' : 'Driving licence'} saved`, ...(await snapshot(req, driver._id)) });
    }

    // --- vehicle ---
    const vehicle = await Vehicle.findOne({ driverId: driver._id });
    const set = await readVehicleFields(body, vehicle?._id, errors, { requireCore: !vehicle });
    const images = (req.files?.vehicleImages || []).map((f) => buildFileUrl(req, f.filename));
    if (images.length) set.vehicleImages = images.slice(0, VEHICLE_IMAGES_MAX);
    const rcFront = urlOf(req, 'rcFrontImage');
    const rcBack = urlOf(req, 'rcBackImage');
    if (rcFront) set['rcDetails.frontImageUrl'] = rcFront;
    if (rcBack) set['rcDetails.backImageUrl'] = rcBack;
    if (errors.length) return reject(req, res, errors);

    let saved;
    if (vehicle) {
      if (!Object.keys(set).length) return refuse(req, res, 400, { message: 'Nothing to change' });
      saved = await Vehicle.findByIdAndUpdate(vehicle._id, toUpdate(set), { new: true, runValidators: true });
    } else {
      // A new document cannot take dotted paths, so unflatten the few this step produces.
      const doc = { driverId: driver._id, insuranceExpiry: {}, rcDetails: {} };
      Object.entries(set).forEach(([k, v]) => {
        if (v === undefined) return;
        const [head, tail] = k.split('.');
        if (tail) doc[head][tail] = v;
        else doc[k] = v;
      });
      try {
        saved = await Vehicle.create(doc);
      } catch (error) {
        discardUploads(req);
        throw error;
      }
    }
    await syncOnboarding(driver._id);

    await recordAudit(req, {
      action: vehicle ? 'vehicle.update' : 'vehicle.create',
      entity: 'vehicle',
      entityId: saved._id,
      before: vehicle ? vehicle.toObject() : null,
      after: saved.toObject(),
    });
    logDriverActivity(req, driver._id, 'admin.onboarding', {
      uploads: uploadsFrom(req),
      fields: Object.keys(body),
      meta: { step, vehicleNumber: saved.vehicleNumber, created: !vehicle },
    });
    return res.status(vehicle ? 200 : 201).json({ message: vehicle ? 'Vehicle updated' : 'Vehicle added', ...(await snapshot(req, driver._id)) });
  });

  // POST /admin/drivers/:id/documents  multipart, any of:
  //   profileImage, dlFrontImage, dlBackImage, aadhaarFrontImage, aadhaarBackImage   (driver)
  //   rcFrontImage, rcBackImage, vehicleImages[] (added to the existing photos, ≤3)  (vehicle)
  //   otherDocument + label   — an extra labelled document, image or PDF
  // Each file replaces what is in its slot. Works at any onboarding step and any KYC status;
  // vehicle files need the vehicle to exist (add it with the vehicle step first).
  uploadDocuments = handle('upload driver documents', async (req, res) => {
    const driver = await loadDriver(req, res);
    if (!driver) return undefined;
    const files = req.files || {};
    if (!Object.keys(files).length) return badRequest(res, [{ field: 'files', message: 'Choose at least one file to upload' }]);

    const errors = [];
    const label = String(req.body?.label ?? '').trim();
    if (files.otherDocument && !label) errors.push({ field: 'label', message: 'Name the document, e.g. “Police verification”' });
    if (label.length > 80) errors.push({ field: 'label', message: 'Keep the name under 80 characters' });

    const vehicleFiles = ['rcFrontImage', 'rcBackImage', 'vehicleImages'].filter((f) => files[f]);
    const vehicle = vehicleFiles.length ? await Vehicle.findOne({ driverId: driver._id }) : null;
    if (vehicleFiles.length && !vehicle) {
      errors.push({ field: vehicleFiles[0], message: 'This driver has no vehicle yet. Add the vehicle first, then its documents.' });
    }
    const newPhotos = (files.vehicleImages || []).map((f) => buildFileUrl(req, f.filename));
    if (vehicle && newPhotos.length && (vehicle.vehicleImages?.length || 0) + newPhotos.length > VEHICLE_IMAGES_MAX) {
      errors.push({ field: 'vehicleImages', message: `A vehicle has at most ${VEHICLE_IMAGES_MAX} photos. Remove one first.` });
    }
    if (errors.length) return reject(req, res, errors);

    const driverSet = {};
    const slot = (field, target) => {
      const url = urlOf(req, field);
      if (url) driverSet[target] = url;
    };
    slot('profileImage', 'profileImageUrl');
    slot('dlFrontImage', 'dlDetails.dlFrontImageUrl');
    slot('dlBackImage', 'dlDetails.dlBackImageUrl');
    slot('aadhaarFrontImage', 'manualKyc.aadhaarFrontImageUrl');
    slot('aadhaarBackImage', 'manualKyc.aadhaarBackImageUrl');

    const driverUpdate = {};
    if (Object.keys(driverSet).length) driverUpdate.$set = driverSet;
    if (files.otherDocument) {
      const f = files.otherDocument[0];
      driverUpdate.$push = {
        documents: { label, url: buildFileUrl(req, f.filename), mimeType: f.mimetype, uploadedAt: new Date(), uploadedBy: req.admin._id },
      };
    }
    // manualKyc is undefined by default; a dotted $set into it creates it, which is what we want.
    if (Object.keys(driverUpdate).length) await Driver.updateOne({ _id: driver._id }, driverUpdate, { runValidators: true });

    if (vehicle) {
      const vSet = {};
      const rcFront = urlOf(req, 'rcFrontImage');
      const rcBack = urlOf(req, 'rcBackImage');
      if (rcFront) vSet['rcDetails.frontImageUrl'] = rcFront;
      if (rcBack) vSet['rcDetails.backImageUrl'] = rcBack;
      const vUpdate = {};
      if (Object.keys(vSet).length) vUpdate.$set = vSet;
      if (newPhotos.length) vUpdate.$push = { vehicleImages: { $each: newPhotos } };
      if (Object.keys(vUpdate).length) await Vehicle.updateOne({ _id: vehicle._id }, vUpdate);
    }

    const uploads = uploadsFrom(req);
    await recordAudit(req, {
      action: 'driver.documents_upload',
      entity: 'driver',
      entityId: driver._id,
      after: { uploads: uploads.map((u) => (u.field === 'otherDocument' ? `${u.label}: ${label}` : u.label)) },
    });
    logDriverActivity(req, driver._id, 'admin.documents', { uploads, meta: label ? { label } : null });
    return res.status(200).json({ message: `${uploads.length} document${uploads.length === 1 ? '' : 's'} uploaded`, ...(await snapshot(req, driver._id)) });
  });

  // DELETE /admin/drivers/:id/documents  { kind: 'other', documentId } | { kind: 'vehicleImage', url }
  // Removes an extra document or one vehicle photo. The fixed slots are replaced, not removed.
  removeDocument = handle('remove driver document', async (req, res) => {
    const driver = await loadDriver(req, res);
    if (!driver) return undefined;
    const { kind, documentId, url } = req.body || {};

    if (kind === 'other') {
      const doc = driver.documents?.find((d) => String(d._id) === String(documentId));
      if (!doc) return res.status(404).json({ message: 'Document not found' });
      await Driver.updateOne({ _id: driver._id }, { $pull: { documents: { _id: doc._id } } });
      await recordAudit(req, { action: 'driver.document_remove', entity: 'driver', entityId: driver._id, before: { label: doc.label, url: doc.url } });
      logDriverActivity(req, driver._id, 'admin.document_removed', { meta: { label: doc.label } });
      removeLocalFile(doc.url);
    } else if (kind === 'vehicleImage') {
      const vehicle = await Vehicle.findOne({ driverId: driver._id });
      if (!vehicle || !vehicle.vehicleImages?.includes(url)) return res.status(404).json({ message: 'Photo not found' });
      await Vehicle.updateOne({ _id: vehicle._id }, { $pull: { vehicleImages: url } });
      await recordAudit(req, { action: 'vehicle.photo_remove', entity: 'vehicle', entityId: vehicle._id, before: { url } });
      logDriverActivity(req, driver._id, 'admin.document_removed', { meta: { label: 'Vehicle photo' } });
    } else {
      return badRequest(res, [{ field: 'kind', message: "kind must be 'other' or 'vehicleImage'" }]);
    }
    return res.status(200).json({ message: 'Document removed', ...(await snapshot(req, driver._id)) });
  });
}

// Extra documents are only ever referenced by one driver, so their file can go with them.
// Vehicle photos are left on disk: older records may share a URL.
const removeLocalFile = (url) => {
  const name = path.basename(String(url || '').split('?')[0]);
  if (!name || !/^otherDocument-/.test(name)) return;
  fs.promises.unlink(path.join(UPLOAD_DIR, name)).catch(() => {});
};
