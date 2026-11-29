# This script is intentionally pure ASCII to avoid the GBK-read issue with -File mode.
#
# BK-CI RunScript writes a UTF-8 (no BOM) PowerShell wrapper on Windows and injects
# build variables as single-quoted literals. Windows PowerShell 5.1 decodes that
# wrapper as GBK, so a non-ASCII BK_CI_GIT_REPO_HEAD_COMMIT_COMMENT (e.g. a Chinese
# commit message) breaks the literal and prints errors such as:
#   startup/codebase : The term 'startup/codebase' is not recognized ...
#
# That wrapper error is non-terminating, but the variable can be truncated or
# corrupted. Sanitize it in the first build step so downstream scripts never read
# a broken value, and emit a readable diagnosis instead of a cryptic command error.
#
# Runner-side root fix: write the wrapper as UTF-8 with BOM (or GBK / base64).
# Until then, keep the commit message that triggers this pipeline ASCII-only,
# single-line, and free of quotes / shell metacharacters.

$raw = $env:BK_CI_GIT_REPO_HEAD_COMMIT_COMMENT
if ([string]::IsNullOrEmpty($raw)) { exit 0 }

$safe = ($raw -split '\r?\n')[0]
$safe = $safe -replace '[^\x20-\x7E]', ''
$safe = $safe -replace '\x27', ''
$safe = $safe.Trim()
if ($safe -eq '') { $safe = 'ci-build' }

if ($safe -cne $raw) {
    Write-Warning 'BK_CI_GIT_REPO_HEAD_COMMIT_COMMENT was non-ASCII or multiline; sanitized to an ASCII single-line value. Use an ASCII single-line commit message for Windows EXE builds.'
    $env:BK_CI_GIT_REPO_HEAD_COMMIT_COMMENT = $safe
}
exit 0
