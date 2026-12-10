import { useState } from 'react';
import { CloudDownload, RefreshCw } from 'lucide-react';
import type { NativeAction, NativeStatus, NativeUpdateMode } from '../lib/nativeApps';

interface Props {
  status: NativeStatus;
  disabled: boolean;
  starting: boolean;
  onAction: (action: NativeAction, appId: string) => Promise<boolean>;
  onPolicy: (mode: NativeUpdateMode) => Promise<boolean>;
}

export default function NativeUpdatesPanel({ status, disabled, starting, onAction, onPolicy }: Props) {
  const [draft, setDraft] = useState<NativeUpdateMode | null>(null);
  const [confirm, setConfirm] = useState<{ action: 'update' | 'update-all'; appId: string; name: string } | 'automatic' | null>(null);
  if (!status.capabilities?.includes('flatpak-updates-v1') || !status.updates || !status.updatePolicy) {
    return <p className="nova-card p-4 text-[11px] text-muted">App updates require a newer NOVA desktop bridge. The current service can still manage its supported install/open/remove actions.</p>;
  }
  const { updates, updatePolicy } = status;
  const mode = draft ?? updatePolicy.mode;
  const ids = [...new Set(updates.refs.map((entry) => entry.appId))];
  const fresh = updates.checkedAt !== null && !updates.stale && !updates.error;
  const policyDisabled = starting || !status.available;

  const savePolicy = async () => {
    if (mode === 'update' && updatePolicy.mode !== 'update') { setConfirm('automatic'); return; }
    if (await onPolicy(mode)) { setDraft(null); setConfirm(null); }
  };

  const accept = async () => {
    if (confirm === 'automatic') {
      if (await onPolicy('update')) { setDraft(null); setConfirm(null); }
    } else if (confirm && await onAction(confirm.action, confirm.appId)) setConfirm(null);
  };

  return <section className="nova-card space-y-3 p-4" aria-label="Flatpak app updates">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-xs font-semibold text-ink/80">Flatpak app updates</h3>
      <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" disabled={disabled} onClick={() => void onAction('check-updates', 'catalog')}><RefreshCw size={12} />Check for app updates</button>
    </div>
    <p className="text-[10px] leading-5 text-muted">Only installed Flathub apps in NOVA’s catalog are checked or updated. Required runtimes may also download. No Ubuntu packages, Firefox, or NOVA interface updates are included.</p>
    <p className="text-[11px] text-ink/70" role="status">{updates.error ? 'The last update check failed. Previous results may be out of date.'
      : updates.checkedAt === null ? 'App updates have not been checked in this session.'
        : !fresh ? 'Update results need refreshing. Check again before applying updates.'
          : ids.length ? `${ids.length} catalog app update${ids.length === 1 ? '' : 's'} available.` : 'No updates found for installed catalog apps at the last check.'}</p>
    {updates.checkedAt !== null && <p className="text-[10px] text-muted">Last successful check: {new Date(updates.checkedAt * 1000).toLocaleString()}</p>}
    {updates.error && <p className="text-[10px] text-amber-200">{updates.error}</p>}
    {ids.length > 0 && <div className="space-y-2">
      {ids.map((id) => {
        const app = status.apps.find((item) => item.id === id);
        return <div key={id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ink/[0.03] p-2">
          <span className="text-[11px] text-ink/75">{app?.name ?? id}</span>
          <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" disabled={disabled || !fresh || !app?.installed || !app.managed} onClick={() => setConfirm({ action: 'update', appId: id, name: app?.name ?? id })}>Update {app?.name ?? id}</button>
        </div>;
      })}
      <button className="nova-button h-8 min-h-8 text-[10px]" disabled={disabled || !fresh} onClick={() => setConfirm({ action: 'update-all', appId: 'catalog', name: 'all installed catalog apps' })}><CloudDownload size={12} />Update all catalog apps</button>
    </div>}

    <div className="border-t border-ink/[0.07] pt-3">
      <label className="block text-[11px] font-medium text-ink/75" htmlFor="native-update-mode">Automatic Flatpak updates</label>
      <select id="native-update-mode" className="nova-input mt-2" value={mode} disabled={policyDisabled} onChange={(event) => { setDraft(event.target.value as NativeUpdateMode); setConfirm(null); }}>
        <option value="off">Off — manual checks and updates only</option>
        <option value="check">Check daily — never install automatically</option>
        <option value="update">Check and install daily — explicit opt-in</option>
      </select>
      <p className="mt-2 text-[10px] leading-5 text-muted">Saved on this Linux user account, not in browser storage. The session service runs the schedule even with App Center closed. It waits at least 60 seconds after session startup and 24 hours after an update-check attempt, including a failed one. No catch-up runs while the machine is off.</p>
      <p className="mt-1 text-[10px] leading-5 text-muted">Turning this off prevents future automatic work; an active Flatpak transaction is not cancelled. Running apps are not restarted. Normal live sessions lose this preference on reboot unless /home is persistent.</p>
      {updatePolicy.error && <p className="mt-2 text-[10px] text-amber-200">{updatePolicy.error}</p>}
      <button className="nova-button nova-button-secondary mt-3 h-8 min-h-8 text-[10px]" disabled={policyDisabled || (mode === updatePolicy.mode && !updatePolicy.error)} onClick={() => void savePolicy()}>Save update preference</button>
    </div>

    {confirm && <section className="rounded-xl border border-amber-300/20 p-3" aria-label="Confirm app updates">
      <h4 className="text-xs font-semibold text-ink/80">{confirm === 'automatic' ? 'Enable automatic app updates?' : `Update ${confirm.name}?`}</h4>
      <p className="mt-2 text-[11px] leading-5 text-muted">{confirm === 'automatic'
        ? 'This allows the desktop service to check and install updates to installed catalog apps without asking each time, including when this panel is closed. Downloads may be large or use a metered connection. Updates may change app permissions. Only enable this if you trust these apps and accept future updates.'
        : 'The service will check again and update the selected installed catalog apps from signed Flathub. Downloads may be large and may include required runtimes. New updates since the last check may be included. App permissions may change; user data is not deliberately deleted. Running apps pick up changes on their next launch.'}</p>
      <div className="mt-3 flex gap-2">
        <button className="nova-button h-8 min-h-8 text-[10px]" disabled={confirm === 'automatic' ? policyDisabled : disabled} onClick={() => void accept()}>{confirm === 'automatic' ? 'Enable automatic updates' : 'Confirm app update'}</button>
        <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" disabled={starting} onClick={() => setConfirm(null)}>Cancel</button>
      </div>
    </section>}
  </section>;
}
