# 打包 vscode-win32-x64
# Join-Path 的三参数形式（$PSScriptRoot '..' '..'）依赖 PowerShell 7+ 的
# -AdditionalChildPath；构建机是 Windows Server 2016 / PS 5.1，会抛
# "A positional parameter cannot be found that accepts argument '..'"，
# $repoRoot 因此为 null，随后 Set-Location 一并失败。改用 Split-Path 两次。
$repoRoot = (Resolve-Path (Split-Path (Split-Path $PSScriptRoot))).Path
Set-Location $repoRoot
node build/saros/pack-optimization.mjs --invalidate-staging
if ($LASTEXITCODE -ne 0) { Write-Error "Failed to invalidate previous packaging reports"; exit 1 }

# 直接调本地 gulp/tsc，绕开 npx（npx 在 CI 无 stdin 时会交互式询问
# "Ok to proceed?" 从而无限挂起）。
$gulp = Join-Path $repoRoot 'node_modules\.bin\gulp.cmd'
$tsc = Join-Path $repoRoot 'node_modules\.bin\tsc.cmd'
if (-not (Test-Path $gulp)) { Write-Error "local gulp not found at $gulp"; exit 1 }
if (-not (Test-Path $tsc)) { Write-Error "local tsc not found at $tsc"; exit 1 }

# 构建期预装 dsh 运行时（`/dsh-runtime/` 被 .gitignore ⇒ CI / 干净检出里**没有**它）：
# 缺它 ⇒ 装出来首启弹「需要准备 DeepSeek Harness 运行环境」（2026-10-16 用户报"打包出的 vssaros.exe
# 无法找到 dsh"）。必须在 gulp **之前**跑：gulp 的 dshRuntime 资源流是 allowEmpty（有意允许 dev 跳过），
# 而 <appPath>/dsh-runtime 是"首启零下载"的唯一来源 ⇒ 不预装就是静默出一个坏包 ✗✗。
# 幂等（已有同版 bin.js 时跳过安装）；strip-before-pack 阶段还有一道硬门兜底。
# ★ 2026-12-11（Build #401/#403）：飞书入站 SDK 的 vendored 产物必须在 prepack **之前**生成。
#   `dsh-plugins/vssaros-agents/lib/adapters/vendor/` 在 .gitignore 里，干净检出没有它；
#   strip-before-pack.mjs 会在打包后期现跑 scripts/vendor-lark-sdk.mjs 补出 22 个入口 JS。
#   但 prepack 的 profile-seed 归档更早，那 22 个文件不在 seed 副本里 ⇒
#   generate-exe.ps1 的 --check-seed 指纹比对报 "missing in seed" 并禁止出包。
#   ⇒ 提前生成；strip-before-pack 的 sentinel 命中后便不再重跑。
$larkVendorSentinel = 'dsh-plugins/vssaros-agents/lib/adapters/vendor/deps/ws/index.js'
if (-not (Test-Path -LiteralPath $larkVendorSentinel)) {
    Write-Host "Vendoring Feishu SDK before prepack (seed entry fingerprint must include it)"
    Push-Location 'dsh-plugins/vssaros-agents'
    try {
        node scripts/vendor-lark-sdk.mjs
        if ($LASTEXITCODE -ne 0) { Write-Error "vendor-lark-sdk failed with exit $LASTEXITCODE"; exit 1 }
    } finally { Pop-Location }
    if (-not (Test-Path -LiteralPath $larkVendorSentinel)) {
        Write-Error "Feishu SDK vendor sentinel missing after generation: $larkVendorSentinel"
        exit 1
    }
}

