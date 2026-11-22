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
    # Characters beyond ASCII are printed as \u escapes, so the output survives any console code page.
    [IO.File]::WriteAllText((Join-Path $Root 'src\cli\index.ts'),
        "console.log(JSON.stringify(process.argv.slice(2)).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))); process.exitCode = $ExitCode;")
}

# Runs the launcher the way another program does, such as Copilot or Node: through a command line
# written by the usual C runtime rules, so the launcher receives each argument intact.
function Invoke-LauncherDirectly([string]$Script, [string[]]$Arguments, [hashtable]$Environment) {
    $quoted = foreach ($argument in @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Script) + $Arguments) {
        '"' + ($argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)\z', '$1$1') + '"'
    }
    $start = New-Object Diagnostics.ProcessStartInfo $shell, ($quoted -join ' ')
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($name in $Environment.Keys) { $start.EnvironmentVariables[$name] = $Environment[$name] }
    $process = [Diagnostics.Process]::Start($start)
    $errors = $process.StandardError.ReadToEndAsync()
    $output = $process.StandardOutput.ReadToEnd()
    $process.WaitForExit()
    @{ Code = $process.ExitCode; Output = $output; Errors = $errors.Result }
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

    It 'passes arguments with quotes, backslashes, whitespace and special characters unchanged' {
        New-FakeTool (Join-Path $case 'tool') 0
        $arguments = @(
            'Write {"A":n,"B":n} and say "hi there" ok', 'a"b', 'a\"b', 'a\\"b', 'C:\my dir\', '"hi there"',
            '', 'x', '', "tab`there", "first line`n`nsecond line", "crlf`r`nline", '{"json": [1, {"k": "v"}]}',
            '$HOME `n %PATH% & | < > ^', "caf$([char]0xE9) $([char]0x2014) $([char]::ConvertFromUtf32(0x1F600))", '\', '\\', '"', '""', ' ', 'trailing \\',
            ('long "quoted" text \ ' * 220), "dir\`n", "x \`n", "C:\dir\`n", '--out', 'C:\some dir\name'
        )
        $result = Invoke-LauncherDirectly $launcher $arguments @{ SKILLFORGE_ROOT = (Join-Path $case 'tool') }
        $result.Code | Should Be 0
        $received = @(ConvertFrom-Json $result.Output | ForEach-Object { $_ })
        $received.Count | Should Be $arguments.Count
        for ($i = 0; $i -lt $arguments.Count; $i++) { "$i=$($received[$i])" | Should BeExactly "$i=$($arguments[$i])" }
    }

    It 'passes the elements of an array argument as separate arguments' {
        New-FakeTool (Join-Path $case 'tool') 0
        $caller = Join-Path $case 'caller.ps1'
        [IO.File]::WriteAllText($caller, "& '$launcher' create a,b 'c d' x; exit `$LASTEXITCODE")
        $result = Invoke-Launcher $caller @() @{ SKILLFORGE_ROOT = (Join-Path $case 'tool') }
        $result.Code | Should Be 0
        $result.Lines -contains '["create","a","b","c d","x"]' | Should Be $true
    }

    It 'gives the real tool a description with quotes and blank lines without a usage error' {
        $tool = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\tools\copilot-skill-creator')).Path
        $description = "Turn meeting notes into action items.`n`nWrite {""A"":n,""B"":n} and say ""hi there"" at the end."
        $result = Invoke-LauncherDirectly $launcher @('create', $description, '--out', (Join-Path $case 'meeting-actions'), '--dry-run', '--json') @{ SKILLFORGE_ROOT = $tool }
        $result.Errors | Should BeNullOrEmpty
        $result.Code | Should Be 0
        $plan = ConvertFrom-Json $result.Output
        $plan.dryRun | Should Be $true
        $plan.name | Should Be 'meeting-actions'
    }

    It 'passes the same arguments unchanged to a skillforge program on PATH' {
        $copy = Join-Path $case 'installed\skills\copilot-skill-creator\scripts\skillforge.ps1'
        New-Item -ItemType Directory -Path (Split-Path $copy -Parent), (Join-Path $case 'bin') | Out-Null
        Copy-Item -LiteralPath $launcher -Destination $copy
        New-FakeTool (Join-Path $case 'tool') 0
        # Node under another name stands in for a skillforge program; its first argument is the script to run.
        $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
        $program = Join-Path $case 'bin\skillforge.exe'
        try { New-Item -ItemType HardLink -Path $program -Value $node -ErrorAction Stop | Out-Null }
        catch { Copy-Item -LiteralPath $node -Destination $program }
        $arguments = @('create', 'say "hi there" to {"A":1}', '', 'C:\my dir\', "two`n`nlines", 'a\\"b')
        $system = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"

        $result = Invoke-LauncherDirectly $copy (@((Join-Path $case 'tool\src\cli\index.ts')) + $arguments) @{
            SKILLFORGE_ROOT = ''; PATH = "$(Join-Path $case 'bin');$system"
        }
        $result.Code | Should Be 0
        $received = @(ConvertFrom-Json $result.Output | ForEach-Object { $_ })
        $received.Count | Should Be $arguments.Count
        for ($i = 0; $i -lt $arguments.Count; $i++) { "$i=$($received[$i])" | Should BeExactly "$i=$($arguments[$i])" }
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
