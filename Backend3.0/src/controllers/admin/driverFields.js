import { Driver } from '../../models/driver.model.js';
import { Vehicle } from '../../models/vehicle.model.js';
import { ONBOARDING_STEPS } from '../../constants/driver.constants.js';
import { resolveVehicleType } from '../../utils/resolveVehicleType.js';

// Field rules shared by the admin's driver edit, create and onboarding endpoints, so a value the
// portal accepts in one place is accepted in all of them.

// '+91 98765-43210' → '9876543210'. Accounts store the bare 10 digits the app logs in with.
export const readPhone = (value, errors) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  const phone = digits.length > 10 && digits.startsWith('91') ? digits.slice(-10) : digits;
  if (!phone) errors.push({ field: 'phoneNumber', message: 'Phone number is required' });
  else if (!/^[6-9]\d{9}$/.test(phone)) errors.push({ field: 'phoneNumber', message: 'Enter a 10-digit Indian mobile number' });
  return phone;
};

// Personal + licence-number fields. Only keys present in `body` are read; an empty value clears
// an optional field. `driverId` is excluded from the uniqueness checks (null when creating).
// Returns { set, unset } and pushes onto `errors`.
export const readPersonalFields = async (body, driverId, errors) => {
  const set = {};
  const unset = {};
  const others = driverId ? { _id: { $ne: driverId } } : {};

  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) errors.push({ field: 'name', message: 'Name is required' });
    else if (name.length > 80) errors.push({ field: 'name', message: 'Keep the name under 80 characters' });
    else set.name = name;
  }
  if (body.email !== undefined) {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!email) unset.email = 1;
    else if (email.includes('•') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push({ field: 'email', message: 'Enter a valid email' });
    else if (await Driver.exists({ email, ...others })) errors.push({ field: 'email', message: 'Another driver already uses this email' });
    else set.email = email;
  }
  if (body.dob !== undefined) {
    if (!body.dob) unset.dob = 1;
    else {
      const dob = new Date(`${String(body.dob).slice(0, 10)}T00:00:00Z`);
      const age = (Date.now() - dob.getTime()) / (365.25 * 86400000);
      if (Number.isNaN(dob.getTime())) errors.push({ field: 'dob', message: 'Enter a real date' });
      else if (age < 18 || age > 90) errors.push({ field: 'dob', message: 'Driver must be between 18 and 90 years old' });
      else set.dob = dob;
    }
  }
  if (body.gender !== undefined) {
    if (!body.gender) unset.gender = 1;
    else if (!['male', 'female', 'other'].includes(String(body.gender).toLowerCase())) errors.push({ field: 'gender', message: 'Choose male, female or other' });
    else set.gender = String(body.gender).toLowerCase();
  }
  if (body.address !== undefined) {
    const address = String(body.address ?? '').trim();
    if (address.length > 300) errors.push({ field: 'address', message: 'Keep the address under 300 characters' });
    else set.address = address;
  }
  if (body.aadharCardNumber !== undefined) {
    const aadhaar = String(body.aadharCardNumber ?? '').replace(/\s/g, '');
    if (!aadhaar) unset.aadharCardNumber = 1;
    else if (aadhaar.includes('•') || !/^\d{12}$/.test(aadhaar)) errors.push({ field: 'aadharCardNumber', message: 'Aadhaar number is 12 digits' });
    else if (await Driver.exists({ aadharCardNumber: aadhaar, ...others })) errors.push({ field: 'aadharCardNumber', message: 'Another driver already has this Aadhaar number' });
    else set.aadharCardNumber = aadhaar;
  }
  if (body.dlNumber !== undefined) {
    const dl = String(body.dlNumber ?? '').trim().toUpperCase();
    if (!dl) unset['dlDetails.dlNumber'] = 1;
    else if (!/^[A-Z0-9 -]{6,20}$/.test(dl)) errors.push({ field: 'dlNumber', message: 'Use 6–20 letters, numbers, spaces or dashes' });
    else if (await Driver.exists({ 'dlDetails.dlNumber': dl, ...others })) errors.push({ field: 'dlNumber', message: 'Another driver already has this licence number' });
    else set['dlDetails.dlNumber'] = dl;
  }
  return { set, unset };
};

