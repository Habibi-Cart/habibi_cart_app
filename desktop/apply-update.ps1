param([Parameter(Mandatory = $true)][string]$PlanFile)
$ErrorActionPreference = 'Stop'
$plan = Get-Content -LiteralPath $PlanFile -Raw | ConvertFrom-Json
try {
    'Ready' | Set-Content -LiteralPath (Join-Path $plan.workingDirectory 'update-helper-ready')
    $oldProcess = Get-Process -Id $plan.parentPid -ErrorAction SilentlyContinue
    if ($oldProcess) { Wait-Process -Id $plan.parentPid -Timeout 60 -ErrorAction Stop }
    if (-not (Test-Path -LiteralPath $plan.executable)) { throw 'The updated application could not be found.' }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($shortcutPath in $plan.shortcuts) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $shortcutPath) -Force | Out-Null
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $plan.executable
        $shortcut.WorkingDirectory = $plan.workingDirectory
        $shortcut.IconLocation = "$($plan.executable),0"
        $shortcut.Description = 'Open the Habibi Cart dashboard'
        $shortcut.Save()
    }
    if ($plan.restartArgs.Count -gt 0) {
        Start-Process -FilePath $plan.executable -WorkingDirectory $plan.workingDirectory -ArgumentList $plan.restartArgs -WindowStyle Hidden
    } else {
        Start-Process -FilePath $plan.executable -WorkingDirectory $plan.workingDirectory -WindowStyle Hidden
    }
    Remove-Item -LiteralPath $PlanFile
} catch {
    $_ | Out-String | Set-Content -LiteralPath (Join-Path $plan.workingDirectory 'update-error.log')
    # Leave a readable error and reopen the previous working version.
    if (Test-Path -LiteralPath $plan.previousExecutable) {
        if ($plan.restartArgs.Count -gt 0) {
            Start-Process -FilePath $plan.previousExecutable -ArgumentList $plan.restartArgs -WindowStyle Hidden
        } else { Start-Process -FilePath $plan.previousExecutable -WindowStyle Hidden }
    }
    exit 1
}
