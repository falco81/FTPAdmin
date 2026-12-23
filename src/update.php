<?php
declare(strict_types=1);

/*
 * Live updates run through one root helper (libexec/update-helper). It downloads releases
 * from GitHub, verifies their signatures and installs them; nothing here is trusted by it.
 */

function update_action(string $action, array $in): array
{
    if (empty(config()['cmd_update']) || !in_array($action, ['status', 'check', 'install', 'source'], true)) {
        throw new ApiError('bad_request', 400);
    }
    session_write_close(); // downloading may be slow, other requests need not wait
    $request = ['action' => $action, 'by' => $_SESSION['name']];
    if ($action === 'install') {
        $request['version'] = text_field($in, 'version');
    }
    if ($action === 'source') {
        $request['url'] = text_field($in, 'url');
    }
    $out = run_helper(config()['cmd_update'], $request, 'upd_failed');
    if ($action === 'install') {
        audit('update', $out['to'], ['from' => $out['from']]);
    }
    if ($action === 'source' && $out['changed']) {
        audit('update_source', $out['url']);
    }
    return $out;
}
