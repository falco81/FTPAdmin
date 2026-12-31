<?php
declare(strict_types=1);
require dirname(__DIR__) . '/src/lib.php';
require dirname(__DIR__) . '/src/samba.php';
require dirname(__DIR__) . '/src/update.php';
require dirname(__DIR__) . '/src/backup.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function reply(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);
    exit;
}

try {
    if (($_SERVER['HTTPS'] ?? '') !== 'on') {
        throw new ApiError('https_required', 403);
    }
    $site = $_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin';
    // Files of backups go through as they are, everything else is JSON.
    $get = $_SERVER['REQUEST_METHOD'] === 'GET' && is_string($_GET['file'] ?? null);
    $part = $_SERVER['REQUEST_METHOD'] === 'POST' && is_string($_GET['part'] ?? null) && is_string($_GET['offset'] ?? null) && ($_SERVER['CONTENT_TYPE'] ?? '') === 'application/octet-stream';
    if (($get || $part) && $site === 'same-origin') {
        start_session();
        touch_session(false);
        if (!isset($_SESSION['id'])) {
            throw new ApiError('session_expired', 401);
        }
        if ($get) {
            backup_download($_GET['file']);
        }
        if (!hash_equals($_SESSION['csrf'], (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
            throw new ApiError('session_expired', 401);
        }
        reply(backup_part($_GET['part'], $_GET['offset']));
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || $site !== 'same-origin'
        || !str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/json')) {
        throw new ApiError('bad_request', 400);
    }
    $raw = file_get_contents('php://input', false, null, 0, 65536);
    $in = json_decode($raw ?: '', true, 8);
    if (!is_array($in) || !is_string($in['action'] ?? null)) {
        throw new ApiError('bad_request', 400);
    }
    $action = $in['action'];

    start_session();
    touch_session(($in['background'] ?? false) === true);
    $signedIn = isset($_SESSION['id']);

    if ($action === 'session') {
        reply(['csrf' => $_SESSION['csrf'], 'admin' => $_SESSION['name'] ?? null, 'base' => $signedIn ? config()['base_dir'] : null, 'samba' => $signedIn && samba_available()]);
    }
    if (!hash_equals($_SESSION['csrf'], (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
        throw new ApiError('session_expired', 401);
    }
    if ($action === 'login') {
        login(trim(text_field($in, 'name')), text_field($in, 'password'));
        reply(['csrf' => $_SESSION['csrf'], 'admin' => $_SESSION['name'], 'base' => config()['base_dir'], 'samba' => samba_available()]);
    }
    if (!$signedIn) {
        throw new ApiError('session_expired', 401);
    }

    switch ($action) {
        case 'logout':
            audit('logout');
            $_SESSION = [];
            session_regenerate_id(true);
            $_SESSION['csrf'] = bin2hex(random_bytes(32));
            reply(['csrf' => $_SESSION['csrf']]);
        case 'accounts':
            session_write_close();
            reply(['accounts' => accounts(), 'storage' => storage(), 'online' => array_values(array_unique(array_column(sessions() ?? [], 'account')))]);
        case 'account_save':
            save_account($in);
            reply(['ok' => true]);
        case 'account_toggle':
            toggle_account(text_field($in, 'name'), ($in['enabled'] ?? null) === true);
            reply(['ok' => true]);
        case 'account_delete':
            delete_account(text_field($in, 'name'));
            reply(['ok' => true]);
        case 'activity':
            session_write_close();
            reply(['sessions' => sessions(), 'transfers' => transfers()]);
        case 'audit':
            $rows = q('SELECT UNIX_TIMESTAMP(at) AS at, admin, ip, action, target, detail FROM ftpadmin.audit ORDER BY id DESC LIMIT 200')->fetchAll();
            reply(['entries' => array_map(fn ($r) => ['at' => (int) $r['at'], 'detail' => json_decode($r['detail'], true)] + $r, $rows)]);
        case 'password':
            change_own_password(text_field($in, 'current'), text_field($in, 'new'));
            reply(['ok' => true]);
        default:
            if (str_starts_with($action, 'smb_')) {
                reply(samba_action(substr($action, 4), $in));
            }
            if (str_starts_with($action, 'update_')) {
                reply(update_action(substr($action, 7), $in));
            }
            if (str_starts_with($action, 'backup_')) {
                reply(backup_action(substr($action, 7), $in));
            }
            throw new ApiError('bad_request', 400);
    }
} catch (ApiError $e) {
    reply(['error' => $e->key, 'field' => $e->field, 'detail' => $e->detail], $e->status);
} catch (Throwable $e) {
    error_log('ftpadmin: ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . basename($e->getFile()) . ':' . $e->getLine());
    reply(['error' => 'server_error'], 500);
}