# 同一时序问题的第二处（Build #404）：dashboard 主页前端 lib/app/dist/ 被 `dist/` 忽略，
#   strip-before-pack.mjs 后期才跑 vendor/build.mjs 补出 dashboard-app.js ⇒ seed 副本缺这个入口 JS。
#   与上面的 Feishu SDK 一样，必须在 prepack 归档前生成。
$dashboardSentinel = 'dsh-plugins/vssaros-dashboard/lib/app/dist/dashboard-app.js'
if (-not (Test-Path -LiteralPath $dashboardSentinel)) {
    Write-Host "Building dashboard frontend before prepack (seed entry fingerprint must include it)"
    node dsh-plugins/vssaros-dashboard/vendor/build.mjs
    if ($LASTEXITCODE -ne 0) { Write-Error "dashboard frontend build failed with exit $LASTEXITCODE"; exit 1 }
    if (-not (Test-Path -LiteralPath $dashboardSentinel)) {
        Write-Error "Dashboard frontend sentinel missing after build: $dashboardSentinel"
        exit 1
    }
}

Write-Host "Prepacking bundled dsh runtime"
node build/prepack-dsh-runtime.mjs
if ($LASTEXITCODE -ne 0) { Write-Error "prepack-dsh-runtime failed"; exit 1 }
node build/saros/pack-optimization.mjs --check-seed
if ($LASTEXITCODE -ne 0) { Write-Error "Bundled profile seed is incomplete; packaging aborted before Office preparation"; exit 1 }

# Office 运行时 Python 负载（2026-11-02，≈150MB 下载 + 解包；缓存命中时只剩解包）：
# 7 个 Office 技能（docx/xlsx/pptx + 渲染 / PDF / 重算）靠它跑。与 dsh-runtime 同理 ——
# `.build/` 是 .gitignore 产物 ⇒ 不预构建就是**静默**打出一个"看着有 Word 能力、一点就缺 Python"
# 的包（gulp 的 officeRuntime 流是 allowEmpty，不会报错）。
# 出不了网的环境：设 VSSAROS_SKIP_OFFICE_RUNTIME=1 跳过，但必须在发版说明里写明本版无 Office 文档能力。
if ($env:VSSAROS_SKIP_OFFICE_RUNTIME -eq '1') {
    Write-Host "Skipping Office runtime payload (VSSAROS_SKIP_OFFICE_RUNTIME=1)" -ForegroundColor Yellow
} else {
    Write-Host "Preparing bundled Office runtime payload"
    node build/prepare-office-runtime.mjs
    if ($LASTEXITCODE -ne 0) { Write-Error "prepare-office-runtime failed"; exit 1 }
    # 第三方许可声明（PSF / MPL-2.0 正文从随包真源读出，写进 ThirdPartyNotices.txt；幂等）
    node build/append-office-notices.mjs
    if ($LASTEXITCODE -ne 0) { Write-Error "append-office-notices failed"; exit 1 }
}

& $gulp vscode-win32-x64 --verbose
if ($LASTEXITCODE -ne 0) { Write-Error "Packaging failed"; exit 1 }

# 自定义扩展 agent-studio 的 out/ 由 tsc 生成（gulp 扩展管线不认识它，且 out/ 被 .gitignore 排除）。
# 必须在预打包自愈之前产出，否则干净构建里自愈无源可拷。
# 详见 build/saros/strip-before-pack.mjs（2026-08-29 生产事故修复）。
Write-Host "Building custom extension: agent-studio (tsc)"
& $tsc -p extensions/agent-studio/tsconfig.json
if ($LASTEXITCODE -ne 0) { Write-Error "agent-studio tsc failed"; exit 1 }
if (-not (Test-Path "extensions/agent-studio/out/extension.js")) {
  Write-Error "extensions/agent-studio/out/extension.js not produced"; exit 1
}

# 预打包自愈：补齐 agent-studio/out、node_modules/typescript 等 gulp 不认识的构件。
# 缺失且无法自愈时脚本会 exit(1) 禁止带病出包。
node build/saros/strip-before-pack.mjs
if ($LASTEXITCODE -ne 0) { Write-Error "strip-before-pack failed"; exit 1 }
$vsOutRoot = Join-Path (Split-Path $repoRoot) "VSCode-win32-x64"
node build/saros/pack-optimization.mjs --record-staging $vsOutRoot
if ($LASTEXITCODE -ne 0) { Write-Error "Failed to record staging build identity"; exit 1 }