// Vehicle fields. `requireCore` when creating (type + number needed). Multipart bodies are strings.
// Returns the $set for the Vehicle (vehicleTypeId resolved to an id).
export const readVehicleFields = async (body, vehicleId, errors, { requireCore }) => {
  const set = {};
  const present = (k) => body[k] !== undefined;

  if (present('vehicleTypeId') || requireCore) {
    const type = body.vehicleTypeId ? await resolveVehicleType(body.vehicleTypeId).catch(() => null) : null;
    if (!type) errors.push({ field: 'vehicleTypeId', message: body.vehicleTypeId ? 'Vehicle type not found' : 'Vehicle type is required' });
    else set.vehicleTypeId = type._id;
  }
  if (present('vehicleNumber') || requireCore) {
    const number = String(body.vehicleNumber ?? '').replace(/\s/g, '').toUpperCase();
    if (!number) errors.push({ field: 'vehicleNumber', message: 'Vehicle number is required' });
    else if (!/^[A-Z0-9-]{4,15}$/.test(number)) errors.push({ field: 'vehicleNumber', message: 'Use 4–15 letters or numbers' });
    else if (await Vehicle.exists({ vehicleNumber: number, ...(vehicleId && { _id: { $ne: vehicleId } }) })) {
      errors.push({ field: 'vehicleNumber', message: 'Another vehicle already has this number' });
    } else set.vehicleNumber = number;
  }
  ['vehicleName', 'ownerName'].forEach((k) => {
    if (!present(k)) return;
    const v = String(body[k] ?? '').trim();
    if (v.length > 80) errors.push({ field: k, message: 'Keep it under 80 characters' });
    else set[k] = v;
  });
  const int = (k, min, max, target = k) => {
    if (!present(k)) return;
    if (body[k] === '' || body[k] === null) {
      set[target] = undefined;
      return;
    }
    const n = Number(body[k]);
    if (!Number.isInteger(n) || n < min || n > max) errors.push({ field: k, message: `Enter a whole number between ${min} and ${max}` });
    else set[target] = n;
  };
  const year = new Date().getFullYear();
  int('seatingCapacity', 1, 60);
  int('manufactureYear', 1980, year + 1);
  int('insuranceExpiryMonth', 1, 12, 'insuranceExpiry.month');
  int('insuranceExpiryYear', year - 5, year + 15, 'insuranceExpiry.year');
  return set;
};

// Splits a $set that may carry `undefined` (= clear) into $set / $unset.
export const toUpdate = (set, unset = {}) => {
  const $set = {};
  const $unset = { ...unset };
  Object.entries(set).forEach(([k, v]) => {
    if (v === undefined) $unset[k] = 1;
    else $set[k] = v;
  });
  return { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) };
};

// Recomputes onboarding from what is on file, for drivers an admin is onboarding. A step counts
// as done when its required data exists — personal: name + date of birth; licence: DL number;
// vehicle: a vehicle on record — and only consecutive steps count, the same order the app walks.
// Like the app's steps it never moves a driver backwards.
export const syncOnboarding = async (driverId) => {
  const [driver, hasVehicle] = await Promise.all([
    Driver.findById(driverId).select('name dob dlDetails onboardingStep isProfileComplete').lean(),
    Vehicle.exists({ driverId }),
  ]);
  if (!driver) return null;
  const done = [Boolean(driver.name && driver.dob), Boolean(driver.dlDetails?.dlNumber), Boolean(hasVehicle)];
  let step = 0;
  while (step < done.length && done[step]) step += 1;
  const update = { $max: { onboardingStep: step } };
  if (step === ONBOARDING_STEPS.length) update.$set = { isProfileComplete: true };
  return Driver.findByIdAndUpdate(driverId, update, { new: true });
};
