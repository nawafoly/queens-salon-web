# Optional hosted sandbox invoice. Never read or modify project .env files.
& {
    $ErrorActionPreference = "Stop"
    $key = Read-Host "Moyasar test secret only (sk_test_...)" -AsSecureString
    try {
        $process = New-Object System.Diagnostics.ProcessStartInfo
        $process.FileName = (Get-Command node.exe -CommandType Application).Source
        $process.UseShellExecute = $false
        $process.WorkingDirectory = $PSScriptRoot
        $process.Arguments = 'moyasar-demo.mjs --test'
        $process.EnvironmentVariables["MOYASAR_TEST_SECRET_KEY"] = [System.Net.NetworkCredential]::new("", $key).Password
        $child = [System.Diagnostics.Process]::Start($process)
        $process.EnvironmentVariables.Remove("MOYASAR_TEST_SECRET_KEY")
        $child.WaitForExit()
        if ($child.ExitCode -ne 0) { throw "Moyasar test did not complete." }
    } finally {
        if ($process) { $process.EnvironmentVariables.Remove("MOYASAR_TEST_SECRET_KEY") }
        $key.Dispose()
    }
}
