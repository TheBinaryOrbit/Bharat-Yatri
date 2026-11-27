import { AdminBroadcast } from '../../models/adminBroadcast.model.js';
import {
  BROADCAST_AUDIENCES,
  BROADCAST_BODY_MAX,
  BROADCAST_MAX_PHONES,
  BROADCAST_TARGETS,
  BROADCAST_TITLE_MAX,
} from '../../constants/admin.constants.js';
import { KYC_STATUSES } from '../../constants/driver.constants.js';
import { NOTIFICATION_SCREENS } from '../../constants/notification.constants.js';
import { recordAudit } from '../../services/admin/audit.service.js';
import {
  countAudience,
  normalizePhone,
  pushEnabled,
  sendBroadcast,
  unknownPhones,
} from '../../services/admin/broadcast.service.js';
import { badRequest, handle, listResponse, pageParams } from './helpers.js';

// Screens a broadcast may open on tap, per audience. Anything else is refused.
const SCREENS = {
  driver: [NOTIFICATION_SCREENS.HOME, NOTIFICATION_SCREENS.DRIVER_KYC, NOTIFICATION_SCREENS.DRIVER_RIDE_REQUESTS, NOTIFICATION_SCREENS.DRIVER_RIDE_HISTORY],
  user: [NOTIFICATION_SCREENS.HOME, NOTIFICATION_SCREENS.USER_RIDE_HISTORY],
};

// Who a request is addressed to — shared by preview and send, so both agree exactly.
const readAudience = (body, errors) => {
  const audience = body?.audience;
  const target = body?.target;
  if (!BROADCAST_AUDIENCES.includes(audience)) errors.push({ field: 'audience', message: 'Choose drivers or customers' });
  if (!BROADCAST_TARGETS.includes(target)) errors.push({ field: 'target', message: `Choose one of: ${BROADCAST_TARGETS.join(', ')}` });

  const segment = {};
  if (target === 'segment') {
    if (audience !== 'driver') errors.push({ field: 'target', message: 'Segments are only available for drivers' });
    const { kycStatus, profile } = body?.segment || {};
    if (kycStatus) {
      if (KYC_STATUSES.includes(kycStatus)) segment.kycStatus = kycStatus;
      else errors.push({ field: 'segment.kycStatus', message: 'Unknown KYC status' });
    }
    if (profile) {
      if (['complete', 'incomplete'].includes(profile)) segment.profile = profile;
      else errors.push({ field: 'segment.profile', message: 'Unknown profile state' });
    }
  }

  let phones = [];
  if (target === 'phones') {
    const raw = Array.isArray(body?.phones) ? body.phones : String(body?.phones ?? '').split(/[\s,;]+/);
    const cleaned = raw.map((p) => String(p).trim()).filter(Boolean);
    const invalid = cleaned.filter((p) => !normalizePhone(p));
    phones = [...new Set(cleaned.map(normalizePhone).filter(Boolean))];
    if (invalid.length) errors.push({ field: 'phones', message: `Not a phone number: ${invalid.slice(0, 5).join(', ')}` });
    if (!phones.length) errors.push({ field: 'phones', message: 'Add at least one phone number' });
    if (phones.length > BROADCAST_MAX_PHONES) errors.push({ field: 'phones', message: `At most ${BROADCAST_MAX_PHONES} numbers at once` });
  }

  return { audience, target, segment, phones };
};

const readMessage = (body, audience, errors) => {
  const title = String(body?.title ?? '').trim();
  const text = String(body?.body ?? '').trim();
  const screen = String(body?.screen ?? '').trim() || NOTIFICATION_SCREENS.HOME;
  if (!title) errors.push({ field: 'title', message: 'A title is required' });
  if (title.length > BROADCAST_TITLE_MAX) errors.push({ field: 'title', message: `Keep the title under ${BROADCAST_TITLE_MAX} characters` });
  if (!text) errors.push({ field: 'body', message: 'A message is required' });
  if (text.length > BROADCAST_BODY_MAX) errors.push({ field: 'body', message: `Keep the message under ${BROADCAST_BODY_MAX} characters` });
  if (SCREENS[audience] && !SCREENS[audience].includes(screen)) errors.push({ field: 'screen', message: 'Unknown screen' });
  return { title, body: text, screen };
};

export class NotificationsController {
  // POST /admin/notifications/preview  { audience, target, segment?, phones? }
  // How many accounts the audience matches and how many have a phone to send to — before sending.
  preview = handle('count recipients', async (req, res) => {
    const errors = [];
    const spec = readAudience(req.body, errors);
    if (errors.length) return badRequest(res, errors);

    const [counts, unknown] = await Promise.all([
      countAudience(spec),
      spec.target === 'phones' ? unknownPhones(spec.audience, spec.phones) : [],
    ]);
    return res.status(200).json({ ...counts, unknownPhones: unknown, pushEnabled: pushEnabled() });
  });

  // POST /admin/notifications/send  { audience, target, segment?, phones?, title, body, screen? }
  send = handle('send notification', async (req, res) => {
    const errors = [];
    const spec = readAudience(req.body, errors);
    const message = readMessage(req.body, spec.audience, errors);
    if (errors.length) return badRequest(res, errors);

    if (!pushEnabled()) {
      return res.status(503).json({ message: 'Push notifications are not configured on this server (Firebase credentials missing).' });
    }

    const { matched, reachable } = await countAudience(spec);
    if (!reachable) {
      return res.status(409).json({
        message: matched
          ? `None of the ${matched} matching accounts has the app signed in on a phone, so there is nobody to send to.`
          : 'No accounts match this audience.',
        matched,
        reachable,
      });
    }

    const row = await AdminBroadcast.create({
      ...spec,
      phones: spec.target === 'phones' ? spec.phones : undefined,
      segment: spec.target === 'segment' ? spec.segment : undefined,
      ...message,
      matched,
      reachable,
      adminId: req.admin._id,
    });

    const sent = await sendBroadcast(row);

    await recordAudit(req, {
      action: 'notification.broadcast',
      entity: 'broadcast',
      entityId: row._id,
      after: {
        audience: spec.audience,
        target: spec.target,
        ...(spec.target === 'segment' && { segment: spec.segment }),
        ...(spec.target === 'phones' && { phones: spec.phones.length }),
        title: message.title,
        matched,
        successCount: sent?.successCount ?? 0,
        failureCount: sent?.failureCount ?? 0,
      },
    });

    if (sent?.status === 'failed') {
      return res.status(502).json({ message: `Sending failed: ${sent.error}`, broadcast: sent });
    }
    return res.status(200).json({
      message: `Sent to ${sent.successCount.toLocaleString('en-IN')} phone${sent.successCount === 1 ? '' : 's'}${
        sent.failureCount ? ` · ${sent.failureCount.toLocaleString('en-IN')} failed` : ''
      }`,
      broadcast: sent,
    });
  });

  // GET /admin/notifications?audience — what has been sent, newest first
  list = handle('load sent notifications', async (req, res) => {
    const { page, limit, skip } = pageParams(req.query);
    const filter = {};
    if (BROADCAST_AUDIENCES.includes(req.query.audience)) filter.audience = req.query.audience;
    const [rows, total] = await Promise.all([
      AdminBroadcast.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('adminId', 'name email').lean(),
      AdminBroadcast.countDocuments(filter),
    ]);
    return listResponse(res, { data: rows, total, page, limit });
  });
}
