$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$packageDirectory = Join-Path $projectRoot 'release\Habibi Cart-win32-x64'
$packagedExe = Join-Path $packageDirectory 'Habibi Cart.exe'
if (-not (Test-Path -LiteralPath $packagedExe)) {
    throw 'Build the application first with npm run desktop:package.'
}

$manifest = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
$installRoot = Join-Path $env:LOCALAPPDATA 'Programs\Habibi Cart'
# Install each build separately so updates never overwrite a running app or its data.
$buildName = 'app-' + $manifest.version + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$installDirectory = Join-Path $installRoot $buildName
New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
Get-ChildItem -LiteralPath $packageDirectory -Force | Copy-Item -Destination $installDirectory -Recurse
$installedExe = Join-Path $installDirectory 'Habibi Cart.exe'

$desktopDirectory = [Environment]::GetFolderPath('Desktop')
$programsDirectory = [Environment]::GetFolderPath('Programs')
$shell = New-Object -ComObject WScript.Shell
$legacyInstallRoot = Join-Path $env:LOCALAPPDATA 'Programs\Habibi J1Gs'
foreach ($shortcutDirectory in @($desktopDirectory, $programsDirectory)) {
    New-Item -ItemType Directory -Path $shortcutDirectory -Force | Out-Null
    $shortcutPath = Join-Path $shortcutDirectory 'Habibi Cart.lnk'
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $installedExe
    $shortcut.WorkingDirectory = $installDirectory
    $shortcut.IconLocation = "$installedExe,0"
    $shortcut.Description = 'Open the Habibi Cart dashboard'
    $shortcut.Save()
    Write-Output "Shortcut: $shortcutPath"
    $legacyPath = Join-Path $shortcutDirectory 'Habibi J1Gs.lnk'
    if (Test-Path -LiteralPath $legacyPath -PathType Leaf) {
        $legacyTarget = $shell.CreateShortcut($legacyPath).TargetPath
        if ($legacyTarget.StartsWith($legacyInstallRoot + '\', [StringComparison]::OrdinalIgnoreCase) -and
            [IO.Path]::GetFileName($legacyTarget) -ieq 'Habibi J1Gs.exe') {
            Remove-Item -LiteralPath $legacyPath
        }
    }
}
Write-Output "Installed: $installedExe"
