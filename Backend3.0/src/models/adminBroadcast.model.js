import mongoose from 'mongoose';
import {
  BROADCAST_AUDIENCES,
  BROADCAST_BODY_MAX,
  BROADCAST_TARGETS,
  BROADCAST_TITLE_MAX,
} from '../constants/admin.constants.js';
import { KYC_STATUSES } from '../constants/driver.constants.js';

// One custom push notification an admin sent from the portal, and how it landed. The history
// page reads these; the audit log keeps its own, shorter, record of who sent what.
const adminBroadcastSchema = new mongoose.Schema(
  {
    audience: { type: String, enum: BROADCAST_AUDIENCES, required: true },
    target: { type: String, enum: BROADCAST_TARGETS, required: true },
    // Only for target 'segment' (drivers). Each key narrows the audience; absent keys don't.
    segment: {
      kycStatus: { type: String, enum: KYC_STATUSES },
      profile: { type: String, enum: ['complete', 'incomplete'] },
    },
    // Only for target 'phones': the 10-digit numbers it was addressed to.
    phones: { type: [String], default: undefined },
    title: { type: String, required: true, trim: true, maxlength: BROADCAST_TITLE_MAX },
    body: { type: String, required: true, trim: true, maxlength: BROADCAST_BODY_MAX },
    screen: { type: String, default: '' },

    // Accounts the target matched, and how many of them have a device to send to.
    matched: { type: Number, default: 0 },
    reachable: { type: Number, default: 0 },
    successCount: { type: Number, default: 0 },
    failureCount: { type: Number, default: 0 },
    status: { type: String, enum: ['sending', 'sent', 'failed'], default: 'sending' },
    error: { type: String, default: '' },

    adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  },
  { timestamps: true }
);

adminBroadcastSchema.index({ createdAt: -1 });

export const AdminBroadcast = mongoose.model('AdminBroadcast', adminBroadcastSchema);
