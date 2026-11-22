$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$installer = Join-Path $projectRoot 'install.ps1'

Describe 'Skillforge skill setup' {
    BeforeEach {
        $script:copilot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
    }

    It 'copies the skill and launcher without removing other files' {
        $destination = Join-Path $copilot 'skills\copilot-skill-creator'
        New-Item -ItemType Directory -Path $destination -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $destination 'extra.txt') -Value 'keep'
        Set-Content -LiteralPath (Join-Path $destination 'SKILL.md') -Value 'local edit'
        & $installer -CopilotHomePath $copilot 6>$null
        foreach ($file in @('SKILL.md', 'scripts\skillforge.ps1')) {
            (Get-FileHash (Join-Path $destination $file)).Hash |
                Should Be (Get-FileHash (Join-Path $projectRoot "skills\copilot-skill-creator\$file")).Hash
        }
        Test-Path (Join-Path $destination 'extra.txt') | Should Be $true
    }

    It 'previews without creating the Copilot home' {
        & $installer -CopilotHomePath $copilot -WhatIf 6>$null
        Test-Path $copilot | Should Be $false
    }

    It 'uses COPILOT_HOME when no destination is specified' {
        $saved = $env:COPILOT_HOME
        try {
            $env:COPILOT_HOME = $copilot
            & $installer 6>$null
            Test-Path (Join-Path $copilot 'skills\copilot-skill-creator\SKILL.md') | Should Be $true
        }
        finally {
            $env:COPILOT_HOME = $saved
        }
    }
}
