param(
    [Parameter(Mandatory=$true)][Guid]$Batch,
    [string]$Archive = 'data/recommendations/archive/dump-2026-10-20.210332Z.zip',
    [ValidateRange(1024,65535)][int]$Port = 8791
)
$ErrorActionPreference = 'Stop'
$avatarRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$avatarUrl = "http://127.0.0.1:$Port/"
$avatarOutput = Join-Path $avatarRoot '.tools'
[IO.Directory]::CreateDirectory($avatarOutput) | Out-Null
$avatarReport = Join-Path $avatarOutput "avatar-current-progress-$Port.json"
$avatarExisting = $null
try { $avatarExisting = Invoke-RestMethod ($avatarUrl + 'progress.json') -TimeoutSec 2 } catch {}
if ($avatarExisting) {
    if ($avatarExisting.batch_id -ne $Batch.ToString()) { throw '该端口正在展示另一任务，请保留原服务或使用其他端口。' }
    [pscustomobject]@{ url=$avatarUrl; pid=$avatarExisting.pid; batch_id=$Batch.ToString(); report=$avatarReport; reused=$true } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $avatarOutput 'avatar-current-service.json') -Encoding utf8
    Get-Content -LiteralPath (Join-Path $avatarOutput 'avatar-current-service.json') -Raw
    exit 0
}
$avatarSource = (Resolve-Path -LiteralPath (Join-Path $avatarRoot $Archive)).Path
$avatarPython = Join-Path $avatarRoot '.venv/Scripts/python.exe'
$avatarArgs = @('-u','manage.py','creator_avatar_local','--batch',$Batch.ToString(),'--archive',('"'+$avatarSource+'"'),'--port',$Port,'--report',('"'+$avatarReport+'"'))
$avatarProcess = Start-Process -FilePath $avatarPython -ArgumentList $avatarArgs -WorkingDirectory $avatarRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $avatarOutput "avatar-current-$Port.stdout.log") -RedirectStandardError (Join-Path $avatarOutput "avatar-current-$Port.stderr.log") -PassThru
$avatarReady = $null
for ($avatarAttempt=0; $avatarAttempt -lt 30; $avatarAttempt++) {
    try { $avatarReady=Invoke-RestMethod ($avatarUrl+'progress.json') -TimeoutSec 1; break } catch { Start-Sleep -Milliseconds 250 }
}
if (-not $avatarReady -or $avatarReady.batch_id -ne $Batch.ToString()) { throw '后台服务尚未就绪，请查看 .tools 中本端口的 stderr 日志；原任务可继续恢复。' }
[pscustomobject]@{ url=$avatarUrl; pid=$avatarReady.pid; launcher_pid=$avatarProcess.Id; batch_id=$Batch.ToString(); report=$avatarReport } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $avatarOutput 'avatar-current-service.json') -Encoding utf8
Get-Content -LiteralPath (Join-Path $avatarOutput 'avatar-current-service.json') -Raw
