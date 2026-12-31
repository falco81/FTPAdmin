<?php
declare(strict_types=1);

const IDLE_LIMIT = 1800;       // 30 min without activity
const ABSOLUTE_LIMIT = 43200;  // 12 h in total
const WINDOW = 900;            // window for counting attempts
const MAX_PER_IP = 5;
const MAX_PER_NAME = 30;
const HASH_ROUNDS = 200000;

final class ApiError extends RuntimeException
{
    public function __construct(public readonly string $key, public readonly int $status = 400, public readonly ?string $field = null, public readonly string $detail = '')
    {
        parent::__construct($key);
    }
}

function config(): array
{
    static $c = null;
    return $c ??= require '/etc/ftpadmin/config.php';
}

function db(): PDO
{
    static $db = null;
    if ($db === null) {
        $c = config();
        $db = new PDO("mysql:unix_socket={$c['db_socket']};charset=utf8mb4", $c['db_user'], $c['db_password'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    }
    return $db;
}

function q(string $sql, array $args = []): PDOStatement
{
    $s = db()->prepare($sql);
    $s->execute($args);
    return $s;
}

function client_ip(): string
{
    return substr($_SERVER['REMOTE_ADDR'] ?? '', 0, 45);
}

function audit(string $action, string $target = '', array $detail = [], ?string $admin = null): void
{
    q('INSERT INTO ftpadmin.audit (admin, ip, action, target, detail) VALUES (?,?,?,?,?)', [
        $admin ?? ($_SESSION['name'] ?? ''), client_ip(), $action, mb_substr($target, 0, 64),
        json_encode($detail, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR),
    ]);
}

/* ---------- sign-in ---------- */

function start_session(): void
{
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.gc_maxlifetime', (string) ABSOLUTE_LIMIT);
    session_name('__Secure-ftpadmin');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/admin/', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
    session_start();
    $now = time();
    if (isset($_SESSION['id'])) {
        $row = q('SELECT name, password_hash FROM ftpadmin.admins WHERE id = ?', [$_SESSION['id']])->fetch();
        $ok = $row
            && $now - $_SESSION['seen'] <= IDLE_LIMIT
            && $now - $_SESSION['since'] <= ABSOLUTE_LIMIT
            && hash_equals($_SESSION['fp'], hash('sha256', $row['password_hash']));
        if (!$ok) {
            $_SESSION = [];
            session_regenerate_id(true);
        }
    }
    $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
}

/** Background polling does not extend the session. */
function touch_session(bool $background): void
{
    if (isset($_SESSION['id']) && !$background) {
        $_SESSION['seen'] = time();
    }
}

function login(string $name, string $password): void
{
    $ip = client_ip();
    q('DELETE FROM ftpadmin.login_attempts WHERE at < NOW() - INTERVAL 1 DAY');
    // Recorded before verification, so parallel requests cannot slip past the limit.
    q('INSERT INTO ftpadmin.login_attempts (ip, name) VALUES (?, ?)', [$ip, mb_substr($name, 0, 32)]);
    $byIp = (int) q('SELECT COUNT(*) FROM ftpadmin.login_attempts WHERE ip = ? AND at > NOW() - INTERVAL ' . WINDOW . ' SECOND', [$ip])->fetchColumn();
    $byName = (int) q('SELECT COUNT(*) FROM ftpadmin.login_attempts WHERE name = ? AND at > NOW() - INTERVAL ' . WINDOW . ' SECOND', [mb_substr($name, 0, 32)])->fetchColumn();
    if ($byIp > MAX_PER_IP || $byName > MAX_PER_NAME) {
        if ($byIp === MAX_PER_IP + 1) {
            audit('login_blocked', $name, [], '');
        }
        throw new ApiError('too_many_attempts', 429);
    }
    $row = q('SELECT id, name, password_hash FROM ftpadmin.admins WHERE name = ?', [$name])->fetch();
    // An unknown name takes as long as a wrong password.
    $hash = $row['password_hash'] ?? '$2y$12$TcJJfSmVEOMqZEJlOEv7SOLq/iHCD5yKd52ZGAvWnb/aqF9KNrDpa';
    $valid = strlen($password) <= 72 && password_verify($password, $hash);
    if (!$row || !$valid) {
        audit('login_failed', $name, [], '');
        throw new ApiError('bad_login', 401);
    }
    q('DELETE FROM ftpadmin.login_attempts WHERE ip = ?', [$ip]);
    session_regenerate_id(true);
    $_SESSION = [
        'id' => (int) $row['id'], 'name' => $row['name'], 'since' => time(), 'seen' => time(),
        'fp' => hash('sha256', $row['password_hash']), 'csrf' => bin2hex(random_bytes(32)),
    ];
    audit('login');
}

function check_admin_password(string $p): void
{
    if (mb_strlen($p) < 12) {
        throw new ApiError('admin_password_short', 422, 'new');
    }
    if (strlen($p) > 72 || preg_match('/[\x00-\x1f\x7f]/', $p)) {
        throw new ApiError('password_invalid', 422, 'new');
    }
}

function hash_admin_password(string $p): string
{
    return password_hash($p, PASSWORD_BCRYPT, ['cost' => 12]);
}

function change_own_password(string $current, string $new): void
{
    $ip = client_ip();
    q('INSERT INTO ftpadmin.login_attempts (ip, name) VALUES (?, ?)', [$ip, $_SESSION['name']]);
    if ((int) q('SELECT COUNT(*) FROM ftpadmin.login_attempts WHERE ip = ? AND at > NOW() - INTERVAL ' . WINDOW . ' SECOND', [$ip])->fetchColumn() > MAX_PER_IP) {
        throw new ApiError('too_many_attempts', 429);
    }
    $hash = (string) q('SELECT password_hash FROM ftpadmin.admins WHERE id = ?', [$_SESSION['id']])->fetchColumn();
    if (strlen($current) > 72 || !password_verify($current, $hash)) {
        throw new ApiError('current_password_wrong', 422, 'current');
    }
    check_admin_password($new);
    $newHash = hash_admin_password($new);
    q('UPDATE ftpadmin.admins SET password_hash = ? WHERE id = ?', [$newHash, $_SESSION['id']]);
    q('DELETE FROM ftpadmin.login_attempts WHERE ip = ?', [$ip]);
    session_regenerate_id(true);
    $_SESSION['fp'] = hash('sha256', $newHash); // this ends every other session
    audit('admin_password', $_SESSION['name']);
}

/* ---------- FTP accounts ---------- */

function accounts(): array
{
    $rows = q('SELECT User, status, Password, Dir, ULBandwidth, DLBandwidth, comment, ipaccess, QuotaSize, QuotaFiles FROM pureftpd.ftpd ORDER BY User')->fetchAll();
    return array_map(fn (array $r): array => [
        'name' => $r['User'],
        'enabled' => $r['status'] === '1',
        'dir' => $r['Dir'],
        'up' => (int) $r['ULBandwidth'],
        'down' => (int) $r['DLBandwidth'],
        'note' => $r['comment'],
        'ip' => str_replace('%', '*', $r['ipaccess']),
        'quotaMb' => (int) $r['QuotaSize'],
        'quotaFiles' => (int) $r['QuotaFiles'],
        // Accounts must use crypt(3) SHA-512; pure-ftpd 1.0.50+ rejects MD5.
        'passwordOk' => str_starts_with($r['Password'], '$6$'),
    ], $rows);
}

function account(string $name): array
{
    $r = q('SELECT * FROM pureftpd.ftpd WHERE User = ?', [$name])->fetch();
    if (!$r) {
        throw new ApiError('account_missing', 404);
    }
    return $r;
}

function int_field(array $in, string $key, int $max): int
{
    $v = $in[$key] ?? 0;
    if (!is_int($v) || $v < 0 || $v > $max) {
        throw new ApiError('number_invalid', 422, $key);
    }
    return $v;
}

function text_field(array $in, string $key): string
{
    $v = $in[$key] ?? '';
    if (!is_string($v) || !mb_check_encoding($v, 'UTF-8')) {
        throw new ApiError('bad_request', 400);
    }
    return $v;
}

function valid_dir(string $dir, string $previous = ''): string
{
    $base = rtrim(config()['base_dir'], '/');
    $dir = rtrim(trim($dir), '/');
    if ($dir !== '' && $dir === rtrim($previous, '/')) {
        return $previous;
    }
    $inside = $dir === $base || str_starts_with($dir, $base . '/');
    if (!$inside || strlen($dir) > 255 || preg_match('/[\x00-\x1f\x7f\\\\]/', $dir)) {
        throw new ApiError('dir_outside', 422, 'dir');
    }
    foreach (explode('/', substr($dir, 1)) as $part) {
        if ($part === '' || $part === '.' || $part === '..') {
            throw new ApiError('dir_outside', 422, 'dir');
        }
    }
    // No existing part of the path may lead outside the base (symlink) or be a file.
    $realBase = realpath($base);
    if ($realBase === false) {
        throw new RuntimeException('Base directory is missing');
    }
    $p = $base;
    foreach (array_filter(explode('/', substr($dir, strlen($base))), 'strlen') as $part) {
        $entries = @scandir($p);
        if ($entries === false || !in_array($part, $entries, true)) {
            break;
        }
        $p .= '/' . $part;
        $real = @realpath($p); // false when outside open_basedir
        if ($real === false || !str_starts_with($real, $realBase . '/') || !@is_dir($p)) {
            throw new ApiError('dir_outside', 422, 'dir');
        }
    }
    return $dir;
}

function valid_ip(string $ip): string
{
    $ip = trim($ip);
    if ($ip === '' || $ip === '*') {
        return '*';
    }
    if (filter_var($ip, FILTER_VALIDATE_IP)) {
        return $ip;
    }
    // Whole-octet ranges: 192.168.1.* or 10.*
    if (preg_match('/^(\d{1,3})(\.\d{1,3}){0,2}\.\*$/', $ip)) {
        foreach (explode('.', substr($ip, 0, -2)) as $o) {
            if ((int) $o > 255 || (string) (int) $o !== $o) {
                throw new ApiError('ip_invalid', 422, 'ip');
            }
        }
        return substr($ip, 0, -1) . '%';
    }
    throw new ApiError('ip_invalid', 422, 'ip');
}

function hash_ftp_password(string $p): string
{
    if (mb_strlen($p) < 10) {
        throw new ApiError('ftp_password_short', 422, 'password');
    }
    if (strlen($p) > 128 || preg_match('/[\x00-\x1f\x7f]/', $p)) {
        throw new ApiError('password_invalid', 422, 'password');
    }
    $salt = substr(strtr(base64_encode(random_bytes(12)), '+', '.'), 0, 16);
    $h = crypt($p, '$6$rounds=' . HASH_ROUNDS . '$' . $salt . '$');
    if (!str_starts_with($h, '$6$') || strlen($h) < 100) {
        throw new RuntimeException('crypt() failed');
    }
    return $h;
}

function save_account(array $in): void
{
    $create = ($in['create'] ?? false) === true;
    $name = text_field($in, 'name');
    if ($create && (!preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/', $name) || in_array(strtolower($name), ['ftp', 'anonymous', 'root'], true))) {
        throw new ApiError('name_invalid', 422, 'name');
    }
    $old = $create ? null : account($name);
    $note = trim(text_field($in, 'note'));
    if (mb_strlen($note) > 200 || preg_match('/[\x00-\x1f\x7f]/', $note)) {
        throw new ApiError('note_long', 422, 'note');
    }
    $new = [
        'status' => ($in['enabled'] ?? false) === true ? '1' : '0',
        'Dir' => valid_dir(text_field($in, 'dir'), $old['Dir'] ?? ''),
        'ULBandwidth' => int_field($in, 'up', 10_000_000),
        'DLBandwidth' => int_field($in, 'down', 10_000_000),
        'comment' => $note,
        'ipaccess' => valid_ip(text_field($in, 'ip')),
        'QuotaSize' => int_field($in, 'quotaMb', 100_000_000),
        'QuotaFiles' => int_field($in, 'quotaFiles', 2_000_000_000),
    ];
    $password = text_field($in, 'password');
    if ($create || $password !== '') {
        $new['Password'] = hash_ftp_password($password);
    }
    $changed = array_keys(array_filter($new, fn ($v, $k) => $old === null || (string) $old[$k] !== (string) $v, ARRAY_FILTER_USE_BOTH));
    if ($create) {
        $c = config();
        $new += ['User' => $name, 'Uid' => (string) $c['uid'], 'Gid' => (string) $c['gid']];
        $cols = implode(', ', array_keys($new));
        try {
            q("INSERT INTO pureftpd.ftpd ($cols) VALUES (" . rtrim(str_repeat('?,', count($new)), ',') . ')', array_values($new));
        } catch (PDOException $e) {
            if (($e->errorInfo[1] ?? 0) === 1062) {
                throw new ApiError('name_taken', 409, 'name');
            }
            throw $e;
        }
        audit('account_create', $name, ['dir' => $new['Dir']]);
        return;
    }
    if ($changed) {
        $set = implode(', ', array_map(fn ($k) => "$k = ?", $changed));
        q("UPDATE pureftpd.ftpd SET $set WHERE User = ?", [...array_map(fn ($k) => $new[$k], $changed), $name]);
        audit('account_update', $name, ['fields' => $changed]);
    }
}

function toggle_account(string $name, bool $on): void
{
    account($name);
    q('UPDATE pureftpd.ftpd SET status = ? WHERE User = ?', [$on ? '1' : '0', $name]);
    audit($on ? 'account_enable' : 'account_disable', $name);
}

function delete_account(string $name): void
{
    account($name);
    q('DELETE FROM pureftpd.ftpd WHERE User = ?', [$name]);
    audit('account_delete', $name);
}

/* ---------- fixed commands through sudo ---------- */

function run_fixed(array $cmd, string $input = ''): ?string
{
    $p = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, '/', ['LC_ALL' => 'C.UTF-8', 'PATH' => '/usr/sbin:/usr/bin']);
    if (!is_resource($p)) {
        return null;
    }
    fwrite($pipes[0], $input);
    fclose($pipes[0]);
    $out = stream_get_contents($pipes[1], 2_000_000);
    fclose($pipes[1]);
    return proc_close($p) === 0 ? (string) $out : null;
}

/** One JSON request to a root helper and its JSON answer. */
function run_helper(array $cmd, array $request, string $failure): array
{
    $out = json_decode(run_fixed($cmd, json_encode($request, JSON_THROW_ON_ERROR)) ?? '', true);
    if (!is_array($out)) {
        throw new ApiError($failure, 500);
    }
    if (isset($out['error'])) {
        throw new ApiError((string) $out['error'], (int) ($out['status'] ?? 500), $out['field'] ?? null, (string) ($out['detail'] ?? ''));
    }
    return $out;
}

function sessions(): ?array
{
    // pid|account|seconds|state|file|client|server|port|done KB|total KB|percent|KB/s
    // The file name can contain anything, "|" included, so the line is read from both ends.
    $out = run_fixed(config()['cmd_who']);
    if ($out === null) {
        return null;
    }
    $list = [];
    foreach (explode("\n", mb_scrub($out, 'UTF-8')) as $line) {
        if (!preg_match('/^\d+\|([^|]*)\|(\d+)\|\s*(\w*)\s*\|(.*)\|([^|]*)\|[^|]*\|\d+\|(\d+)\|(\d+)\|(\d+)\|(\d+)$/u', $line, $m)) {
            continue;
        }
        $list[] = [
            'account' => $m[1], 'seconds' => (int) $m[2], 'state' => $m[3],
            'file' => $m[4] === '' ? '' : strip_base($m[4]), 'host' => $m[5],
            'done' => (int) $m[6] * 1024, 'percent' => (int) $m[7] > 0 ? (int) $m[8] : null, 'speed' => (int) $m[9],
        ];
    }
    return $list;
}

function strip_base(string $path): string
{
    $b = rtrim(config()['base_dir'], '/') . '/';
    return str_starts_with($path, $b) ? substr($path, strlen($b)) : $path;
}

function transfers(): ?array
{
    $log = run_fixed(config()['cmd_log']);
    if ($log === null) {
        return null;
    }
    $list = [];
    foreach (array_reverse(explode("\n", mb_scrub($log, 'UTF-8'))) as $line) {
        if (!preg_match('/^(\S+) \S+ (.*?) \[([^\]]+)\] "(PUT|GET|DEL|[A-Z]+) (.*)" (\d+) (\d+)$/u', $line, $m)) {
            continue;
        }
        $at = DateTimeImmutable::createFromFormat('d/M/Y:H:i:s O', $m[3]);
        $list[] = ['host' => $m[1], 'account' => $m[2], 'at' => $at ? $at->getTimestamp() : null, 'kind' => $m[4], 'file' => strip_base(mb_scrub(rawurldecode($m[5]), 'UTF-8')), 'size' => (int) $m[7]];
        if (count($list) >= 100) {
            break;
        }
    }
    return $list;
}

function storage(): ?array
{
    $total = @disk_total_space(config()['base_dir']);
    $free = @disk_free_space(config()['base_dir']);
    return $total ? ['total' => (int) $total, 'free' => (int) $free] : null;
}
