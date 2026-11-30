import { prisma } from '../../config/prisma.js';
import { acceptedRecipientFilter } from '../../modules/campaigns/recipient-stats.js';
import { pgmqSend } from '../queue/pgmq-client.js';
import { usesInProcessSend } from '../../config/db-kind.js';

const STALE_MS = 5 * 60_000;

async function queuedJobsForCampaign(campaignId: string): Promise<number> {
  try {
    const rows = (await prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS n FROM pgmq."q_email-send" WHERE message->>'campaignId' = $1`,
      campaignId,
    )) as Array<{ n: number }>;
    return Number(rows[0]?.n || 0);
  } catch {
    return -1;
  }
}

async function requeueOrphans(campaignId: string): Promise<void> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { providerId: true, organizationId: true },
  });
  if (!campaign) return;
  const orphans = await prisma.campaignRecipient.findMany({
    where: { campaignId, status: 'QUEUED' },
    select: { id: true, contactId: true, contact: { select: { email: true } } },
    take: 40,
  });
  for (const row of orphans) {
    const to = row.contact?.email;
    if (!to) continue;
    await pgmqSend('email-send', {
      campaignId,
      recipientId: row.id,
      contactId: row.contactId,
      to,
      providerId: campaign.providerId,
      organizationId: campaign.organizationId,
    });
  }
}

function hasSendAddress(email?: string | null): boolean {
  return String(email || '').includes('@');
}

/** QUEUED rows with no address can never leave SMTP — mark them failed so the campaign can finish. */
export async function closeUnsendableQueued(campaignId: string): Promise<number> {
  const rows = await prisma.campaignRecipient.findMany({
    where: { campaignId, status: 'QUEUED' },
    select: { id: true, contact: { select: { email: true } } },
  });
  const badIds = rows.filter((r) => !hasSendAddress(r.contact?.email)).map((r) => r.id);
  if (!badIds.length) return 0;
  await prisma.$transaction([
    prisma.campaignRecipient.updateMany({
      where: { id: { in: badIds } },
      data: { status: 'FAILED', error: 'No email on contact', sentAt: new Date() },
    }),
    prisma.campaign.update({
      where: { id: campaignId },
      data: { failedCount: { increment: badIds.length } },
    }),
  ]);
  return badIds.length;
}

/**
 * Flip SENDING → SENT (or FAILED) once nothing is left in QUEUED.
 * Must run after both successful and failed recipients — previously a failed
 * last email returned early and the campaign badge stayed SENDING forever.
 *
 * Also re-queues leftover QUEUED rows when the send queue is empty (jobs lost),
 * so a campaign cannot sit on SENDING after the last email.
 */
export async function maybeFinalizeCampaignSend(campaignId: string): Promise<'SENT' | 'FAILED' | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { status: true },
  });
  if (!campaign || campaign.status !== 'SENDING') return null;

  await closeUnsendableQueued(campaignId);

  const [accepted, failed, bounced, pending, lastSent] = await Promise.all([
    prisma.campaignRecipient.count({ where: acceptedRecipientFilter(campaignId) }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'FAILED' } }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'BOUNCED' } }),
    prisma.campaignRecipient.count({ where: { campaignId, status: 'QUEUED' } }),
    prisma.campaignRecipient.findFirst({
      where: { campaignId, sentAt: { not: null } },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    }),
  ]);

  if (pending > 0) {
    const stale = !lastSent?.sentAt || Date.now() - lastSent.sentAt.getTime() > STALE_MS;
    if (stale) {
      if (usesInProcessSend()) return null;
      const inflight = await queuedJobsForCampaign(campaignId);
      if (inflight === 0) await requeueOrphans(campaignId);
    }
    return null;
  }
  if (accepted + failed + bounced === 0) return null;

  const nextStatus = failed > 0 && accepted === 0 && bounced === 0 ? 'FAILED' : 'SENT';
  const finishedAt = new Date();

  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: nextStatus,
      sentCount: accepted,
      failedCount: failed,
      bouncedCount: bounced,
      completedAt: finishedAt,
    },
  });

  try {
    await prisma.job.updateMany({
      where: {
        campaignId,
        type: 'CAMPAIGN_SEND',
        status: { in: ['RUNNING', 'PENDING', 'PAUSED'] },
      },
      data: {
        status: nextStatus === 'FAILED' ? 'FAILED' : 'COMPLETED',
        processed: accepted + failed + bounced,
        finishedAt,
        meta: {
          stage: 'finalized',
          sent: accepted,
          failed,
          bounced,
          pending: 0,
        },
      },
    });
  } catch {
    /* job row is cosmetic */
  }

  return nextStatus;
}
