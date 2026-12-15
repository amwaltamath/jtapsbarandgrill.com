import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

interface FailedRecipientRow {
  address: string;
  reason: string;
  at: string | null;
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function formatTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

async function loadFailed(channel: 'email' | 'sms', campaignId: number): Promise<FailedRecipientRow[]> {
  if (!supabase) throw new Error('Supabase is not configured');
  const table = channel === 'email' ? 'email_campaign_deliveries' : 'sms_campaign_deliveries';
  const addressKey = channel === 'email' ? 'email' : 'phone';
  const pageSize = 1000;
  const rows: FailedRecipientRow[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(table)
      .select(`${addressKey}, error, updated_at`)
      .eq('campaign_id', campaignId)
      .eq('status', 'failed')
      .order('updated_at', { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as Record<string, string | null>[];
    for (const row of page) {
      rows.push({
        address: row[addressKey] || '',
        reason: row.error?.trim() || 'No error was recorded',
        at: row.updated_at,
      });
    }
    if (page.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

function downloadCsv(channel: 'email' | 'sms', campaignId: number, rows: FailedRecipientRow[]) {
  const header = channel === 'email' ? 'Email' : 'Phone';
  const lines = [
    [header, 'Reason', 'Time'].join(','),
    ...rows.map((row) => [csvCell(row.address), csvCell(row.reason), csvCell(row.at || '')].join(',')),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${channel}-campaign-${campaignId}-failed.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function FailedRecipientsPanel({
  channel,
  campaignId,
}: {
  channel: 'email' | 'sms';
  campaignId: number;
}) {
  const [rows, setRows] = useState<FailedRecipientRow[] | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setLoadError('');
    loadFailed(channel, campaignId)
      .then((loaded) => {
        if (!cancelled) setRows(loaded);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not load failures');
      });
    return () => {
      cancelled = true;
    };
  }, [channel, campaignId]);

  const addressLabel = channel === 'email' ? 'Email' : 'Phone';

  return (
    <div className="failed-recipients">
      <div className="failed-recipients-header">
        <h4>Failed recipients</h4>
        <button
          type="button"
          className="secondary-button table-button"
          disabled={!rows || rows.length === 0}
          onClick={() => rows && downloadCsv(channel, campaignId, rows)}
        >
          Export CSV
        </button>
      </div>
      {loadError && <p className="error-message">{loadError}</p>}
      {!loadError && !rows && <p>Loading failures…</p>}
      {rows && rows.length === 0 && <p>No failed recipients were recorded for this campaign.</p>}
      {rows && rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>{addressLabel}</th>
              <th>Reason</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={`${row.address}-${row.at}-${index}`}>
                <td>{row.address}</td>
                <td>{row.reason}</td>
                <td>{formatTime(row.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
