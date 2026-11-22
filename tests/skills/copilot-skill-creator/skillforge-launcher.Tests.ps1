$launcher = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\skills\copilot-skill-creator\scripts\skillforge.ps1')).Path
$shell = (Get-Process -Id $PID).Path

# Runs a launcher in a child PowerShell with the given environment, and returns its exit code and output.
function Invoke-Launcher([string]$Script, [string[]]$Arguments, [hashtable]$Environment) {
    $saved = @{}
    foreach ($name in $Environment.Keys) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $Environment[$name], 'Process')
    }
    try {
        $ErrorActionPreference = 'Continue'
        $output = & $shell -NoProfile -ExecutionPolicy Bypass -File $Script @Arguments 2>&1 | ForEach-Object { "$_" }
        @{ Code = $LASTEXITCODE; Lines = @($output) }
    }
    finally {
        foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
    }
}

# A stand-in for the tool's folder whose entry point prints its arguments as JSON.
function New-FakeTool([string]$Root, [int]$ExitCode) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root 'src\cli'),
        (Join-Path $Root 'node_modules\@github\copilot-sdk') | Out-Null
    [IO.File]::WriteAllText((Join-Path $Root 'package.json'), '{ "name": "copilot-skill-creator" }')
    [IO.File]::WriteAllText((Join-Path $Root 'node_modules\@github\copilot-sdk\package.json'), '{}')
    [IO.File]::WriteAllText((Join-Path $Root 'src\cli\index.ts'),
        "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = $ExitCode;")
}

Describe 'skillforge launcher' {
    BeforeEach {
        $script:case = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $case | Out-Null
    }

    It 'passes every argument to the tool named by SKILLFORGE_ROOT and exits with its code' {
        New-FakeTool (Join-Path $case 'tool') 3
        $result = Invoke-Launcher $launcher @('create', 'a b', '--json') @{ SKILLFORGE_ROOT = (Join-Path $case 'tool') }
        $result.Code | Should Be 3
        $result.Lines -contains '["create","a b","--json"]' | Should Be $true
    }

    It 'refuses a SKILLFORGE_ROOT that is not the tool instead of looking elsewhere' {
        $result = Invoke-Launcher $launcher @('--version') @{ SKILLFORGE_ROOT = $case }
        $result.Code | Should Be 4
        ($result.Lines -join "`n") | Should Match 'SKILLFORGE_ROOT is .+, but it has no package\.json'
    }

    It 'says how to install the dependencies when the tool has none' {
        New-FakeTool (Join-Path $case 'tool') 0
        Remove-Item -LiteralPath (Join-Path $case 'tool\node_modules') -Recurse -Force
        $result = Invoke-Launcher $launcher @('doctor') @{ SKILLFORGE_ROOT = (Join-Path $case 'tool') }
        $result.Code | Should Be 4
        ($result.Lines -join "`n") | Should Match "Run 'npm install' in "
    }

    It 'finds the tool in the checkout it belongs to' {
        $copy = Join-Path $case 'repo\skills\copilot-skill-creator\scripts\skillforge.ps1'
        New-Item -ItemType Directory -Path (Split-Path $copy -Parent) | Out-Null
        Copy-Item -LiteralPath $launcher -Destination $copy
        New-FakeTool (Join-Path $case 'repo\tools\copilot-skill-creator') 0
        $result = Invoke-Launcher $copy @('doctor') @{ SKILLFORGE_ROOT = $null }
        $result.Code | Should Be 0
        $result.Lines -contains '["doctor"]' | Should Be $true
    }

    It 'falls back to a skillforge command on PATH, and explains the setup when there is none' {
        $copy = Join-Path $case 'installed\skills\copilot-skill-creator\scripts\skillforge.ps1'
        New-Item -ItemType Directory -Path (Split-Path $copy -Parent), (Join-Path $case 'bin') | Out-Null
        Copy-Item -LiteralPath $launcher -Destination $copy
        [IO.File]::WriteAllText((Join-Path $case 'bin\skillforge.cmd'), "@echo on-path %*`r`n@exit /b 5`r`n")
        $system = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"

        $found = Invoke-Launcher $copy @('doctor', '--json') @{ SKILLFORGE_ROOT = $null; PATH = "$(Join-Path $case 'bin');$system" }
        $found.Code | Should Be 5
        $found.Lines -contains 'on-path doctor --json' | Should Be $true

        $missing = Invoke-Launcher $copy @('doctor') @{ SKILLFORGE_ROOT = $null; PATH = $system }
        $missing.Code | Should Be 4
        ($missing.Lines -join "`n") | Should Match 'Cannot find the skillforge tool\. Set SKILLFORGE_ROOT'
    }
}
