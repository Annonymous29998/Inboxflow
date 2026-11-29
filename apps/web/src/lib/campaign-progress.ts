/** One progress line for the campaign list and the queue, so both screens show the same numbers. */
export function campaignProgressMeta(input: {
  sent?: number | null;
  failed?: number | null;
  opened?: number | null;
  clicked?: number | null;
  total?: number | null;
  status?: string | null;
}): string {
  const sent = Math.max(0, Math.floor(Number(input.sent) || 0));
  const failed = Math.max(0, Math.floor(Number(input.failed) || 0));
  const opened = Math.max(0, Math.floor(Number(input.opened) || 0));
  const clicked = Math.max(0, Math.floor(Number(input.clicked) || 0));
  const total = Math.max(0, Math.floor(Number(input.total) || 0));
  const done = sent + failed;
  const progress = total > 0 ? `${Math.min(done, total)}/${total}` : String(done);
  const status = String(input.status || '').trim();
  return [progress, `${sent} sent`, `${failed} failed`, `${opened} opened`, `${clicked} clicked`, status]
    .filter(Boolean)
    .join(' · ');
}
