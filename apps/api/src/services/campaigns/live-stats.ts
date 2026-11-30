import { prisma } from '../../config/prisma.js';
import {
  acceptedRecipientFilter,
  headlineSentFailed,
  sumAcceptedFromCounts,
} from '../../modules/campaigns/recipient-stats.js';
import { readLifetimeStats } from '../org-lifetime-stats.js';

export type CampaignLiveStats = {
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  pendingCount: number;
  openedCount: number;
  clickedCount: number;
  bouncedCount: number;
  totalRecipients?: number;
};

/** Live stats from recipient rows + verified tracking (not stale campaign counters). */
export async function getCampaignLiveStats(
  campaignId: string,
  totalRecipients?: number,
): Promise<CampaignLiveStats> {
  const [accepted, failed, pending, bounced, openedPeople, clickedPeople, stored] = await Promise.all([
    prisma.campaignRecipient.count({ where: acceptedRecipientFilter(campaignId) }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'FAILED' } }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'QUEUED' } }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'BOUNCED' } }),
    prisma.campaignRecipient.count({ where: { campaignId, openedAt: { not: null } } }),
    prisma.campaignRecipient.count({ where: { campaignId, clickedAt: { not: null } } }),
    prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        sentCount: true,
        deliveredCount: true,
        failedCount: true,
        openedCount: true,
        clickedCount: true,
        bouncedCount: true,
        totalRecipients: true,
      },
    }),
  ]);

  const { sent, failed: failedNorm } = headlineSentFailed({
    liveSent: accepted,
    liveFailed: failed,
    liveQueued: pending,
    liveBounced: bounced,
    storedSent: stored?.sentCount ?? 0,
    storedFailed: stored?.failedCount ?? 0,
    totalRecipients: stored?.totalRecipients ?? totalRecipients,
  });

  return {
    sentCount: sent,
    deliveredCount: Math.max(sent, stored?.deliveredCount ?? 0),
    failedCount: failedNorm,
    pendingCount: pending,
    openedCount: Math.max(stored?.openedCount ?? 0, openedPeople, clickedPeople),
    clickedCount: Math.max(stored?.clickedCount ?? 0, clickedPeople),
    bouncedCount: bounced,
    totalRecipients,
  };
}

type ListStat = {
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  pendingCount: number;
  bouncedCount: number;
  openedCount: number;
  clickedCount: number;
};

/** Batch recipient counts for a campaign list (few queries total, not 7 per row). */
export async function getCampaignsListStats(campaignIds: string[]): Promise<Map<string, ListStat>> {
  const out = new Map<string, ListStat>();
  if (!campaignIds.length) return out;

  // Do not load every TrackingEvent here — that made campaign list refresh stall.
  // Unique opens/clicks on the list come from stored campaign counters (updated on send/results).
  const [byStatus, openedRows, clickedRows, storedRows] = await Promise.all([
    prisma.campaignRecipient.groupBy({
      by: ['campaignId', 'status'],
      where: { campaignId: { in: campaignIds } },
      _count: { _all: true },
    }),
    prisma.campaignRecipient.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, openedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.campaignRecipient.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, clickedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.campaign.findMany({
      where: { id: { in: campaignIds } },
      select: {
        id: true,
        sentCount: true,
        deliveredCount: true,
        failedCount: true,
        openedCount: true,
        clickedCount: true,
        bouncedCount: true,
        totalRecipients: true,
      },
    }),
  ]);

  type K = `${string}:${string}`;
  const counts = new Map<K, number>();
  for (const r of byStatus) {
    counts.set(`${r.campaignId}:${r.status}` as K, r._count._all);
  }
  const storedById = new Map(storedRows.map((c) => [c.id, c]));
  const openedById = new Map(openedRows.map((r) => [r.campaignId, r._count._all]));
  const clickedById = new Map(clickedRows.map((r) => [r.campaignId, r._count._all]));
  for (const id of campaignIds) {
    const stored = storedById.get(id);
    const liveSent = sumAcceptedFromCounts(counts, id);
    const liveFailed = counts.get(`${id}:FAILED` as K) ?? 0;
    const liveQueued = counts.get(`${id}:QUEUED` as K) ?? 0;
    const liveBounced = counts.get(`${id}:BOUNCED` as K) ?? 0;
    const liveOpened = openedById.get(id) ?? 0;
    const liveClicked = clickedById.get(id) ?? 0;
    const { sent, failed } = headlineSentFailed({
      liveSent,
      liveFailed,
      liveQueued,
      liveBounced,
      storedSent: stored?.sentCount ?? 0,
      storedFailed: stored?.failedCount ?? 0,
      totalRecipients: stored?.totalRecipients,
    });
    out.set(id, {
      sentCount: sent,
      deliveredCount: Math.max(sent, stored?.deliveredCount ?? 0),
      failedCount: failed,
      pendingCount: counts.get(`${id}:QUEUED` as K) ?? 0,
      bouncedCount: liveBounced,
      openedCount: Math.max(stored?.openedCount ?? 0, liveOpened, liveClicked),
      clickedCount: Math.max(stored?.clickedCount ?? 0, liveClicked),
    });
  }
  return out;
}

export async function getOrgLiveEngagement(organizationId: string) {
  const [agg, org] = await Promise.all([
    prisma.campaign.aggregate({
      where: {
        organizationId,
        status: { in: ['SENT', 'SENDING', 'PAUSED', 'CANCELLED', 'FAILED'] },
      },
      _sum: {
        sentCount: true,
        deliveredCount: true,
        failedCount: true,
        openedCount: true,
        clickedCount: true,
        bouncedCount: true,
        complainedCount: true,
      },
    }),
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: { sendSettings: true },
    }),
  ]);
  const lifetime = readLifetimeStats(org?.sendSettings);
  const sum = agg._sum;
  const sent = (sum.sentCount ?? 0) + lifetime.sent;
  const bounced = (sum.bouncedCount ?? 0) + lifetime.bounced;
  // ESP standard: delivered = accepted minus bounces (do not coerce to sent → 100% delivery).
  const delivered = Math.max(0, sent - bounced);

  return {
    sent,
    delivered,
    failed: (sum.failedCount ?? 0) + lifetime.failed,
    opened: (sum.openedCount ?? 0) + lifetime.opened,
    clicked: (sum.clickedCount ?? 0) + lifetime.clicked,
    bounced,
    complained: (sum.complainedCount ?? 0) + lifetime.complained,
  };
}
