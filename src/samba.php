<?php
declare(strict_types=1);

/*
 * Samba runs through one root helper (libexec/samba-helper). It receives JSON on standard
 * input, so names and passwords never appear in the process list, and it checks every value itself.
 */

const SAMBA_READ = ['shares', 'people', 'connections', 'server', 'backup_diff', 'log'];
const SAMBA_WRITE = ['share_save', 'share_toggle', 'share_delete', 'user_save', 'user_toggle', 'user_delete',
    'group_create', 'group_delete', 'disconnect', 'settings_save', 'service', 'backup_restore'];

function samba_available(): bool
{
    return !empty(config()['cmd_samba']);
}

function samba_action(string $action, array $in): array
{
    $write = in_array($action, SAMBA_WRITE, true);
    if (!samba_available() || (!$write && !in_array($action, SAMBA_READ, true))) {
        throw new ApiError('bad_request', 400);
    }
    if (!$write) {
        session_write_close(); // reading may be slow, other requests need not wait
    }
    unset($in['background']);
    $raw = run_fixed(config()['cmd_samba'], json_encode(['action' => $action, 'by' => $_SESSION['name']] + $in, JSON_THROW_ON_ERROR));
    $out = json_decode($raw ?? '', true);
    if (!is_array($out)) {
        throw new ApiError('smb_failed', 500);
    }
    if (isset($out['error'])) {
        throw new ApiError((string) $out['error'], (int) ($out['status'] ?? 500), $out['field'] ?? null);
    }
    if ($write) {
        samba_audit($action, $in, $out);
    }
    return $out;
}

function samba_audit(string $action, array $in, array $out): void
{
    $name = is_string($in['name'] ?? null) ? trim($in['name']) : '';
    $changed = array_values(array_filter($out['changed'] ?? [], 'is_string'));
    switch ($action) {
        case 'share_save':
        case 'user_save':
            $what = $action === 'share_save' ? 'smb_share' : 'smb_user';
            if (($in['create'] ?? false) === true) {
                audit($what . '_create', $name);
            } elseif ($changed) {
                audit($what . '_update', $name, ['fields' => array_map(fn ($f) => 'smb_' . $f, $changed)]);
            }
            return;
        case 'share_toggle':
        case 'user_toggle':
            audit('smb_' . substr($action, 0, -6) . (($in['enabled'] ?? false) === true ? 'enable' : 'disable'), $name);
            return;
        case 'settings_save':
            if ($changed) {
                audit('smb_settings', '', ['fields' => array_map(fn ($f) => 'smb_' . $f, $changed)]);
            }
            return;
        case 'disconnect':
            audit('smb_disconnect', (string) ($out['user'] ?? ''));
            return;
        case 'service':
            audit('smb_service_' . $in['do']);
            return;
        case 'backup_restore':
            audit('smb_restore', (string) $in['id']);
            return;
        default:
            audit('smb_' . $action, $name);
    }
}
