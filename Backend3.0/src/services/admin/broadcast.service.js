import { Driver } from '../../models/driver.model.js';
import { User } from '../../models/user.model.js';
import { AdminBroadcast } from '../../models/adminBroadcast.model.js';
import { FcmService } from '../fcm.service.js';
import { NotificationService } from '../notification.service.js';
import { renderNotification } from '../../notifications/templates.js';

// Custom push notifications from the admin portal: who an audience is, and sending to all of it.
//
// Unlike the ride pushes (notifications/index.js), a broadcast is AWAITED. The admin is looking at
// a "Send" button and deserves a real answer — how many phones it reached — not a fire-and-forget.

const fcm = new FcmService();
const notifications = new NotificationService();

// Tokens are read and sent in pages of this many, so "all drivers" never holds every token in
// memory at once. FcmService splits each page into FCM's own 500-token multicasts.
const PAGE = 2000;

const modelFor = (audience) => (audience === 'driver' ? Driver : User);

// '+91 98765-43210' → '9876543210'. Accounts store the bare 10 digits.
export const normalizePhone = (value) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
};

// The Mongo filter for an audience. Blocked accounts are never messaged.
export const audienceFilter = ({ audience, target, segment = {}, phones = [] }) => {
  const filter = { isBlocked: { $ne: true } };
  if (target === 'phones') filter.phoneNumber = { $in: phones };
  if (target === 'segment' && audience === 'driver') {
    if (segment.kycStatus) {
      // A driver who never started KYC has no status field at all.
      filter.kycStatus = segment.kycStatus === 'not_started' ? { $in: ['not_started', null] } : segment.kycStatus;
    }
    if (segment.profile === 'complete') filter.isProfileComplete = true;
    if (segment.profile === 'incomplete') filter.isProfileComplete = { $ne: true };
  }
  return filter;
};

const withToken = (filter) => ({ ...filter, fcmToken: { $nin: [null, ''] } });

// How many accounts match, and how many of those can actually receive a push.
export const countAudience = async (spec) => {
  const Model = modelFor(spec.audience);
  const filter = audienceFilter(spec);
  const [matched, reachable] = await Promise.all([
    Model.countDocuments(filter),
    Model.countDocuments(withToken(filter)),
  ]);
  return { matched, reachable };
};

// Phones in the list that belong to no account of this audience — shown to the admin so a typo
// doesn't silently drop someone.
export const unknownPhones = async (audience, phones) => {
  if (!phones?.length) return [];
  const found = await modelFor(audience).find({ phoneNumber: { $in: phones } }).select('phoneNumber').lean();
  const known = new Set(found.map((a) => a.phoneNumber));
  return phones.filter((p) => !known.has(p));
};

export const pushEnabled = () => fcm.isEnabled();

// Sends one broadcast to everyone it targets and records the outcome on its row.
// Resolves the updated row; never throws for a delivery failure (that is recorded instead).
export const sendBroadcast = async (broadcast) => {
  const spec = {
    audience: broadcast.audience,
    target: broadcast.target,
    segment: broadcast.segment || {},
    phones: broadcast.phones || [],
  };
  const Model = modelFor(spec.audience);
  const filter = withToken(audienceFilter(spec));
  const message = renderNotification('admin:broadcast', spec.audience, {
    title: broadcast.title,
    body: broadcast.body,
    screen: broadcast.screen,
    broadcastId: String(broadcast._id),
  });

  let successCount = 0;
  let failureCount = 0;
  let reachable = 0;

  try {
    // Paged by _id rather than skip(): a dead token pruned mid-send would shift a skip() window
    // and quietly skip someone.
    let lastId = null;
    for (;;) {
      const page = await Model.find(lastId ? { ...filter, _id: { $gt: lastId } } : filter)
        .select('_id fcmToken')
        .sort({ _id: 1 })
        .limit(PAGE)
        .lean();
      if (!page.length) break;
      lastId = page[page.length - 1]._id;
      reachable += page.length;

      const result = await fcm.sendToTokens(
        page.map((a) => a.fcmToken),
        message
      );
      successCount += result.successCount;
      failureCount += result.failureCount;
      await notifications.pruneDeadTokens(spec.audience, result.deadTokens);

      if (page.length < PAGE) break;
    }

    return AdminBroadcast.findByIdAndUpdate(
      broadcast._id,
      { $set: { reachable, successCount, failureCount, status: 'sent' } },
      { new: true }
    );
  } catch (error) {
    console.error('[admin] broadcast send failed:', error);
    return AdminBroadcast.findByIdAndUpdate(
      broadcast._id,
      { $set: { reachable, successCount, failureCount, status: 'failed', error: error.message || 'Send failed' } },
      { new: true }
    );
  }
};
