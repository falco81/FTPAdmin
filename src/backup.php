<?php
declare(strict_types=1);

/*
 * Backups run through one root helper (libexec/backup-helper). It keeps the places, their
 * passwords and the schedule where this application cannot read them; nothing here is trusted by it.
 */

const BACKUP_ACTIONS = ['status', 'job', 'settings', 'password', 'save', 'switch', 'delete', 'try', 'host_trust', 'host_forget',
    'key_new', 'key_own', 'key_get', 'key_forget', 'cert_new', 'cert_own', 'cert_forget', 'list', 'remove', 'guide', 'forget',
    'run', 'check', 'make', 'fetch', 'upload', 'look', 'restore'];

function backup_action(string $action, array $in): array
{
    if (empty(config()['cmd_backup']) || !in_array($action, BACKUP_ACTIONS, true)) {
        throw new ApiError('bad_request', 400);
    }
    session_write_close(); // a place may answer slowly, other requests need not wait
    unset($in['background']);
    $out = run_helper(config()['cmd_backup'], ['action' => $action, 'by' => $_SESSION['name']] + $in, 'bak_failed');
    if (isset($out['audit'])) {
        audit($out['audit'][0], (string) $out['audit'][1]);
        unset($out['audit']);
    }
    return $out;
}

/** Starts the helper with a request on the first line. The rest of both pipes carries a file. */
function backup_stream(array $request): array
{
    if (empty(config()['cmd_backup'])) {
        throw new ApiError('bad_request', 400);
    }
    $p = proc_open(config()['cmd_backup'], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, '/', ['LC_ALL' => 'C.UTF-8', 'PATH' => '/usr/sbin:/usr/bin']);
    if (!is_resource($p)) {
        throw new ApiError('bak_failed', 500);
    }
    fwrite($pipes[0], json_encode($request + ['by' => $_SESSION['name']], JSON_THROW_ON_ERROR) . "\n");
    return [$p, $pipes];
}

function backup_answer($pipe): array
{
    $out = json_decode((string) fgets($pipe), true);
    if (!is_array($out)) {
        throw new ApiError('bak_failed', 500);
    }
    if (isset($out['error'])) {
        throw new ApiError((string) $out['error'], (int) ($out['status'] ?? 500), $out['field'] ?? null, (string) ($out['detail'] ?? ''));
    }
    return $out;
}

/** One part of an uploaded file: api.php?part=TOKEN&offset=N with the bytes as the body. */
function backup_part(string $token, string $offset): array
{
    session_write_close();
    set_time_limit(0);
    [$p, $pipes] = backup_stream(['action' => 'upload', 'token' => $token, 'offset' => ctype_digit($offset) && strlen($offset) < 16 ? (int) $offset : -1]);
    $in = fopen('php://input', 'rb');
    while (!feof($in)) {
        $block = fread($in, 262144);
        if ($block === false || ($block !== '' && @fwrite($pipes[0], $block) === false)) {
            break;
        }
    }
    fclose($pipes[0]);
    try {
        return backup_answer($pipes[1]);
    } finally {
        fclose($pipes[1]);
        proc_close($p);
    }
}

/** A prepared backup: api.php?file=TOKEN */
function backup_download(string $token): never
{
    session_write_close();
    set_time_limit(0);
    [$p, $pipes] = backup_stream(['action' => 'download', 'token' => $token]);
    fclose($pipes[0]);
    $out = backup_answer($pipes[1]);
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="' . preg_replace('/[^A-Za-z0-9._-]/', '_', $out['name']) . '"');
    header('Content-Length: ' . (int) $out['size']);
    while (!feof($pipes[1]) && !connection_aborted()) {
        echo fread($pipes[1], 262144);
        flush();
    }
    fclose($pipes[1]);
    proc_close($p); // kept until here, the helper ends when its handle is gone
    exit;
}
