<#
.SYNOPSIS
    Copies the Skillforge Copilot skill into Copilot home.
.DESCRIPTION
    Overwrites matching files, keeps other files, and supports -WhatIf.
.PARAMETER CopilotHomePath
    Copilot home. Defaults to COPILOT_HOME, otherwise the user's .copilot folder.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$CopilotHomePath = $(if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME '.copilot' })
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'skills\copilot-skill-creator'
$destination = Join-Path $CopilotHomePath 'skills\copilot-skill-creator'
if ($PSCmdlet.ShouldProcess($destination, "Copy files from $source")) {
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Get-ChildItem -LiteralPath $source -Force | Copy-Item -Destination $destination -Recurse -Force
    Write-Host "[CPY] $destination"
}
