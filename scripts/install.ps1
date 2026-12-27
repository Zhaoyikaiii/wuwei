$ErrorActionPreference = 'Stop'

function Write-Wuwei {
  param([string]$Message)
  Write-Host "Wuwei: $Message"
}

function Fail-Wuwei {
  param([string]$Message)
  throw "Wuwei: $Message"
}

function Assert-WuweiPath {
  param([string]$Path, [bool]$Directory)
  if (Test-Path -LiteralPath $Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $Directory) {
      Fail-Wuwei "Refusing to replace a link or unexpected file type at $Path."
    }
  }
}

function Install-Wuwei {
  $repo = if ($env:WUWEI_REPO) { $env:WUWEI_REPO } else { 'Zhaoyikaiii/wuwei' }
  $version = if ($env:WUWEI_VERSION) { $env:WUWEI_VERSION } else { 'latest' }
  $noLaunch = $env:WUWEI_NO_LAUNCH -eq '1'

  $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  if ($arch -ne 'X64') {
    Fail-Wuwei "Prebuilt Windows desktop binaries currently support x64 only (detected: $arch). See https://github.com/$repo`#build-from-source--development to build from source."
  }

  $asset = 'wuwei-desktop-windows-x86_64.zip'
  if ($env:WUWEI_BASE_URL) {
    $baseUrl = $env:WUWEI_BASE_URL.TrimEnd('/')
  } elseif ($version -eq 'latest') {
    $baseUrl = "https://github.com/$repo/releases/latest/download"
  } else {
    $tag = if ($version.StartsWith('v')) { $version } else { "v$version" }
    $baseUrl = "https://github.com/$repo/releases/download/$tag"
  }

  $installDir = if ($env:WUWEI_INSTALL_DIR) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:WUWEI_INSTALL_DIR)
  } else {
    Join-Path $env:LOCALAPPDATA 'Wuwei'
  }

  Assert-WuweiPath $installDir $true
  $targetExe = Join-Path $installDir 'Wuwei.exe'
  Assert-WuweiPath $targetExe $false
  if ($env:WUWEI_INSTALL_DIR -and (Test-Path -LiteralPath $installDir) -and
      -not (Test-Path -LiteralPath $targetExe -PathType Leaf) -and
      (Get-ChildItem -LiteralPath $installDir -Force | Select-Object -First 1)) {
    Fail-Wuwei "WUWEI_INSTALL_DIR must be empty or contain an existing Wuwei.exe: $installDir"
  }

  # Stage on the destination volume so each file can be replaced by rename.
  $tempRoot = Join-Path $installDir ('.wuwei-install-' + [System.Guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($tempRoot) | Out-Null

  try {
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}

    $zipPath = Join-Path $tempRoot $asset
    $sumsPath = Join-Path $tempRoot 'SHA256SUMS.txt'

    Write-Wuwei "Downloading $asset ($version)..."
    Invoke-WebRequest -Uri "$baseUrl/$asset" -OutFile $zipPath -UseBasicParsing
    Invoke-WebRequest -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing

    Write-Wuwei 'Verifying SHA-256 checksum...'
    $expected = $null
    foreach ($line in Get-Content -LiteralPath $sumsPath) {
      if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
        if ($Matches[2] -eq $asset) {
          $expected = $Matches[1].ToLowerInvariant()
          break
        }
      }
    }
    if (-not $expected) {
      Fail-Wuwei "Checksum entry for $asset not found in SHA256SUMS.txt."
    }

    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($zipPath)
    try {
      $actual = ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    } finally {
      $stream.Dispose()
      $sha.Dispose()
    }
    if ($actual -ne $expected) {
      Fail-Wuwei "SHA-256 mismatch for $asset (expected $expected, got $actual)."
    }

    $extractDir = Join-Path $tempRoot 'extract'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractDir)

    $sourceDir = Join-Path $extractDir 'windows-amd64'
    # The default directory also holds desktop state and WebView2 profiles.
    # Only update release files, never the directory or its other contents.
    $distDir = Join-Path $installDir 'hostd-dist'
    Assert-WuweiPath $distDir $true
    $helpers = @(Get-ChildItem -LiteralPath (Join-Path $sourceDir 'hostd-dist') -File -Filter 'wuwei-hostd-*')
    if (-not $helpers.Count) { Fail-Wuwei "Missing hostd-dist binaries in $asset." }
    $files = @('wuwei-hostd.exe', 'LICENSE', 'THIRD-PARTY-NOTICES.md')
    foreach ($helper in $helpers) { $files += Join-Path 'hostd-dist' $helper.Name }
    $files += 'Wuwei.exe'
    foreach ($file in $files) {
      if (-not (Test-Path -LiteralPath (Join-Path $sourceDir $file) -PathType Leaf)) {
        Fail-Wuwei "Missing $file in $asset."
      }
      Assert-WuweiPath (Join-Path $installDir $file) $false
    }

    $running = Get-Process -Name 'Wuwei' -ErrorAction SilentlyContinue | Where-Object {
      try { $_.Path -eq $targetExe } catch { $false }
    }
    if ($running) {
      Fail-Wuwei "Wuwei is currently running from $targetExe. Please close Wuwei and re-run this command."
    }

    [IO.Directory]::CreateDirectory($distDir) | Out-Null
    foreach ($file in $files) {
      $source = Join-Path $sourceDir $file
      $target = Join-Path $installDir $file
      if ([IO.File]::Exists($target)) {
        [IO.File]::Replace($source, $target, (Join-Path $tempRoot ([IO.Path]::GetFileName($file))))
      } else {
        [IO.File]::Move($source, $target)
      }
    }

    try {
      $programsDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
      if (Test-Path -LiteralPath $programsDir) {
        $shortcutPath = Join-Path $programsDir 'Wuwei.lnk'
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $targetExe
        $shortcut.WorkingDirectory = $installDir
        $shortcut.Description = 'Wuwei'
        $shortcut.Save()
      }
    } catch {
      Write-Wuwei "Skipped Start Menu shortcut ($($_.Exception.Message))"
    }

    Write-Wuwei "Installed to $installDir"
    if (-not $noLaunch) {
      Write-Wuwei 'Launching Wuwei...'
      Start-Process -FilePath $targetExe -WorkingDirectory $installDir
    }
  } finally {
    if (Test-Path -LiteralPath $tempRoot) {
      Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

Install-Wuwei
