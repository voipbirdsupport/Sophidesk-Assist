param(
    [Parameter(Mandatory = $true)]
    [uri]$AssistOrigin
)
$ErrorActionPreference = 'Stop'
if ($AssistOrigin.Scheme -ne 'https' -or $AssistOrigin.AbsolutePath -ne '/' -or
    $AssistOrigin.UserInfo -or $AssistOrigin.Query -or $AssistOrigin.Fragment) {
    throw 'Provide the HTTPS Assist origin with no path, query, or credentials.'
}
$source = Join-Path $PSScriptRoot 'SophiAssist.exe'
if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw 'Put SophiAssist.exe next to this script.' }
$directory = Join-Path $env:LOCALAPPDATA 'Sophidesk\Assist'
New-Item -Path $directory -ItemType Directory -Force | Out-Null
$exe = Join-Path $directory 'SophiAssist.exe'
Copy-Item -LiteralPath $source -Destination $exe -Force
$settings = 'HKCU:\Software\Sophidesk\Assist'
New-Item -Path $settings -Force | Out-Null
New-ItemProperty -Path $settings -Name Origin -PropertyType String -Value $AssistOrigin.GetLeftPart([UriPartial]::Authority) -Force | Out-Null
$protocol = 'HKCU:\Software\Classes\sophiassist'
New-Item -Path $protocol -Force -Value 'URL:Sophidesk Assist' | Out-Null
New-ItemProperty -Path $protocol -Name 'URL Protocol' -PropertyType String -Value '' -Force | Out-Null
New-Item -Path "$protocol\shell\open\command" -Force -Value ('"{0}" "%1"' -f $exe) | Out-Null
Write-Output "Installed SophiAssist for the current Windows user at $exe."
