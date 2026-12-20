#Requires -Version 7.4
# Run on an interactive Windows desktop with GEWU closed.
param([string]$Exe = "$PSScriptRoot\..\dist\GEWU.exe")
$ErrorActionPreference = 'Stop'

if (!('GewuWindowTest' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GewuWindowTest {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
}
'@
}

function Test-WorkbenchListener {
    [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $_.Port -eq 8792 }
}

if (Test-WorkbenchListener) { throw 'Close the existing workbench on port 8792 first.' }
$sandbox = [IO.Directory]::CreateTempSubdirectory('gewu-exit-')
try {
    # Exercise both first extraction and relaunch with the cached UI.
    foreach ($cycle in 1..2) {
        $app = Start-Process -FilePath $Exe -PassThru -Environment @{ LOCALAPPDATA = $sandbox.FullName }
        $ui = $null
        try {
            $deadline = [DateTime]::UtcNow.AddSeconds(30)
            do {
                if ($app.HasExited) { throw 'Workbench exited before opening its window.' }
                Start-Sleep -Milliseconds 150
                $ui = Get-Process -Name gewu-ui -ErrorAction SilentlyContinue |
                    Where-Object { $_.Parent.Id -eq $app.Id }
            } until (($ui -and $ui.MainWindowHandle -ne 0) -or [DateTime]::UtcNow -ge $deadline)
            if (!$ui -or $ui.MainWindowHandle -eq 0) { throw 'No visible workbench window.' }
            Start-Sleep -Seconds 1
            if (!(Test-WorkbenchListener)) { throw 'Missing workbench listener.' }
            $window = $ui.MainWindowHandle
            if ($cycle -eq 2) {
                $null = [GewuWindowTest]::ShowWindowAsync($window, 6) # SW_MINIMIZE
                Start-Sleep -Milliseconds 300
                if (![GewuWindowTest]::IsIconic($window)) { throw 'Window did not minimize.' }
            }
            $unused = Join-Path $sandbox.FullName 'second.sqlite'
            $second = Start-Process -FilePath $Exe -ArgumentList "`"$unused`"" -PassThru -Environment @{ LOCALAPPDATA = $sandbox.FullName }
            try {
                if (!$second.WaitForExit(5000) -or $second.ExitCode -ne 0) { throw 'Second launch did not forward.' }
            } finally {
                if (!$second.HasExited) { $second.Kill($true); $second.WaitForExit() }
            }
            Start-Sleep -Milliseconds 300
            $ui.Refresh()
            if ($app.HasExited -or $ui.HasExited -or $ui.MainWindowHandle -ne $window -or [GewuWindowTest]::IsIconic($window)) {
                throw 'Original UI was replaced or left minimized.'
            }
            if (Test-Path -LiteralPath $unused) { throw 'Second launch opened another workspace.' }
            Write-Output "Original window $window reused by second launch."
            $timer = [Diagnostics.Stopwatch]::StartNew()
            if (!$ui.CloseMainWindow()) { throw 'Could not send WM_CLOSE.' }
            if (!$ui.WaitForExit(5000)) { throw 'UI still running after WM_CLOSE.' }
            if (!$app.WaitForExit(5000)) { throw 'Host still running after UI exit.' }
            if ($ui.ExitCode -ne 0 -or $app.ExitCode -ne 0) { throw 'Abnormal process exit.' }
            if (Test-WorkbenchListener) { throw 'Port 8792 is still in use.' }
            "Cycle $cycle passed in $($timer.ElapsedMilliseconds) ms (UI and host exited, port released)."
        } finally {
            if ($ui -and !$ui.HasExited) { $ui.Kill(); $ui.WaitForExit() }
            if (!$app.WaitForExit(1000)) { $app.Kill($true); $app.WaitForExit() }
        }
    }
} finally {
    $sandbox.Delete($true)
}
